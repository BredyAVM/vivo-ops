import { decodeWork, matchesTreatment, playTreatment } from '@/lib/daily-tasks/play-work';
import Link from 'next/link';
import { allowedOutreach } from '@/lib/crm/preference-outreach';
import { getAuthContext } from '@/lib/auth';
import { withAdvisorReturnTo } from '@/lib/advisor-navigation';
import { agendaOrigin } from '@/lib/daily-tasks/navigation';
import { EmptyBlock, StatusBadge } from '../advisor-ui';
import PlayConditionsCard from './PlayConditionsCard';
import { normalizePhoneDetailed } from '@/lib/phone/normalize-phone';
import { readCrmCoupon } from '@/lib/crm/coupon';
import PlayContactList, { type OutreachRow } from './PlayContactList';
import { playLastDayLabel, playValidityLabel } from '@/lib/crm/play-conditions';
import { offerRestLabel } from '@/lib/crm/offer-rest';
import { isPlayFollowUpDue, workflowPresentation } from '@/lib/crm/play-member-presentation';
import { isEvaluablePlayMember } from '@/lib/crm/no-apply';
import { ADVISOR_PUBLISHED_PLAY_STATUSES, advisorMonthLabel, advisorPlayPeriod, advisorPlayIsReadOnly, advisorPlaysHref, readAdvisorPlayPages } from '@/lib/crm/advisor-play-history';

type PlayRow = {
  id: number | string;
  name: string;
  description: string | null;
  status: string;
  rules_snapshot: Record<string, unknown> | null;
  advisor_guidance: string | null;
  message_template: string | null;
  greeting_template: string | null;
  starts_at: string | null;
  ends_at: string | null;
  gift_product_id: number | string;
  gift_quantity: number | string;
  benefit_selection_mode: 'single' | 'multiple';
  purchase_requirement_mode: 'none' | 'minimum_order';
  minimum_order_amount_usd: number | string | null;
  benefit_recurrence_mode: 'once' | 'daily';
  benefit_fulfillment: 'any' | 'pickup' | 'delivery_zone_1';
};

type ClientRow = {
  phone: string | null;
  id: number | string;
  full_name: string | null;
};

type BenefitRow = {
  id: number | string;
  quantity: number | string;
  unit_benefit_value_usd: number | string;
  unit_advisor_cost_usd: number | string;
  product: { name: string } | Array<{ name: string }> | null;
};

type BenefitUpgradeRow = {
  id: number | string;
  play_benefit_id: number | string;
  target_quantity: number | string;
  customer_difference_usd_snapshot: number | string | null;
  product: { name: string } | Array<{ name: string }> | null;
};

type BenefitUpgrade = {
  id: number;
  quantity: number;
  customerDifferenceUsd: number;
  name: string;
};

type BenefitOption = {
  id: number;
  quantity: number;
  benefitValueUsd: number;
  advisorCostUsd: number;
  name: string;
  upgrades: BenefitUpgrade[];
};

type MemberRow = {
  redemptions?: Array<{ order_id: number; status: string }>;
  selections?: Array<{ play_benefit_id: number }>;
  no_apply: Array<{ id: number; status: 'pending' | 'approved' | 'rejected' }>;
  id: number | string;
  play_id: number | string;
  client_id: number | string;
  workflow_status: string;
  benefit_status: string;
  purchase_count: number | string;
  days_since_last_purchase: number | string | null;
  contact_attempt_count: number | string;
  contacted_at: string | null;
  responded_at: string | null;
  play_launched_at: string | null;
  next_follow_up_at: string | null;
  client: ClientRow | ClientRow[] | null;
};

type ViewFilter = 'all' | 'pending' | 'follow_up' | 'contacted' | 'responded' | 'launched' | 'converted' | 'no_apply';
type SearchParams = Promise<{ focusMember?: string; play?: string; view?: string; month?: string; returnTo?: string }>;

const dateTimeFormatter = new Intl.DateTimeFormat('es-VE', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Caracas',
});

const monthYearFormatter = new Intl.DateTimeFormat('es-VE', {
  month: 'short',
  year: 'numeric',
  timeZone: 'America/Caracas',
});

const monthFormatter = new Intl.DateTimeFormat('es-VE', {
  month: 'long',
  timeZone: 'America/Caracas',
});

