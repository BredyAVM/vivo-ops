import Link from 'next/link';
import { getAuthContext } from '@/lib/auth';
import FirstContact from '@/components/first-contact/FirstContact';
import { withAdvisorReturnTo } from '@/lib/advisor-navigation';
import { afterGreeting, DEFAULT_GREETING, firstName, renderPlayMessage } from '@/lib/crm/play-message';
import { normalizePhoneDetailed } from '@/lib/phone/normalize-phone';
import { EmptyBlock, MetricCard, PageIntro, SectionCard, StatusBadge } from '../../advisor-ui';
import ClientBenefitSelector from './ClientBenefitSelector';
import ClientFollowUpPanel from './ClientFollowUpPanel';
import ClientNoApplyRequest from './ClientNoApplyRequest';
import type { NoApplyRequest } from '@/lib/crm/no-apply';
import PlayMessageCard from './PlayMessageCard';
import PreferencePanel, { loadPreferenceProfile, permitsPlayMessage } from './PreferencePanel';
import { verifyOutreach } from './preference-actions';
import WhatsAppContactButton from './WhatsAppContactButton';
import PlayConditionsCard from '../../plays/PlayConditionsCard';
import { playLastDayLabel } from '@/lib/crm/play-conditions';
import { decodeWork, matchesTreatment, playTreatment } from '@/lib/daily-tasks/play-work';
import { allowedOutreach } from '@/lib/crm/preference-outreach';

type ClientProfile = {
  client_id: number | string;
  generated_at: string;
  purchase_window: number | string;
  client: {
    id: number | string;
    full_name: string | null;
    phone: string | null;
    client_type: string | null;
    birth_date: string | null;
    important_date: string | null;
    primary_advisor_id: string | null;
    is_active: boolean;
    created_at: string;
    updated_at: string;
  };
  metrics: {
    first_purchase_on: string | null;
    last_purchase_on: string | null;
    purchase_count: number | string;
    net_revenue_usd: number | string;
    average_ticket_usd: number | string | null;
    cadence_days: number | string | null;
    last_advisor_name: string | null;
    last_gift_on: string | null;
    gift_event_count: number | string;
    days_since_last_purchase: number | string | null;
    used_pickup: boolean;
    used_delivery: boolean;
    historical_purchase_count: number | string;
    live_purchase_count: number | string;
    historical_revenue_usd: number | string;
    live_revenue_usd: number | string;
  };
  classification: {
    is_new_client: boolean;
    needs_contact: boolean;
    outside_rhythm: boolean;
  };
  recent_activity: Array<{
    fact_key: string;
    origin: 'historical' | 'live' | string;
    source_control: string | null;
    purchased_at: string;
    event_kind: string;
    net_total_usd: number | string;
    fulfillment: string | null;
    advisor_name: string | null;
    has_gift: boolean;
  }>;
  pending_order_count: number | string;
  pending_orders: Array<{
    id: number | string;
    order_number: string | null;
    status: string;
    created_at: string;
    scheduled_date: string | null;
    total_usd: number | string;
    fulfillment: string | null;
    advisor_name: string | null;
  }>;
};

type PlayRecord = {
  rules_snapshot: Record<string, unknown> | null;
  id: number | string;
  name: string;
  description: string | null;
  advisor_guidance: string | null;
  greeting_template: string | null;
  message_template: string | null;
  status: string;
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

type PlayMemberRow = {
  id: number | string;
  play_id: number | string;
  client_id: number | string;
  workflow_status: string;
  benefit_status: string;
  selected_play_benefit_id: number | string | null;
  first_purchase_on: string | null;
  last_purchase_on: string | null;
  purchase_count: number | string;
  net_revenue_usd: number | string;
  average_ticket_usd: number | string | null;
  last_gift_on: string | null;
  days_since_last_purchase: number | string | null;
  eligibility_reasons: string[] | null;
  contact_attempt_count: number | string;
  contacted_at: string | null;
  responded_at: string | null;
  play_launched_at: string | null;
  last_contact_at: string | null;
  next_follow_up_at: string | null;
  last_note: string | null;
  last_event_at: string | null;
  play: PlayRecord | PlayRecord[] | null;
};

type PlayEventRow = {
  id: number | string;
  event_type: string;
  from_status: string;
  to_status: string;
  channel: string | null;
  note: string | null;
  follow_up_at: string | null;
  created_at: string;
  actor: { full_name: string | null } | Array<{ full_name: string | null }> | null;
};

type PlayBenefitRow = {
  id: number | string;
  product_id: number | string;
  quantity: number | string;
  unit_advisor_cost_usd: number | string;
  unit_benefit_value_usd: number | string;
  upgrades: Array<{
    id: number | string;
    customer_difference_usd_snapshot: number | string | null;
    product: { name: string } | Array<{ name: string }> | null;
  }> | null;
  product: { name: string; sku: string | null } | Array<{ name: string; sku: string | null }> | null;
};

type PlayRedemptionRow = {
  id: number | string;
  play_member_id: number | string;
  order_id: number | string;
  quantity: number | string;
  status: 'reserved' | 'redeemed' | 'voided' | string;
  advisor_charge_usd: number | string;
  customer_paid_difference_usd: number | string;
  reserved_at: string | null;
  redeemed_at: string | null;
  created_at: string;
  product: { name: string | null } | Array<{ name: string | null }> | null;
  order: { order_number: string | null } | Array<{ order_number: string | null }> | null;
};

type PageParams = Promise<{ id: string }>;
type SearchParams = Promise<{ playMember?: string; returnTo?: string }>;

const dateFormatter = new Intl.DateTimeFormat('es-VE', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'America/Caracas',
});