function one<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function numberValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNumber(value: unknown) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringValue(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function monthYearLabel(value: unknown) {
  const clean = stringValue(value);
  const match = clean.match(/^(\d{4})-(\d{2})/);
  if (!match) return clean;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return clean;
  return monthYearFormatter.format(new Date(Date.UTC(year, month - 1, 15)));
}

function monthLabel(value: unknown) {
  const month = Number(value);
  if (!Number.isInteger(month) || month < 1 || month > 12) return '';
  return monthFormatter.format(new Date(Date.UTC(2026, month - 1, 15)));
}

function rangeLabel(from: unknown, to: unknown) {
  const fromLabel = monthYearLabel(from);
  const toLabel = monthYearLabel(to);
  if (fromLabel && toLabel) return `${fromLabel}–${toLabel}`;
  if (fromLabel) return `desde ${fromLabel}`;
  if (toLabel) return `hasta ${toLabel}`;
  return '';
}

function playCriteria(rules: Record<string, unknown> | null | undefined, startsAt: string | null) {
  if (!rules) return [];
  const criteria: string[] = [];
  const rest = offerRestLabel(rules, startsAt);
  if (rest) criteria.push(rest);
  const minPurchases = optionalNumber(rules.min_purchase_count);
  const maxPurchases = optionalNumber(rules.max_purchase_count);
  if (minPurchases != null && minPurchases > 0 && maxPurchases != null) {
    criteria.push(`${Math.trunc(minPurchases)}–${Math.trunc(maxPurchases)} cierres`);
  } else if (minPurchases != null && minPurchases > 0) {
    criteria.push(`${Math.trunc(minPurchases)}+ cierres`);
  } else if (maxPurchases != null) {
    criteria.push(`Hasta ${Math.trunc(maxPurchases)} cierres`);
  }

  const minRevenue = optionalNumber(rules.min_net_revenue_usd);
  if (minRevenue != null && minRevenue > 0) criteria.push(`Facturación desde $${minRevenue.toFixed(2)}`);

  const minDays = optionalNumber(rules.min_days_since_purchase);
  const maxDays = optionalNumber(rules.max_days_since_purchase);
  if (minDays != null && maxDays != null) {
    criteria.push(`${Math.trunc(minDays)}–${Math.trunc(maxDays)} días sin comprar`);
  } else if (minDays != null) {
    criteria.push(`${Math.trunc(minDays)}+ días sin comprar`);
  } else if (maxDays != null) {
    criteria.push(`Compra en los últimos ${Math.trunc(maxDays)} días`);
  }

  const firstPurchaseRange = rangeLabel(rules.first_purchase_from, rules.first_purchase_to);
  if (firstPurchaseRange) criteria.push(`Primera compra ${firstPurchaseRange}`);
  const lastPurchaseRange = rangeLabel(rules.last_purchase_from, rules.last_purchase_to);
  if (lastPurchaseRange) criteria.push(`Última compra ${lastPurchaseRange}`);

  if (rules.exclude_previous_month_gifts === true) {
    criteria.push('Sin obsequio entregado el mes anterior, salvo excepciones autorizadas');
  }
  const lastGiftRange = rangeLabel(rules.last_gift_from, rules.last_gift_to);
  const includeNeverGifted = rules.include_never_gifted !== false;
  if (lastGiftRange) {
    criteria.push(`Último obsequio ${lastGiftRange}${includeNeverGifted ? ' o nunca' : ''}`);
  } else if (!includeNeverGifted) {
    criteria.push('Con obsequio previo');
  }

  const anniversaryMode = stringValue(rules.anniversary_mode);
  const anniversaryMonth = monthLabel(rules.anniversary_month);
  if (anniversaryMode === 'include' && anniversaryMonth) criteria.push(`Aniversario en ${anniversaryMonth}`);
  if (anniversaryMode === 'exclude' && anniversaryMonth) criteria.push(`Sin aniversario en ${anniversaryMonth}`);

  const fulfillment = stringValue(rules.fulfillment);
  if (fulfillment === 'pickup') criteria.push('Ha usado pickup');
  if (fulfillment === 'delivery') criteria.push('Ha usado delivery');
  return criteria;
}

function dateTimeLabel(value: string | null | undefined) {
  if (!value) return 'Sin seguimiento';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : dateTimeFormatter.format(parsed);
}

function CompactPageHeader({ status }: { status?: 'active' | 'paused' | 'historical' }) {
  return (
    <header className="flex items-center justify-between gap-3 px-1 py-0.5">
      <div>
        <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[#747E91]">CRM del asesor</p>
        <h1 className="mt-0.5 text-lg font-semibold tracking-[-0.03em] text-[#F5F7FB]">Mis jugadas</h1>
      </div>
      {status ? (
        <StatusBadge
          label={status === 'historical' ? 'Histórica · solo consulta' : status === 'paused' ? 'Pausada' : 'Activa'}
          tone={status === 'historical' ? 'neutral' : status === 'paused' ? 'warning' : 'success'}
        />
      ) : null}
    </header>
  );
}

function CompactStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-[12px] border border-[#232632] bg-[#12151D] px-2 py-2 text-center">
      <div className="text-base font-semibold leading-none tabular-nums text-[#F5F7FB]">{value}</div>
      <div className="mt-1 truncate text-[9px] uppercase tracking-[0.1em] text-[#747E91]">{label}</div>
    </div>
  );
}

function viewValue(value: string | undefined): ViewFilter {
  return value === 'pending' || value === 'follow_up' || value === 'contacted' || value === 'responded' || value === 'launched' || value === 'converted' || value === 'no_apply'
    ? value
    : 'all';
}

function MonthPicker({ month, months, returnTo }: { month: string; months: string[]; returnTo?: string }) {
  return <form action="/app/advisor/plays" method="get" className="flex items-center gap-2 px-1">
    {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
    <label htmlFor="plays-month" className="text-xs text-[#AAB2C5]">Mes</label>
    <select key={month} id="plays-month" name="month" defaultValue={month} className="h-10 min-w-0 flex-1 rounded-xl border border-[#2A3040] bg-[#12151D] px-3 text-xs text-[#F5F7FB]">
      {months.map(value => <option key={value} value={value}>{advisorMonthLabel(value)}</option>)}
    </select>
    <button type="submit" className="h-10 rounded-xl border border-[#F0D000] px-4 text-xs font-semibold text-[#F7DA66]">Ver</button>
  </form>;
}

function isDue(member: MemberRow, now: number) {
  return isPlayFollowUpDue(member.next_follow_up_at, now);
}

function memberMatchesView(member: MemberRow, view: ViewFilter, now: number) {
  const completed = member.benefit_status === 'redeemed';
  if (view === 'pending') return !completed && !member.contacted_at;
  if (view === 'follow_up') return !completed && (isDue(member, now) || member.workflow_status === 'follow_up_scheduled');
  if (view === 'contacted') return Boolean(member.contacted_at);
  if (view === 'responded') return Boolean(member.responded_at);
  if (view === 'launched') return Boolean(member.play_launched_at);
  if (view === 'converted') return completed || member.workflow_status === 'converted';
  return true;
}

function sortMembers(left: MemberRow, right: MemberRow, now: number) {
  const leftDue = isDue(left, now) ? 0 : 1;
  const rightDue = isDue(right, now) ? 0 : 1;
  if (leftDue !== rightDue) return leftDue - rightDue;

  const leftPending = left.contacted_at ? 1 : 0;
  const rightPending = right.contacted_at ? 1 : 0;
  if (leftPending !== rightPending) return leftPending - rightPending;

  const leftFollowUp = left.next_follow_up_at ? new Date(left.next_follow_up_at).getTime() : Number.MAX_SAFE_INTEGER;
  const rightFollowUp = right.next_follow_up_at ? new Date(right.next_follow_up_at).getTime() : Number.MAX_SAFE_INTEGER;
  if (leftFollowUp !== rightFollowUp) return leftFollowUp - rightFollowUp;

  return numberValue(right.id) - numberValue(left.id);
}

export default async function AdvisorPlaysPage({ searchParams }: { searchParams?: SearchParams }) {
  const ctx = await getAuthContext();
  if (!ctx) return null;

  const query = (await searchParams) ?? {};
  const requestedPlayId = Math.trunc(Number(query.play));
  const view = viewValue(query.view);
  const playsResult = await readAdvisorPlayPages<PlayRow>((from, to) => ctx.supabase
    .from('crm_plays')
    .select(`
      id, name, description, status, rules_snapshot, advisor_guidance, greeting_template, message_template,
      starts_at, ends_at, gift_product_id, gift_quantity,
      benefit_selection_mode, purchase_requirement_mode, minimum_order_amount_usd, benefit_recurrence_mode, benefit_fulfillment,
      assigned:crm_play_members!inner()
    `)
    // Draft and frozen plays remain private to the master dashboard.
    .in('status', ADVISOR_PUBLISHED_PLAY_STATUSES)
    .eq('assigned.advisor_id_snapshot', ctx.user.id)
    .order('starts_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to));

  if (playsResult.error) {
    console.error('Unable to load advisor CRM plays', playsResult.error.message);
    return (
      <div className="space-y-3">
        <CompactPageHeader />
        <EmptyBlock title="No pudimos cargar tus jugadas" detail="Intenta abrir nuevamente esta pantalla." />
      </div>
    );
  }

  const requestNow = new Date();
  const period = advisorPlayPeriod(playsResult.data, query, requestNow);
  const plays = period.plays as PlayRow[];
  const selectedPlay = plays.find((play) => Number(play.id) === requestedPlayId) ?? plays[0] ?? null;
  const origin = agendaOrigin(query.returnTo, requestNow);
  const fromAgenda = (href: string) => origin ? withAdvisorReturnTo(href, origin.href) : href;
  const monthPicker = <MonthPicker month={period.selectedMonth} months={period.months} returnTo={origin?.href} />;

  if (query.focusMember && (!selectedPlay || Number(selectedPlay.id) !== requestedPlayId)) {
    return <EmptyBlock title="Esta tarea ya no está disponible" detail="Actualiza tu agenda antes de continuar." />;
  }
  if (!selectedPlay) {
    return (
      <div className="space-y-3">
        <CompactPageHeader />
        {monthPicker}
        <EmptyBlock
          title="No tienes jugadas en este mes"
          detail="Selecciona otro mes para consultar tus listas anteriores. Las nuevas jugadas aparecerán cuando se publiquen para ti."
          href="/app/advisor/clients"
          cta="Ver mi cartera"
        />
      </div>
    );
  }

  const isHistorical = advisorPlayIsReadOnly(selectedPlay, period.selectedMonth, requestNow);

  const interactive = !isHistorical && selectedPlay.status === 'active'
    && (!selectedPlay.starts_at || Date.parse(selectedPlay.starts_at) <= requestNow.getTime());
  const treatment = playTreatment(selectedPlay.rules_snapshot);
  const agendaEnabled = process.env.VIVO_B4_TASKS === '1' && process.env.VIVO_DAILY_TASKS === '1' && process.env.VIVO_CRM_PREFERENCES === '1';
  if (treatment === false || (interactive && treatment && (!agendaEnabled || !ctx.roles.includes('advisor')))) {
    return <EmptyBlock title="Gestión en pausa" detail="Actualiza tu agenda. La atención habitual sigue disponible." />;
  }
  const contactOnly = treatment?.contactOnly === true;
  const scoped = treatment?.scoped === true;
  const [membersResult, benefitOptionsResult, benefitUpgradesResult, purchases] = await Promise.all([
    readAdvisorPlayPages<MemberRow>((from, to) => ctx.supabase
      .from('crm_play_members')
      .select(`
        id, play_id, client_id, workflow_status, benefit_status, purchase_count,
        days_since_last_purchase, contact_attempt_count,
        contacted_at, responded_at, play_launched_at, next_follow_up_at,
        client:clients(id, full_name${interactive ? ', phone' : ''}),
        ${interactive ? 'redemptions:crm_play_redemptions(order_id,status), selections:crm_play_member_benefit_selections(play_benefit_id),' : ''}
        no_apply:crm_play_no_apply_requests(id,status)
      `)
      .eq('play_id', Number(selectedPlay.id))
      .eq('advisor_id_snapshot', ctx.user.id)
      .order('id', { ascending: true })
      .range(from, to)),
    ctx.supabase
      .from('crm_play_benefits')
      .select('id, quantity, unit_benefit_value_usd, unit_advisor_cost_usd, product:products!crm_play_benefits_product_id_fkey(name)')
      .eq('play_id', Number(selectedPlay.id))
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    ctx.supabase
      .from('crm_play_benefit_upgrades')
      .select(`
        id, play_benefit_id, target_quantity, ${isHistorical ? 'customer_difference_usd_snapshot' : 'customer_difference_usd_snapshot:current_customer_difference_usd'},
        product:products!crm_play_benefit_upgrades_target_product_id_fkey(name)
      `)
      .eq('play_id', Number(selectedPlay.id))
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    interactive && !treatment && selectedPlay.starts_at ? readAdvisorPlayPages<{ id: number; client_id: number; created_at: string }>((from, to) => ctx.supabase
      .from('orders').select('id,client_id,created_at')
      .eq('attributed_advisor_id', ctx.user.id).eq('status', 'delivered').gt('total_usd', 0)
      .gte('created_at', selectedPlay.starts_at).lt('created_at', requestNow.toISOString())
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
      : { data: [], error: null },
  ]);

  if (membersResult.error) console.error('Unable to load advisor CRM play members', membersResult.error.message);
  const allMembers = (membersResult.data ?? []) as unknown as MemberRow[];
  if (query.focusMember && !allMembers.some(m => Number(m.id) === Number(query.focusMember))) {
    return <EmptyBlock title="Esta tarea ya no está disponible" detail="Actualiza tu agenda antes de continuar." />;
  }
  const latestRequest = (member: MemberRow) => (member.no_apply ?? []).reduce<MemberRow['no_apply'][number] | null>(
    (latest, request) => !latest || Number(request.id) > Number(latest.id) ? request : latest, null);
  const members = isHistorical ? allMembers : allMembers.filter(isEvaluablePlayMember);
  const noApplyMembers = allMembers.filter(member => {
    const request = latestRequest(member);
    return request?.status === 'pending' || (request?.status === 'approved' && member.workflow_status === 'removed');
  });

  if (benefitOptionsResult.error) console.error('Unable to load CRM play benefits', benefitOptionsResult.error.message);
  if (benefitUpgradesResult.error) console.error('Unable to load CRM play benefit upgrades', benefitUpgradesResult.error.message);
  const upgradesByBenefit = new Map<number, BenefitUpgrade[]>();
  for (const row of (benefitUpgradesResult.data ?? []) as unknown as BenefitUpgradeRow[]) {
    const benefitId = numberValue(row.play_benefit_id);
    const upgrades = upgradesByBenefit.get(benefitId) ?? [];
    upgrades.push({
      id: numberValue(row.id),
      quantity: numberValue(row.target_quantity),
      customerDifferenceUsd: numberValue(row.customer_difference_usd_snapshot),
      name: one(row.product)?.name?.trim() || 'Ampliación',
    });
    upgradesByBenefit.set(benefitId, upgrades);
  }
  const benefitOptions: BenefitOption[] = ((benefitOptionsResult.data ?? []) as unknown as BenefitRow[]).map((option) => ({
    id: numberValue(option.id),
    quantity: numberValue(option.quantity),
    benefitValueUsd: numberValue(option.unit_benefit_value_usd) * numberValue(option.quantity),
    advisorCostUsd: numberValue(option.unit_advisor_cost_usd) * numberValue(option.quantity),
    name: one(option.product)?.name?.trim() || 'Beneficio',
    upgrades: upgradesByBenefit.get(numberValue(option.id)) ?? [],
  }));
  const selectionCriteria = playCriteria(selectedPlay.rules_snapshot, selectedPlay.starts_at);

  // This is a server-only request snapshot used to classify due follow-ups consistently.
  const now = requestNow.getTime();
  const latestPurchase = new Map<number, {id: number; created_at: string}>();
  for (const order of purchases.data) if (!latestPurchase.has(Number(order.client_id))) latestPurchase.set(Number(order.client_id), order);
  const coupon = readCrmCoupon(selectedPlay.rules_snapshot);
  if (treatment && interactive && (benefitOptionsResult.error ||
    (contactOnly || scoped ? !!coupon || benefitOptions.length > 0 :
      !coupon && (!benefitOptions.length || benefitOptions.some(b => b.name === 'Beneficio' || b.quantity <= 0))))) {
    return <EmptyBlock title="No pudimos verificar las condiciones" detail="Actualiza la lista antes de contactar." />;
  }
  const checkPreferences = interactive && process.env.VIVO_CRM_PREFERENCES === '1';
  const allowed = checkPreferences ? await allowedOutreach(allMembers.map(m => Number(m.id)), async batch => {
    const { data, error } = await ctx.supabase.rpc('crm_preference_list_v1', { p_members: batch });
    return error ? null : data;
  }) : null;
  const work: ReturnType<typeof decodeWork> = new Map();
  if (interactive && agendaEnabled) {
    const ids = allMembers.map(m => Number(m.id));
    for (let i = 0; i < ids.length; i += 250) {
      const batch = ids.slice(i, i + 250);
      const { data, error } = await ctx.supabase.rpc('crm_b4_status_v1', { p_members: batch });
      const states = error ? null : decodeWork(data, batch);
      if (!states) return <EmptyBlock title="No pudimos verificar la agenda" detail="Actualiza antes de contactar." />;
      for (const [id, state] of states) work.set(id, state);
    }
  }
  const labels = new Set(Array.from(work.values()).map(w=>w.offerLabel).filter(Boolean));
  if (scoped && labels.size > 1) return <EmptyBlock title="Condiciones incompatibles" detail="Actualiza antes de contactar." />;
  const offerLabel = scoped ? [...labels][0] : undefined;
  const outreach: OutreachRow[] = interactive ? allMembers
    .filter(m => isEvaluablePlayMember(m) || latestRequest(m)?.status === 'approved')
    .map(m => {
      const client = one(m.client);
      const selected = new Set(m.selections?.map(s => Number(s.play_benefit_id)));
      const options = selected.size ? benefitOptions.filter(option => selected.has(option.id)) : benefitOptions;
      const linked = m.redemptions?.find(r => r.status === 'reserved') ?? m.redemptions?.find(r => r.status === 'redeemed');
      const ordinary = latestPurchase.get(Number(m.client_id));
      const since = m.contacted_at || m.play_launched_at;
      const ordinaryId = ordinary && since && Date.parse(ordinary.created_at) >= Date.parse(since) ? ordinary.id : null;
      const state = work.get(Number(m.id));
      const restricted = (checkPreferences && !allowed?.has(Number(m.id))) || !matchesTreatment(treatment, state)
        || (!!treatment && !contactOnly && !coupon && !options.length && !scoped);
      return {
        work: restricted && state?.groupMessage ? undefined : state,
        id: Number(m.id), clientId: Number(m.client_id), name: client?.full_name?.trim() || 'Cliente sin nombre',
        restricted,
        phone: restricted ? null : normalizePhoneDetailed(client?.phone ?? null).e164?.slice(1) || null,
        contacted_at: m.contacted_at, responded_at: m.responded_at, play_launched_at: m.play_launched_at,
        benefit_status: linked?.status || m.benefit_status, workflow_status: m.workflow_status,
        next_follow_up_at: m.next_follow_up_at, purchases: numberValue(m.purchase_count),
        days: m.days_since_last_purchase == null ? null : numberValue(m.days_since_last_purchase), request: latestRequest(m)?.status ?? null, due: isDue(m, now),
        orderId: linked ? Number(linked.order_id) : ordinaryId,
        benefit: contactOnly ? '' : scoped ? state?.offerLabel ?? '' : coupon?.label || options.map(o => o.quantity + ' × ' + o.name).join(selectedPlay.benefit_selection_mode === 'multiple' ? ' y ' : ' o ') || 'tu beneficio',
      };
    }) : [];
  const pendingCount = members.filter((member) => member.benefit_status !== 'redeemed' && !member.contacted_at).length;
  const contactedCount = members.filter((member) => Boolean(member.contacted_at)).length;
  const respondedCount = members.filter((member) => Boolean(member.responded_at)).length;
  const launchedCount = members.filter((member) => Boolean(member.play_launched_at)).length;
  const convertedCount = members.filter((member) => member.benefit_status === 'redeemed' || member.workflow_status === 'converted').length;
  const visibleMembers = (view === 'no_apply' ? noApplyMembers : members)
    .filter((member) => view === 'no_apply' || memberMatchesView(member, view, now))
    .sort((left, right) => sortMembers(left, right, now));
  const focused = origin && outreach.some(row => row.id === Number(query.focusMember)) ? Number(query.focusMember) : null;
  const currentHref = fromAgenda(advisorPlaysHref(selectedPlay.id, period.selectedMonth, view) + (focused ? '&focusMember=' + focused : ''));
  const filters: Array<{ value: ViewFilter; label: string; count: number }> = [
    { value: 'all', label: 'Todos', count: members.length },
    { value: 'pending', label: 'Sin tocar', count: pendingCount },
    { value: 'follow_up', label: 'Seguimientos', count: members.filter((member) => member.benefit_status !== 'redeemed' && (member.workflow_status === 'follow_up_scheduled' || isDue(member, now))).length },
    { value: 'contacted', label: 'Contactados', count: contactedCount },
    { value: 'responded', label: 'Respondieron', count: respondedCount },
    { value: 'launched', label: 'Lanzadas', count: launchedCount },
    { value: 'converted', label: 'Aplicados', count: convertedCount },
    { value: 'no_apply', label: 'No aplica', count: noApplyMembers.length },
  ];

  return (
    <div className="space-y-3">
      <CompactPageHeader status={isHistorical ? 'historical' : selectedPlay.status === 'paused' ? 'paused' : 'active'} />
      {monthPicker}
      {isHistorical ? <p className="px-1 text-[11px] leading-4 text-[#AAB2C5]">Consulta de la lista y sus resultados guardados. No reactiva beneficios ni permite registrar nuevos seguimientos.</p> : null}

      {plays.length > 1 ? (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {plays.map((play) => {
            const active = Number(play.id) === Number(selectedPlay.id);
            return (
              <Link
                key={String(play.id)}
                href={fromAgenda(advisorPlaysHref(play.id, period.selectedMonth))}
                aria-current={active ? 'page' : undefined}
                className={[
                  'inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-[11px] font-semibold',
                  active
                    ? 'border-[#F0D000] bg-[#2B2708] text-[#F7DA66]'
                    : 'border-[#2A3040] bg-[#0D1017] text-[#AAB2C5]',
                ].join(' ')}
              >
                {play.name}
              </Link>
            );
          })}
        </div>
      ) : null}

      <section className="rounded-[15px] border border-[#232632] bg-[#12151D] px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-[#F5F7FB]">{selectedPlay.name}</h2>
            <p className="mt-0.5 truncate text-[10px] text-[#747E91]">
              {treatment && (treatment.brand === 'vivo' ? 'VIVO Fritos · ' : 'Muérdeme · ')}{playValidityLabel(selectedPlay)}
            </p>
          </div>
          <div className="max-w-[52%] truncate rounded-full border border-[#564511] bg-[#2A2209] px-2.5 py-1 text-right text-[10px] font-medium text-[#F7DA66]">
            {contactOnly ? 'Solo contacto' : scoped ? 'Beneficio en el pedido' : coupon ? coupon.label : benefitOptions.length === 1
              ? `${benefitOptions[0]?.quantity.toLocaleString('es-VE')} × ${benefitOptions[0]?.name}`
              : selectedPlay.benefit_selection_mode === 'multiple'
                ? `${benefitOptions.length} opciones · uno o varios`
                : `${benefitOptions.length} alternativas · se entrega 1`}
          </div>
        </div>
        <p className="mt-2 line-clamp-2 text-[10px] leading-4 text-[#AAB2C5]">
          {contactOnly ? 'Envía el saludo y confirma solo cuando lo hayas enviado.' : selectedPlay.description?.trim() || 'Reconocimiento preparado para este grupo de clientes.'}
        </p>
        {scoped && <p className="mt-2 text-xs">{offerLabel || 'Sin propuesta verificada. Consulta la gestión antes de contactar.'}</p>}
        {!contactOnly && !scoped && <div className="mt-2">
          <PlayConditionsCard play={selectedPlay} benefits={benefitOptions} defaultOpen={false} />
        </div>}

        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
          <details className="group rounded-[10px] border border-[#2A3040] bg-[#0D1017] open:border-[#3B4355] sm:open:col-span-2">
            <summary className="flex h-8 cursor-pointer list-none items-center justify-between gap-2 px-2.5 text-[10px] font-semibold text-[#D6DAE4] [&::-webkit-details-marker]:hidden">
              <span>Quiénes aplican</span>
              <span className="text-[#747E91] transition group-open:rotate-180" aria-hidden="true">⌄</span>
            </summary>
            <div className="border-t border-[#232632] px-2.5 py-2">
              <p className="mb-1.5 text-[9px] text-[#747E91]">Estos clientes quedaron seleccionados por:</p>
              <div className="flex flex-wrap gap-1.5">
                {(selectionCriteria.length > 0 ? selectionCriteria : ['Criterios definidos por la administración']).map((criterion) => (
                  <span key={criterion} className="rounded-full border border-[#343A48] bg-[#151923] px-2 py-1 text-[9px] text-[#C5CBD8]">
                    {criterion}
                  </span>
                ))}
              </div>
            </div>
          </details>

          <details className="group rounded-[10px] border border-[#2A3040] bg-[#0D1017] open:border-[#3B4355] sm:open:col-span-2">
            <summary className="flex h-8 cursor-pointer list-none items-center justify-between gap-2 px-2.5 text-[10px] font-semibold text-[#D6DAE4] [&::-webkit-details-marker]:hidden">
              <span>Cómo abordarla</span>
              <span className="text-[#747E91] transition group-open:rotate-180" aria-hidden="true">⌄</span>
            </summary>
            <p className="whitespace-pre-line border-t border-[#232632] px-2.5 py-2 text-[9px] leading-4 text-[#B7BECC]">
              {contactOnly ? 'Mantén una conversación cercana. Esta gestión termina al confirmar el contacto.' : selectedPlay.advisor_guidance?.trim() || 'Realiza un contacto cercano y presenta el beneficio según la indicación de la jugada.'}
            </p>
          </details>
        </div>
      </section>

      {interactive && !membersResult.error ? <>
        {purchases.error && <p className="text-xs text-amber-200">No se pudieron consultar compras sin canje.</p>}
        {checkPreferences && allowed === null && <p role="alert" className="text-xs text-amber-200">No se pudieron verificar las preferencias. Actualiza antes de contactar.</p>}
        <PlayContactList focusMember={Number(query.focusMember) || undefined} checkPreferences={checkPreferences} key={String(selectedPlay.id) + '-' + String(Number(query.focusMember) || 0)} rows={outreach} initialView={view} href={currentHref}
          contactOnly={contactOnly} grouped={!!treatment}
          greeting={contactOnly ? null : selectedPlay.greeting_template} proposal={treatment ? null : selectedPlay.message_template}
          advisor={String(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name || 'tu asesor')}
          validity={playLastDayLabel(selectedPlay.ends_at)} endsAt={selectedPlay.ends_at} daily={selectedPlay.benefit_recurrence_mode === 'daily'} />
      </> : <>
      <div className="grid grid-cols-4 gap-1.5">
        <CompactStat label="Total" value={members.length} />
        <CompactStat label="Pendientes" value={pendingCount} />
        {contactOnly ? <CompactStat label="Saludados" value={contactedCount} /> : <CompactStat label="Lanzadas" value={launchedCount} />}
        {contactOnly ? <CompactStat label="Respondieron" value={respondedCount} /> : <CompactStat label="Aplicados" value={convertedCount} />}
      </div>

      <nav aria-label="Filtrar clientes de la jugada" className="flex gap-1.5 overflow-x-auto pb-0.5">
        {filters.filter(filter => !contactOnly || !['launched','converted','follow_up'].includes(filter.value)).map((filter) => {
          const active = filter.value === view;
          return (
            <Link
              key={filter.value}
              href={fromAgenda(advisorPlaysHref(selectedPlay.id, period.selectedMonth, filter.value))}
              aria-current={active ? 'page' : undefined}
              className={[
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium',
                active
                  ? 'border-[#F0D000] bg-[#2B2708] text-[#F7DA66]'
                  : 'border-[#2A3040] bg-[#0D1017] text-[#AAB2C5]',
              ].join(' ')}
            >
              <span>{filter.label}</span>
              <span className="text-[10px] opacity-75">{filter.count}</span>
            </Link>
          );
        })}
      </nav>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-3 px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8B93A7]">Clientes</h2>
          <span className="text-[10px] tabular-nums text-[#747E91]">{visibleMembers.length}</span>
        </div>

        {membersResult.error ? (
          <EmptyBlock title="No pudimos cargar esta lista" detail="La jugada no fue modificada. Intenta nuevamente." />
        ) : visibleMembers.length === 0 ? (
          <EmptyBlock title="Sin clientes en este filtro" detail="Selecciona otro estado para revisar el resto de la lista." />
        ) : (
          visibleMembers.map((member) => {
            const client = one(member.client);
            const due = isDue(member, now);
            const presentation = workflowPresentation(
              member.workflow_status,
              due,
              member.benefit_status,
              member.contacted_at,
              member.responded_at,
              member.play_launched_at,
              latestRequest(member)?.status,
            );
            const clientName = client?.full_name?.trim() || 'Cliente sin nombre';
            const purchaseCount = numberValue(member.purchase_count);
            const daysSincePurchase = member.days_since_last_purchase == null
              ? null
              : Math.max(0, Math.round(numberValue(member.days_since_last_purchase)));
            const detailHref = withAdvisorReturnTo(
              isHistorical ? `/app/advisor/plays/history/${member.id}` : `/app/advisor/clients/${member.client_id}?playMember=${member.id}`,
              currentHref,
            );
            const timingTitle = due
              ? `Seguimiento vencido: ${dateTimeLabel(member.next_follow_up_at)}`
              : member.next_follow_up_at
                ? `Próximo seguimiento: ${dateTimeLabel(member.next_follow_up_at)}`
                : `${numberValue(member.contact_attempt_count)} intentos de contacto`;

            return (
              <Link
                key={String(member.id)}
                href={detailHref}
                prefetch={false}
                aria-label={`${clientName}. ${presentation.label}. ${purchaseCount} cierres. ${daysSincePurchase == null ? 'Sin compra registrada' : `${daysSincePurchase} días desde la última compra`}.`}
                title={timingTitle}
                className={[
                  'flex h-12 min-w-0 items-center gap-2 rounded-[12px] border border-l-4 border-[#232632] bg-[#12151D] px-2.5 transition active:scale-[0.995]',
                  presentation.row,
                ].join(' ')}
                style={{ contentVisibility: 'auto', containIntrinsicSize: '48px' }}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${presentation.dot}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[#F5F7FB]">
                  {clientName}
                </span>
                <span
                  className="shrink-0 whitespace-nowrap text-[10px] tabular-nums text-[#8B93A7]"
                  title="Cierres · días desde la última compra"
                >
                  {purchaseCount}c · {daysSincePurchase == null ? '—' : `${daysSincePurchase}d`}
                </span>
                <span className={`max-w-[82px] shrink-0 truncate rounded-full border px-2 py-1 text-[9px] font-semibold ${presentation.chip}`}>
                  {presentation.label}
                </span>
                <span className="shrink-0 text-base leading-none text-[#646D80]" aria-hidden="true">›</span>
              </Link>
            );
          })
        )}
      </section>
      </>}
    </div>
  );
}