const dateTimeFormatter = new Intl.DateTimeFormat('es-VE', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Caracas',
});

const moneyFormatter = new Intl.NumberFormat('es-VE', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function one<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function numberValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateLabel(value: string | null | undefined) {
  if (!value) return 'Sin dato';
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00-04:00` : value);
  return Number.isNaN(parsed.getTime()) ? value : dateFormatter.format(parsed);
}

function dateTimeLabel(value: string | null | undefined) {
  if (!value) return 'Sin registro';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : dateTimeFormatter.format(parsed);
}

function workflowLabel(status: string) {
  const labels: Record<string, string> = {
    pending: 'Pendiente',
    contacted: 'Contacto iniciado',
    follow_up_scheduled: 'Seguimiento programado',
    responded: 'Respondió saludo',
    accepted: 'Aceptó',
    converted: 'Recompra lograda',
    not_interested: 'No interesado',
    unreachable: 'Sin respuesta',
    not_applicable: 'No aplica',
    closed: 'Cerrado',
    removed: 'Retirado',
  };
  return labels[status] ?? status;
}

function memberStageLabel(member: PlayMemberRow) {
  if (member.benefit_status === 'redeemed') return 'Obsequio entregado';
  if (member.benefit_status === 'reserved') return 'Obsequio reservado';
  if (['accepted', 'converted', 'not_interested', 'unreachable', 'not_applicable', 'closed', 'removed'].includes(member.workflow_status)) {
    return workflowLabel(member.workflow_status);
  }
  if (member.play_launched_at) return 'Jugada lanzada';
  if (member.responded_at) return 'Respondió saludo';
  if (member.workflow_status === 'follow_up_scheduled') return 'Seguimiento programado';
  if (member.contacted_at) return 'Contacto iniciado';
  return 'Pendiente';
}

function workflowTone(status: string): 'neutral' | 'warning' | 'success' | 'danger' {
  if (status === 'converted' || status === 'accepted') return 'success';
  if (status === 'pending' || status === 'follow_up_scheduled') return 'warning';
  if (status === 'not_interested' || status === 'not_applicable' || status === 'removed') return 'danger';
  return 'neutral';
}

function eventLabel(eventType: string) {
  const labels: Record<string, string> = {
    contact: 'Contacto inicial por WhatsApp',
    follow_up: 'Seguimiento programado',
    responded: 'El cliente respondió el saludo',
    launched: 'Jugada lanzada',
    accepted: 'El cliente mostró interés',
    converted: 'Recompra lograda',
    not_interested: 'No está interesado',
    unreachable: 'No respondió',
    not_applicable: 'No aplica',
    closed: 'Seguimiento cerrado',
    note: 'Nota agregada',
    benefit_selected: 'Beneficio seleccionado',
    benefit_redeemed: 'Obsequio entregado',
  };
  return labels[eventType] ?? eventType;
}

function channelLabel(channel: string | null) {
  const labels: Record<string, string> = {
    whatsapp: 'WhatsApp',
    call: 'Llamada',
    in_person: 'En persona',
    other: 'Otro',
  };
  return channel ? labels[channel] ?? channel : null;
}

function benefitStatusLabel(status: string) {
  const labels: Record<string, string> = {
    available: 'Disponible',
    selected: 'Seleccionado',
    reserved: 'Reservado en pedido',
    redeemed: 'Entregado',
    expired: 'Vencido',
    waived: 'No utilizado',
  };
  return labels[status] ?? status;
}

function clientChannelLabel(profile: ClientProfile) {
  if (profile.metrics.used_pickup && profile.metrics.used_delivery) return 'Pickup y delivery';
  if (profile.metrics.used_pickup) return 'Pickup';
  if (profile.metrics.used_delivery) return 'Delivery';
  return 'Sin canal registrado';
}

export default async function AdvisorClientProfilePage({
  params,
  searchParams,
}: {
  params: PageParams;
  searchParams?: SearchParams;
}) {
  const ctx = await getAuthContext();
  if (!ctx) return null;

  const routeParams = await params;
  const query = (await searchParams) ?? {};
  const clientId = Math.trunc(Number(routeParams.id));
  const requestedMemberId = Math.trunc(Number(query.playMember));

  if (!Number.isFinite(clientId) || clientId <= 0) {
    return (
      <EmptyBlock title="Cliente no válido" detail="Vuelve a tu cartera y selecciona nuevamente al cliente." href="/app/advisor/clients" cta="Volver a la cartera" />
    );
  }

  const [profileResult, membershipsResult] = await Promise.all([
    ctx.supabase.rpc('crm_advisor_client_profile_v1', {
      p_client_id: clientId,
      p_purchase_window: 6,
      p_recent_limit: 8,
    }),
    ctx.supabase
      .from('crm_play_members')
      .select(`
        id, play_id, client_id, workflow_status, benefit_status,
        selected_play_benefit_id,
        first_purchase_on, last_purchase_on, purchase_count, net_revenue_usd,
        average_ticket_usd, last_gift_on,
        days_since_last_purchase, eligibility_reasons, contact_attempt_count,
        contacted_at, responded_at, play_launched_at,
        last_contact_at, next_follow_up_at, last_note, last_event_at,
        play:crm_plays(
          id, name, description, status, starts_at, ends_at, rules_snapshot,
          advisor_guidance, greeting_template, message_template,
          gift_product_id, gift_quantity, benefit_selection_mode,
          purchase_requirement_mode, minimum_order_amount_usd, benefit_recurrence_mode, benefit_fulfillment
        )
      `)
      .eq('client_id', clientId)
      .eq('advisor_id_snapshot', ctx.user.id)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const profile = profileResult.data as ClientProfile | null;
  if (profileResult.error || !profile?.client) {
    console.error('Unable to load advisor client profile', profileResult.error?.message);
    return (
      <div className="space-y-4">
        <PageIntro eyebrow="CRM del asesor" title="Ficha del cliente" description="Información comercial actualizada al momento." />
        <EmptyBlock
          title="No pudimos abrir esta ficha"
          detail="El cliente debe pertenecer a tu cartera actual o a una jugada activa asignada a ti."
          href="/app/advisor/clients"
          cta="Volver a la cartera"
        />
      </div>
    );
  }

  if (membershipsResult.error) {
    console.error('Unable to load client play memberships', membershipsResult.error.message);
  }

  const memberships = (membershipsResult.data ?? []) as unknown as PlayMemberRow[];
  // A stale direct link must never open a different campaign for this client.
  const selectedMember = (query.playMember
    ? memberships.find((member) => Number(member.id) === requestedMemberId)
    : memberships.find((member) => ['active', 'paused'].includes(one(member.play)?.status ?? ''))) ?? null;
  const selectedPlay = selectedMember ? one(selectedMember.play) : null;
  const treatment = playTreatment(selectedPlay?.rules_snapshot);
  const grouped = treatment !== null;
  const contactOnly = treatment === false || !!treatment?.contactOnly;
  const scoped = !!treatment && treatment.scoped;
  let offerLabel: string | undefined;
  const brand = treatment && treatment.brand || 'vivo';
  let linked = grouped;
  let unavailableWork = grouped;
  if (selectedMember && process.env.VIVO_B4_TASKS === '1' && process.env.VIVO_DAILY_TASKS === '1' && process.env.VIVO_CRM_PREFERENCES === '1') {
    const id = numberValue(selectedMember.id);
    try {
      const { data, error } = await ctx.supabase.rpc('crm_b4_status_v1', { p_members:[id] });
      const states = error ? null : decodeWork(data, [id]);
      unavailableWork = !states || !matchesTreatment(treatment, states.get(id));
      if (scoped && !unavailableWork) offerLabel = states?.get(id)?.offerLabel;
      linked = unavailableWork || !!states?.has(id);
    } catch { unavailableWork = linked = true; }
  }

  const membershipIds = memberships
    .map((member) => numberValue(member.id))
    .filter((memberId) => memberId > 0);
  const preferencesEnabled = process.env.VIVO_CRM_PREFERENCES === '1';
  const showPreferences = preferencesEnabled && ctx.roles.includes('advisor');
  const [eventsResult, benefitOptionsResult, benefitSelectionsResult, redemptionsResult, noApplyResult,
    preferenceProfile, memberEligible] = await Promise.all([
    selectedMember
      ? ctx.supabase
          .from('crm_play_member_events')
          .select('id, event_type, from_status, to_status, channel, note, follow_up_at, created_at, actor:profiles(full_name)')
          .eq('play_member_id', Number(selectedMember.id))
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [], error: null }),
    selectedPlay
      ? ctx.supabase
          .from('crm_play_benefits')
          .select(`id, product_id, quantity, unit_advisor_cost_usd, unit_benefit_value_usd,
            product:products!crm_play_benefits_product_id_fkey(name, sku),
            upgrades:crm_play_benefit_upgrades!crm_play_benefit_upgrades_benefit_fkey(
              id, customer_difference_usd_snapshot:current_customer_difference_usd, product:products!crm_play_benefit_upgrades_target_product_id_fkey(name)
            )`)
          .eq('play_id', Number(selectedPlay.id))
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    selectedMember
      ? ctx.supabase
          .from('crm_play_member_benefit_selections')
          .select('play_benefit_id')
          .eq('play_member_id', Number(selectedMember.id))
      : Promise.resolve({ data: [], error: null }),
    membershipIds.length > 0
      ? ctx.supabase
          .from('crm_play_redemptions')
          .select(`
            id, play_member_id, order_id, quantity, status,
            advisor_charge_usd, customer_paid_difference_usd, reserved_at, redeemed_at, created_at,
            product:products(name),
            order:orders(order_number)
          `)
          .in('play_member_id', membershipIds)
          .order('redeemed_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    selectedMember
      ? ctx.supabase.from('crm_play_no_apply_requests')
          .select('id,play_member_id,status,reason_code,justification,requested_at,review_note,reviewed_at')
          .eq('play_member_id', Number(selectedMember.id)).order('id', { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    showPreferences ? loadPreferenceProfile(clientId, ctx) : null,
    showPreferences && selectedMember ? linked
      ? allowedOutreach([numberValue(selectedMember.id)], async batch => {
          const {data, error} = await ctx.supabase.rpc('crm_preference_list_v1', {p_members:batch});
          return error ? null : data;
        }).then(ids => ids?.has(numberValue(selectedMember.id)) === true)
      : verifyOutreach(clientId, numberValue(selectedMember.id)) : false,
  ]);
  const mayPropose = !unavailableWork && ((!preferencesEnabled && !grouped) || (memberEligible && permitsPlayMessage(preferenceProfile, brand)));

  if (eventsResult.error) console.error('Unable to load CRM follow-up events', eventsResult.error.message);
  if (benefitOptionsResult.error) console.error('Unable to load CRM play benefits', benefitOptionsResult.error.message);
  if (benefitSelectionsResult.error) console.error('Unable to load CRM benefit selections', benefitSelectionsResult.error.message);
  if (redemptionsResult.error) console.error('Unable to load CRM play redemptions', redemptionsResult.error.message);

  const events = (eventsResult.data ?? []) as unknown as PlayEventRow[];
  if (noApplyResult.error) console.error('Unable to load No aplica request', noApplyResult.error.message);
  const noApplyRequest = noApplyResult.data as unknown as NoApplyRequest | null;
  const benefitOptions = ((benefitOptionsResult.data ?? []) as unknown as PlayBenefitRow[]).map((option) => {
    const product = one(option.product);
    return {
      id: numberValue(option.id),
      productId: numberValue(option.product_id),
      name: product?.name?.trim() || 'Beneficio',
      sku: product?.sku ?? null,
      quantity: numberValue(option.quantity),
      unitAdvisorCostUsd: numberValue(option.unit_advisor_cost_usd),
      advisorCostUsd: numberValue(option.unit_advisor_cost_usd) * numberValue(option.quantity),
      benefitValueUsd: numberValue(option.unit_benefit_value_usd) * numberValue(option.quantity),
      upgrades: (option.upgrades ?? []).map((upgrade) => ({
        id: numberValue(upgrade.id),
        name: one(upgrade.product)?.name?.trim() || 'Ampliación',
        customerDifferenceUsd: numberValue(upgrade.customer_difference_usd_snapshot),
      })),
    };
  });
  const selectedBenefitIds = (benefitSelectionsResult.data ?? [])
    .map((selection) => numberValue(selection.play_benefit_id))
    .filter((benefitId) => benefitId > 0);
  const redemptions = (redemptionsResult.data ?? []) as unknown as PlayRedemptionRow[];
  const redemptionsByMemberId = new Map<number, PlayRedemptionRow[]>();
  for (const redemption of redemptions) {
    const memberId = numberValue(redemption.play_member_id);
    const memberRedemptions = redemptionsByMemberId.get(memberId) ?? [];
    memberRedemptions.push(redemption);
    redemptionsByMemberId.set(memberId, memberRedemptions);
  }
  const phone = normalizePhoneDetailed(profile.client.phone);
  const whatsappHref = phone.e164 ? `https://wa.me/${phone.e164.slice(1)}` : null;
  const advisorName = String(
    ctx.user.user_metadata?.full_name
      ?? ctx.user.user_metadata?.name
      ?? 'tu asesor de VIVO',
  ).trim() || 'tu asesor de VIVO';
  const cadence = optionalNumber(profile.metrics.cadence_days);
  const daysSince = optionalNumber(profile.metrics.days_since_last_purchase);
  const returnPath = query.returnTo || `/app/advisor/clients/${clientId}`;
  const generatedAt = new Date(profile.generated_at).getTime();
  const isPlayActive = selectedPlay?.status === 'active'
    && selectedMember?.workflow_status !== 'removed'
    && (!selectedPlay.starts_at || new Date(selectedPlay.starts_at).getTime() <= generatedAt)
    && (!selectedPlay.ends_at || new Date(selectedPlay.ends_at).getTime() > generatedAt);
  const selectedMemberReservation = selectedMember
    ? (redemptionsByMemberId.get(numberValue(selectedMember.id)) ?? [])
        .find((redemption) => redemption.status === 'reserved') ?? null
    : null;
  const noApplyPanel = selectedMember && selectedPlay ? (
    <ClientNoApplyRequest
      separatePreferences={showPreferences}
      key={`${selectedMember.id}-${noApplyRequest?.id ?? 'new'}-${noApplyRequest?.status ?? ''}`}
      memberId={numberValue(selectedMember.id)}
      removed={selectedMember.workflow_status === 'removed'}
      request={noApplyRequest}
      canRequest={(!showPreferences || !selectedMemberReservation) && !noApplyResult.error && selectedMember.workflow_status !== 'removed'
        && selectedMember.benefit_status !== 'redeemed'
        && ['active', 'paused'].includes(selectedPlay?.status ?? '')
        && (!selectedPlay?.ends_at || new Date(selectedPlay.ends_at).getTime() > generatedAt)}
    />
  ) : null;
  const primaryOrderHref = selectedMemberReservation
    ? `/app/advisor/orders/${numberValue(selectedMemberReservation.order_id)}`
    : selectedMember && selectedPlay && !contactOnly && isPlayActive && (selectedMember.benefit_status === 'available' || selectedPlay.benefit_recurrence_mode === 'daily')
      ? `/app/advisor/new?client=${clientId}&playMember=${numberValue(selectedMember.id)}`
      : `/app/advisor/new?client=${clientId}`;

  return (
    <div className="space-y-4">
      <PageIntro
        eyebrow="Ficha comercial"
        title={profile.client.full_name?.trim() || 'Cliente sin nombre'}
        description={`${profile.client.phone?.trim() || 'Sin teléfono'} · Seguimiento comercial VIVO. Cliente compartido entre marcas.`}
        action={profile.classification.is_new_client ? <StatusBadge label="Cliente nuevo" tone="success" /> : undefined}
      />

      <div className="flex gap-2">
        {whatsappHref ? (
          <WhatsAppContactButton
            whatsappHref={!grouped && !preferencesEnabled && selectedMember && selectedPlay && isPlayActive && !selectedMember.contacted_at && selectedMember.benefit_status === 'available'
              ? whatsappHref + '?text=' + encodeURIComponent(renderPlayMessage(selectedPlay.greeting_template || DEFAULT_GREETING, {
                clientName: firstName(profile.client.full_name), advisorName, benefitLabel: '', validityLabel: playLastDayLabel(selectedPlay.ends_at),
              })) : whatsappHref}
            playMemberId={!grouped && !preferencesEnabled && selectedMember ? numberValue(selectedMember.id) : null}
            shouldRecordContact={Boolean(
              !grouped && !preferencesEnabled && selectedMember
              && isPlayActive
              && selectedMember.benefit_status === 'available'
              && !selectedMember.contacted_at
            )}
            hasContact={Boolean(selectedMember?.contacted_at)}
          />
        ) : (
          <div className="flex h-11 flex-1 items-center justify-center rounded-[13px] border border-[#2A3040] text-xs text-[#747E91]">
            Sin WhatsApp disponible
          </div>
        )}
        <Link
          href={primaryOrderHref}
          className="inline-flex h-11 flex-1 items-center justify-center rounded-[13px] border border-[#F0D000] px-4 text-sm font-semibold text-[#F7DA66]"
        >
          {selectedMemberReservation ? 'Ver pedido reservado' : 'Crear pedido'}
        </Link>
      </div>

      {process.env.VIVO_FIRST_CONTACT === '1' && ctx.roles.includes('advisor')
        && (await ctx.supabase.rpc('advisor_contact_enabled_v1')).data === true && (
        <FirstContact
          key={clientId}
          clientId={clientId}
          orderHref={selectedMemberReservation ? null : primaryOrderHref}
        />
      )}

      {showPreferences && <PreferencePanel client={clientId} profile={preferenceProfile} />}

      <div className="grid grid-cols-2 gap-2">
        <MetricCard label="Cierres" value={String(numberValue(profile.metrics.purchase_count))} detail="Compras registradas" />
        <MetricCard label="Facturación" value={moneyFormatter.format(numberValue(profile.metrics.net_revenue_usd))} detail="Total sin IVA" />
        <MetricCard
          label="Última compra"
          value={daysSince === null ? '—' : daysSince <= 0 ? 'Hoy' : `${Math.round(daysSince)} d`}
          detail={dateLabel(profile.metrics.last_purchase_on)}
        />
        <MetricCard
          label="Frecuencia promedio"
          value={cadence === null ? '—' : `${Math.round(cadence)} d`}
          detail={cadence === null ? 'Aún sin patrón' : 'Tiempo aproximado entre compras'}
        />
      </div>

      <SectionCard title="Resumen VIVO" subtitle={`Actualizado ${dateTimeLabel(profile.generated_at)}`}>
        <dl className="grid grid-cols-2 gap-3 text-xs">
          <div><dt className="text-[#747E91]">Primera compra</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(profile.metrics.first_purchase_on)}</dd></div>
          <div><dt className="text-[#747E91]">Ticket promedio</dt><dd className="mt-1 text-[#E2E6EF]">{profile.metrics.average_ticket_usd == null ? 'Sin dato' : moneyFormatter.format(numberValue(profile.metrics.average_ticket_usd))}</dd></div>
          <div><dt className="text-[#747E91]">Último obsequio</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(profile.metrics.last_gift_on)}</dd></div>
          <div><dt className="text-[#747E91]">Modalidad usada</dt><dd className="mt-1 text-[#E2E6EF]">{clientChannelLabel(profile)}</dd></div>
          <div><dt className="text-[#747E91]">Último asesor en compra</dt><dd className="mt-1 text-[#E2E6EF]">{profile.metrics.last_advisor_name?.trim() || 'Sin dato'}</dd></div>
          <div><dt className="text-[#747E91]">Fecha de cumpleaños</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(profile.client.birth_date)}</dd></div>
        </dl>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {profile.classification.needs_contact ? <StatusBadge label="Requiere contacto" tone="warning" /> : null}
          {numberValue(profile.pending_order_count) > 0 ? <StatusBadge label={`${numberValue(profile.pending_order_count)} pedido en curso`} tone="neutral" /> : null}
        </div>
      </SectionCard>

      {selectedMember && selectedPlay ? (
        <>
          <SectionCard
            title={selectedPlay.name}
            subtitle={treatment ? (brand === 'vivo' ? 'VIVO Fritos' : 'Muérdeme') + (contactOnly ? ' · Solo contacto' : ' · Gestión de Jugada') : 'Seguimiento de esta jugada'}
            action={selectedMember.benefit_status === 'redeemed'
              ? <StatusBadge label="Obsequio entregado" tone="success" />
              : <StatusBadge label={memberStageLabel(selectedMember)} tone={workflowTone(selectedMember.workflow_status)} />}
          >
            {scoped && offerLabel && mayPropose && <p className="mb-3 text-sm">{offerLabel}. Se verifica al cargar el pedido.</p>}
            {!contactOnly && !scoped && <div className="mb-3"><PlayConditionsCard play={selectedPlay} benefits={benefitOptions} defaultOpen={false} /></div>}
            {showPreferences && <div className="mb-3">{noApplyPanel}</div>}
            {selectedMemberReservation ? <p className="mb-2 text-xs text-amber-200">Beneficio reservado. Falta la entrega.</p>
              : unavailableWork && isPlayActive ? <p role="alert">Actualiza la ficha para verificar la gestión. Puedes seguir atendiendo.</p>
              : !mayPropose && isPlayActive && (grouped || selectedMember.benefit_status === 'available') ? (
                <p role="status" className="mb-2 text-sm text-amber-200">
                  Gestión en pausa. {preferenceProfile && !permitsPlayMessage(preferenceProfile, brand)
                    ? 'Esta ficha tiene una restricción para Jugadas. ' : ''}
                  Continúa la atención habitual y respeta los beneficios ya ofrecidos.
                </p>
              ) : linked && isPlayActive ? (
                <Link prefetch={false} className="mb-2 block rounded-xl border border-yellow-400 p-3 text-yellow-200"
                  href={'/app/advisor/plays?play=' + Number(selectedPlay.id) + '&focusMember=' + Number(selectedMember.id)}>
                  Abrir gestión en Jugadas
                </Link>
              ) : !linked && mayPropose && selectedPlay.message_template ? (
              <div className="mb-3">
                <PlayMessageCard
                  clientId={clientId}
                  validatePreference={preferencesEnabled}
                  guidance={selectedPlay.advisor_guidance}
                  template={selectedMember.contacted_at ? afterGreeting(selectedPlay.message_template) : selectedPlay.message_template}
                  clientName={firstName(profile.client.full_name)}
                  advisorName={advisorName}
                  benefitLabel={(selectedBenefitIds.length > 0
                    ? benefitOptions.filter((option) => selectedBenefitIds.includes(option.id))
                    : benefitOptions
                  ).map((option) => `${option.quantity} × ${option.name}`).join(' o ') || 'tu beneficio'}
                  validityLabel={playLastDayLabel(selectedPlay.ends_at)}
                  whatsappBaseHref={whatsappHref}
                  playMemberId={numberValue(selectedMember.id)}
                  isActive={isPlayActive && selectedMember.benefit_status === 'available'}
                  isCompleted={selectedMember.benefit_status === 'redeemed'}
                  isLaunched={Boolean(selectedMember.play_launched_at)}
                />
              </div>
            ) : null}
            {!contactOnly && !scoped && <div className="rounded-[16px] border border-[#2A3040] bg-[#0D1017] px-3.5 py-3 text-xs leading-5 text-[#AAB2C5]">
              <div className="mb-2 font-medium text-[#F5F7FB]">Beneficio para este cliente</div>
              <ClientBenefitSelector
                key={`${selectedMember.id}-${selectedBenefitIds.join('-') || 'none'}`}
                playMemberId={numberValue(selectedMember.id)}
                options={benefitOptions}
                selectedBenefitIds={selectedBenefitIds}
                selectionMode={selectedPlay.benefit_selection_mode || 'single'}
                purchaseRequirementMode={selectedPlay.purchase_requirement_mode || 'none'}
                minimumOrderAmountUsd={selectedPlay.minimum_order_amount_usd == null ? null : numberValue(selectedPlay.minimum_order_amount_usd)}
                isActive={isPlayActive && (selectedMember.benefit_status === 'available' || selectedPlay.benefit_recurrence_mode === 'daily')}
              />
            </div>}
            {!contactOnly && mayPropose && !selectedMemberReservation && selectedMember.benefit_status !== 'redeemed' && selectedMember.next_follow_up_at ? (
              <div className="mt-1 text-xs text-[#F7DA66]">Próximo seguimiento: {dateTimeLabel(selectedMember.next_follow_up_at)}</div>
            ) : null}
            <div className="mt-3">
              {!linked && mayPropose && !selectedMemberReservation && <ClientFollowUpPanel
                playMemberId={numberValue(selectedMember.id)}
                isActive={isPlayActive && selectedMember.benefit_status === 'available'}
                isCompleted={selectedMember.benefit_status === 'redeemed'}
                stageLabel={memberStageLabel(selectedMember)}
                hasContact={Boolean(selectedMember.contacted_at)}
                hasGreetingResponse={Boolean(selectedMember.responded_at)}
                isLaunched={Boolean(selectedMember.play_launched_at)}
                contactAttemptCount={numberValue(selectedMember.contact_attempt_count)}
              />}
            </div>
            <div className="mt-3">
              {!showPreferences && noApplyPanel}
            </div>
          </SectionCard>

          <SectionCard title="Foto de entrada" subtitle="Estos datos no cambian durante la jugada.">
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div><dt className="text-[#747E91]">Primera compra</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(selectedMember.first_purchase_on)}</dd></div>
              <div><dt className="text-[#747E91]">Última compra</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(selectedMember.last_purchase_on)}</dd></div>
              <div><dt className="text-[#747E91]">Cierres</dt><dd className="mt-1 text-[#E2E6EF]">{numberValue(selectedMember.purchase_count)}</dd></div>
              <div><dt className="text-[#747E91]">Facturación</dt><dd className="mt-1 text-[#E2E6EF]">{moneyFormatter.format(numberValue(selectedMember.net_revenue_usd))}</dd></div>
              <div><dt className="text-[#747E91]">Último obsequio</dt><dd className="mt-1 text-[#E2E6EF]">{dateLabel(selectedMember.last_gift_on)}</dd></div>
            </dl>
            {selectedMember.eligibility_reasons?.length ? (
              <div className="mt-3 rounded-[14px] bg-[#0D1017] px-3 py-2.5 text-xs leading-5 text-[#AAB2C5]">
                {selectedMember.eligibility_reasons.join(' · ')}
              </div>
            ) : null}
          </SectionCard>

          <SectionCard title="Historial de seguimiento" subtitle="Registro cronológico e inalterable.">
            {events.length === 0 ? (
              <EmptyBlock title="Aún sin movimientos" detail="El primer contacto que registres aparecerá aquí." />
            ) : (
              <div className="space-y-2.5">
                {events.map((event) => {
                  const actor = one(event.actor);
                  return (
                    <article key={String(event.id)} className="rounded-[16px] border border-[#232632] bg-[#0D1017] px-3.5 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="text-sm font-medium text-[#F5F7FB]">{eventLabel(event.event_type)}</div>
                        <div className="shrink-0 text-[10px] text-[#747E91]">{dateTimeLabel(event.created_at)}</div>
                      </div>
                      <div className="mt-1 text-xs text-[#8B93A7]">
                        {actor?.full_name?.trim() || 'Usuario'}
                        {channelLabel(event.channel) ? ` · ${channelLabel(event.channel)}` : ''}
                      </div>
                      {event.note ? <div className="mt-2 whitespace-pre-wrap text-xs leading-5 text-[#D4D9E4]">{event.note}</div> : null}
                      {event.follow_up_at ? <div className="mt-2 text-xs text-[#F7DA66]">Próximo: {dateTimeLabel(event.follow_up_at)}</div> : null}
                    </article>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </>
      ) : (
        <SectionCard title="Seguimiento de jugadas" subtitle="La ficha comercial funciona aunque el cliente no esté en una jugada activa.">
          <EmptyBlock title="Sin jugada activa" detail="Cuando este cliente entre en una lista asignada a ti, aquí podrás registrar contactos y resultados." href="/app/advisor/plays" cta="Ver mis jugadas" />
        </SectionCard>
      )}

      {memberships.length > 0 ? (
        <SectionCard title="Memoria de jugadas" subtitle="Historial compacto de contactos y beneficios de este cliente.">
          <div className="space-y-2">
            {memberships.map((member) => {
              const play = one(member.play);
              if (!play) return null;
              const memberId = numberValue(member.id);
              const memberRedemptions = redemptionsByMemberId.get(memberId) ?? [];
              const activeRedemptions = memberRedemptions.filter((redemption) => ['reserved', 'redeemed'].includes(redemption.status));
              const primaryRedemption = activeRedemptions[0] ?? memberRedemptions[0] ?? null;
              const redemptionProduct = primaryRedemption ? one(primaryRedemption.product) : null;
              const redemptionOrder = primaryRedemption ? one(primaryRedemption.order) : null;
              const isSelected = selectedMember && numberValue(selectedMember.id) === memberId;
              const historyHref = `/app/advisor/clients/${clientId}?playMember=${memberId}&returnTo=${encodeURIComponent(returnPath)}`;

              return (
                <article key={memberId} className={`rounded-[15px] border px-3.5 py-3 ${isSelected ? 'border-[#F0D000]/45 bg-[#1A180B]' : 'border-[#232632] bg-[#0D1017]'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={historyHref} className="block truncate text-sm font-medium text-[#F5F7FB] hover:text-[#F7DA66]">
                        {play.name}
                      </Link>
                      <div className="mt-1 text-[10px] text-[#747E91]">{dateLabel(play.starts_at)} — {dateLabel(play.ends_at)}</div>
                    </div>
                    <StatusBadge label={memberStageLabel(member)} tone={workflowTone(member.workflow_status)} />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#8B93A7]">
                    <span>{numberValue(member.contact_attempt_count) > 0 ? `${numberValue(member.contact_attempt_count)} contacto${numberValue(member.contact_attempt_count) === 1 ? '' : 's'}` : 'Sin contacto'}</span>
                    {play.rules_snapshot?.b6_contact_only === true ? <span>Solo contacto</span> : <span>Beneficio: {benefitStatusLabel(member.benefit_status)}</span>}
                    <span>Último movimiento: {dateTimeLabel(member.last_event_at)}</span>
                  </div>
                  {primaryRedemption ? (
                    <div className={`mt-2 rounded-xl border px-3 py-2 text-[10px] ${primaryRedemption.status === 'redeemed' ? 'border-emerald-400/20 bg-emerald-400/[0.05] text-emerald-100' : primaryRedemption.status === 'reserved' ? 'border-amber-400/20 bg-amber-400/[0.05] text-amber-100' : 'border-[#30303D] bg-[#15151C] text-[#8B93A7]'}`}>
                      <div className="font-medium">
                        {primaryRedemption.status === 'redeemed' ? 'Entregado' : primaryRedemption.status === 'reserved' ? 'Reservado' : 'Aplicación anulada'} · {numberValue(primaryRedemption.quantity)} × {redemptionProduct?.name?.trim() || 'Beneficio'}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 opacity-75">
                        <span>{redemptionOrder?.order_number || `Pedido #${primaryRedemption.order_id}`}</span>
                        <span>{dateTimeLabel(primaryRedemption.redeemed_at || primaryRedemption.reserved_at || primaryRedemption.created_at)}</span>
                        {primaryRedemption.status === 'redeemed' ? <span>Cargo comisión {moneyFormatter.format(numberValue(primaryRedemption.advisor_charge_usd))}</span> : null}
                        {numberValue(primaryRedemption.customer_paid_difference_usd) > 0 ? <span>Diferencia cliente {moneyFormatter.format(numberValue(primaryRedemption.customer_paid_difference_usd))}</span> : null}
                      </div>
                    </div>
                  ) : member.last_note ? (
                    <div className="mt-2 line-clamp-2 text-[10px] leading-4 text-[#AAB2C5]">{member.last_note}</div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </SectionCard>
      ) : null}

      {profile.pending_orders.length > 0 ? (
        <SectionCard title="Pedidos en curso" subtitle="Operación viva del cliente.">
          <div className="space-y-2">
            {profile.pending_orders.map((order) => (
              <Link
                key={String(order.id)}
                href={withAdvisorReturnTo(`/app/advisor/orders/${order.id}`, returnPath)}
                className="flex items-center justify-between gap-3 rounded-[15px] border border-[#232632] bg-[#0D1017] px-3.5 py-3"
              >
                <div>
                  <div className="text-sm font-medium text-[#F5F7FB]">Pedido {order.order_number || `#${order.id}`}</div>
                  <div className="mt-1 text-xs text-[#8B93A7]">{dateTimeLabel(order.created_at)} · {order.status}</div>
                </div>
                <div className="text-sm font-semibold text-[#F7DA66]">{moneyFormatter.format(numberValue(order.total_usd))}</div>
              </Link>
            ))}
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Actividad comercial reciente" subtitle="Compras y obsequios históricos o vivos.">
        {profile.recent_activity.length === 0 ? (
          <EmptyBlock title="Sin actividad registrada" detail="Todavía no hay compras u obsequios visibles para este cliente." />
        ) : (
          <div className="space-y-2">
            {profile.recent_activity.map((activity) => (
              <article key={activity.fact_key} className="rounded-[15px] border border-[#232632] bg-[#0D1017] px-3.5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-[#F5F7FB]">
                      {activity.event_kind === 'gift_only' ? 'Obsequio sin compra' : 'Compra'}
                    </div>
                    <div className="mt-1 text-xs text-[#8B93A7]">{dateTimeLabel(activity.purchased_at)} · {activity.origin === 'historical' ? 'Histórico' : 'Vivo'}</div>
                  </div>
                  <div className="text-sm font-semibold text-[#F7DA66]">{moneyFormatter.format(numberValue(activity.net_total_usd))}</div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {activity.has_gift ? <StatusBadge label="Llevó obsequio" tone="success" /> : null}
                  {activity.fulfillment ? <StatusBadge label={activity.fulfillment === 'delivery' ? 'Delivery' : 'Pickup'} tone="neutral" /> : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
