'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@supabase/supabase-js';
import { decodeMenuEditor } from '@/lib/brands/menu-model';
import { searchMuerdemeOrderMenu,loadMuerdemeOrderMenu } from '@/lib/brands/order-menu-actions';
import { bindDraftTerms } from '@/lib/crm/play-group-terms';
import { scheduleDays, scheduleLoad, type ScheduleDay, type ScheduleLoad } from '@/lib/crm/play-schedule';
export type { ScheduleDay, ScheduleLoad };
import { reviewGroupDraft, type ReviewSummary } from '@/lib/crm/play-group-review';
import { catalogMatches, prepareDistribution, type Brand, type GroupDraft, type GroupPlan, type GroupHeader, type Revision } from '@/lib/crm/play-group-plan';
import { requireAdminContext, requireMasterOrAdminContext } from '@/lib/auth';
import { allowsCrmCatalogProduct } from '@/lib/crm/play-order';
import { isCouponCatalogProduct, readCrmCoupon, COUPON_FAMILIES, type CouponFamily } from '@/lib/crm/coupon';
import { offerRestRules, type OfferRestInput } from '@/lib/crm/offer-rest';
import { purchasedProductRules, type PurchasedProductInput } from '@/lib/crm/purchased-products';

const PLAY_KINDS = ['anniversary', 'loyalty', 'new_client', 'reconnect', 'seasonal', 'custom'] as const;

export async function reviewPlayNoApplyAction(requestId: number, approve: boolean, reviewNote: string) {
  try {
    const ctx = await requireAdminContext();
    const note = String(reviewNote ?? '').trim();
    if (!Number.isSafeInteger(requestId) || requestId <= 0 || typeof approve !== 'boolean' || note.length < 10 || note.length > 500) {
      return { ok: false, message: 'Justifica la decisión en 10 a 500 caracteres.' };
    }
    const { data, error } = await ctx.supabase.rpc('crm_review_play_no_apply_v1', {
      p_request_id: requestId, p_approve: approve, p_review_note: note,
    });
    if (error) return { ok: false, message: error.message };
    revalidatePath('/app/master/plays');
    revalidatePath('/app/admin/jugadas');
    revalidatePath('/app/advisor/plays');
    const clientId = Number((data as { client_id?: number } | null)?.client_id);
    if (clientId > 0) revalidatePath(`/app/advisor/clients/${clientId}`);
    return { ok: true, message: approve ? 'No aplica aprobado. Cliente excluido de la base evaluable.' : 'Solicitud rechazada. El cliente sigue contando.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'No se pudo resolver la solicitud.' };
  }
}
const FULFILLMENT_FILTERS = ['any', 'pickup', 'delivery'] as const;
const ANNIVERSARY_MODES = ['any', 'include', 'exclude'] as const;
const BENEFIT_PRODUCT_TYPES = ['product', 'combo', 'promo', 'gambit', 'service'] as const;
const BENEFIT_SELECTION_MODES = ['single', 'multiple'] as const;
const PURCHASE_REQUIREMENT_MODES = ['none', 'minimum_order'] as const;
const OVERLAP_POLICIES = ['exclusive', 'selected_compatible'] as const;
const BENEFIT_STACK_POLICIES = ['one_per_order', 'allow_multiple'] as const;

export type PlayKind = (typeof PLAY_KINDS)[number];
export type PlayFulfillmentFilter = (typeof FULFILLMENT_FILTERS)[number];
export type PlayAnniversaryMode = (typeof ANNIVERSARY_MODES)[number];
export type PlayBenefitSelectionMode = (typeof BENEFIT_SELECTION_MODES)[number];
export type PlayPurchaseRequirementMode = (typeof PURCHASE_REQUIREMENT_MODES)[number];
export type PlayOverlapPolicy = (typeof OVERLAP_POLICIES)[number];
export type PlayBenefitStackPolicy = (typeof BENEFIT_STACK_POLICIES)[number];

export type PlayBenefitInput = {
  productId: number;
  quantity: number;
  unitBenefitValueUsd: number;
  unitAdvisorCostUsd: number;
  unitCompanyCostUsd: number;
  upgradeProductIds: number[];
};

export type SavePlayDraftInput = OfferRestInput & PurchasedProductInput & {
  previousListOnly?: boolean;
  giftFilterOnly?: boolean;
  excludePreviousMonthGifts?: boolean;
  coupon?: { capUsd: number; families?: CouponFamily[]; autoIncludeNewProducts?: boolean; advisorContributionUsd: number | null; costsReviewed: boolean } | null;
  playId?: number | null;
  name: string;
  description?: string;
  advisorGuidance?: string;
  greetingTemplate?: string;
  messageTemplate?: string;
  kind: PlayKind;
  startsOn: string;
  endsOn: string;
  plannedBudgetUsd?: number | null;
  benefits: PlayBenefitInput[];
  benefitSelectionMode: PlayBenefitSelectionMode;
  purchaseRequirementMode: PlayPurchaseRequirementMode;
  minimumOrderAmountUsd?: number | null;
  recurrenceMode?: 'once' | 'daily';
  benefitFulfillment?: 'any' | 'pickup' | 'delivery_zone_1';
  overlapPolicy: PlayOverlapPolicy;
  compatiblePlayIds?: number[];
  benefitStackPolicy: PlayBenefitStackPolicy;
  evaluationWindowDays: number;
  metricWindow: number;
  minPurchaseCount: number;
  maxPurchaseCount?: number | null;
  minNetRevenueUsd: number;
  minDaysSincePurchase?: number | null;
  maxDaysSincePurchase?: number | null;
  firstPurchaseFrom?: string;
  firstPurchaseTo?: string;
  lastPurchaseFrom?: string;
  lastPurchaseTo?: string;
  lastGiftFrom?: string;
  lastGiftTo?: string;
  includeNeverGifted?: boolean;
  anniversaryMode: PlayAnniversaryMode;
  anniversaryMonth?: number | null;
  fulfillment: PlayFulfillmentFilter;
  includedAdvisorIds: string[];
};

export type PlayActionResult = {
  ok: boolean;
  playId?: number;
  message?: string;
  error?: string;
  revision?: PlayAudiencePreview;
};

export type PlayAudiencePreview = {
  token: string;
  added: number;
  removed: number;
  protected: number;
  total: number;
  clients: Array<{ client_id: number; name: string; advisor: string | null; action: 'add' | 'remove' | 'keep' | 'protected' }>;
};

export async function reopenPlayDesignAction(playId: number, reason: string): Promise<PlayActionResult> {
  try {
    const ctx = await requireAdminContext();
    if (!Number.isSafeInteger(playId) || playId <= 0) throw new Error('Selecciona una jugada válida.');
    const { error } = await ctx.supabase.rpc('crm_reopen_unshared_play_v1', {
      p_play_id: playId, p_reason: cleanText(reason, 500),
    });
    if (error) throw new Error(error.message);
    revalidatePath('/app/master/plays');
    return { ok: true, playId, message: 'Volviste al diseño. Ajusta, prueba y confirma nuevamente antes de compartir.' };
  } catch (error) { return actionError(error); }
}

export async function revisePlayAudienceAction(
  input: SavePlayDraftInput, token?: string, reason?: string,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireAdminContext();
    const playId = Number(input.playId);
    if (!Number.isSafeInteger(playId) || playId <= 0) throw new Error('Selecciona una jugada válida.');
    const rules = input.giftFilterOnly && input.excludePreviousMonthGifts
      ? { _gift_filter_only: true }
      : input.previousListOnly
        ? { ...offerRestRules(input), _previous_list_only: true }
        : rulesFromInput(input, []);
    const { data, error } = await ctx.supabase.rpc('crm_revise_play_audience_v1', {
      p_play_id: playId,
      p_rules: rules,
      p_apply: token !== undefined, p_token: token ?? null, p_reason: cleanText(reason, 500) || null,
    });
    if (error) throw new Error(error.message);
    if (token !== undefined) {
      revalidatePath('/app/master/plays');
      revalidatePath('/app/advisor/plays');
      revalidatePath('/app/advisor/clients');
    }
    return { ok: true, playId, revision: data as PlayAudiencePreview,
      message: token === undefined ? 'Prueba lista. Revisa los cambios antes de aplicarlos.' : 'Filtros y lista actualizados; el historial se conserva.' };
  } catch (error) { return actionError(error); }
}

export type PlayLifecycleCommand = 'pause' | 'resume' | 'close';

export type AmendPublishedPlayMessageInput = {
  playId: number;
  greetingTemplate?: string;
  messageTemplate?: string;
  advisorGuidance?: string;
  reason: string;
};

export type AddManualPlayMemberInput = {
  playId: number;
  clientId: number;
  advisorId: string;
  reason: string;
};

function cleanText(value: unknown, maxLength: number) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function finiteNumber(value: unknown, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNonNegativeInteger(value: unknown) {
  if (value == null || value === '') return null;
  const parsed = Math.trunc(finiteNumber(value, Number.NaN));
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Uno de los límites numéricos no es válido.');
  return parsed;
}

function dateKey(value: unknown, label: string, required = false) {
  const text = cleanText(value, 10);
  if (!text && !required) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T12:00:00-04:00`))) {
    throw new Error(`${label} no tiene una fecha válida.`);
  }
  return text;
}

function startBoundary(date: string) {
  return `${date}T00:00:00-04:00`;
}

function endBoundary(date: string) {
  return `${date}T23:59:59.999-04:00`;
}

function normalizeKind(value: unknown): PlayKind {
  return PLAY_KINDS.includes(value as PlayKind) ? (value as PlayKind) : 'custom';
}

function normalizeFulfillment(value: unknown): PlayFulfillmentFilter {
  return FULFILLMENT_FILTERS.includes(value as PlayFulfillmentFilter)
    ? (value as PlayFulfillmentFilter)
    : 'any';
}

function normalizeAnniversaryMode(value: unknown): PlayAnniversaryMode {
  return ANNIVERSARY_MODES.includes(value as PlayAnniversaryMode)
    ? (value as PlayAnniversaryMode)
    : 'any';
}

function normalizeBenefitSelectionMode(value: unknown): PlayBenefitSelectionMode {
  return BENEFIT_SELECTION_MODES.includes(value as PlayBenefitSelectionMode)
    ? (value as PlayBenefitSelectionMode)
    : 'single';
}

function normalizePurchaseRequirementMode(value: unknown): PlayPurchaseRequirementMode {
  return PURCHASE_REQUIREMENT_MODES.includes(value as PlayPurchaseRequirementMode)
    ? (value as PlayPurchaseRequirementMode)
    : 'none';
}

function normalizeOverlapPolicy(value: unknown): PlayOverlapPolicy {
  return OVERLAP_POLICIES.includes(value as PlayOverlapPolicy)
    ? (value as PlayOverlapPolicy)
    : 'exclusive';
}

function normalizeBenefitStackPolicy(value: unknown): PlayBenefitStackPolicy {
  return BENEFIT_STACK_POLICIES.includes(value as PlayBenefitStackPolicy)
    ? (value as PlayBenefitStackPolicy)
    : 'one_per_order';
}

function normalizeCompatiblePlayIds(value: unknown, currentPlayId: number) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((candidate) => Math.trunc(finiteNumber(candidate, 0)))
      .filter((candidate) => candidate > 0 && candidate !== currentPlayId),
  )).slice(0, 50);
}

function normalizeAdvisorIds(value: unknown) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((candidate) => cleanText(candidate, 36).toLowerCase())
      .filter((candidate) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(candidate)),
  )).slice(0, 200);
}

async function syncPlayCompatibilities(
  supabase: Awaited<ReturnType<typeof requireMasterOrAdminContext>>['supabase'],
  playId: number,
  overlapPolicy: PlayOverlapPolicy,
  compatiblePlayIds: number[],
  actorUserId: string,
) {
  const { error: clearLowError } = await supabase
    .from('crm_play_compatibilities')
    .delete()
    .eq('play_id_low', playId);
  if (clearLowError) throw new Error(clearLowError.message);

  const { error: clearHighError } = await supabase
    .from('crm_play_compatibilities')
    .delete()
    .eq('play_id_high', playId);
  if (clearHighError) throw new Error(clearHighError.message);

  if (overlapPolicy !== 'selected_compatible' || compatiblePlayIds.length === 0) return;

  const { data: availablePlays, error: availableError } = await supabase
    .from('crm_plays')
    .select('id, overlap_policy')
    .in('id', compatiblePlayIds);
  if (availableError) throw new Error(availableError.message);

  const compatibleIds = (availablePlays ?? [])
    .filter((play) => play.overlap_policy === 'selected_compatible')
    .map((play) => Number(play.id));
  if (compatibleIds.length !== compatiblePlayIds.length) {
    throw new Error('Cada jugada compatible también debe permitir convivencia seleccionada.');
  }

  const { error: insertError } = await supabase
    .from('crm_play_compatibilities')
    .insert(compatibleIds.map((compatiblePlayId) => ({
      play_id_low: Math.min(playId, compatiblePlayId),
      play_id_high: Math.max(playId, compatiblePlayId),
      created_by_user_id: actorUserId,
    })));
  if (insertError) throw new Error(insertError.message);
}

function rulesFromInput(input: SavePlayDraftInput, excludedClientIds: number[]) {
  const minPurchaseCount = Math.max(0, Math.trunc(finiteNumber(input.minPurchaseCount, 1)));
  const maxPurchaseCount = optionalNonNegativeInteger(input.maxPurchaseCount);
  const minNetRevenueUsd = Math.max(0, finiteNumber(input.minNetRevenueUsd, 0));
  const minDaysSincePurchase = optionalNonNegativeInteger(input.minDaysSincePurchase);
  const maxDaysSincePurchase = optionalNonNegativeInteger(input.maxDaysSincePurchase);
  const anniversaryMode = normalizeAnniversaryMode(input.anniversaryMode);
  const anniversaryMonth = input.anniversaryMonth == null || input.anniversaryMonth === 0
    ? null
    : Math.trunc(finiteNumber(input.anniversaryMonth, Number.NaN));

  if (maxPurchaseCount != null && maxPurchaseCount < minPurchaseCount) {
    throw new Error('El máximo de compras no puede ser menor que el mínimo.');
  }
  if (minDaysSincePurchase != null && maxDaysSincePurchase != null && maxDaysSincePurchase < minDaysSincePurchase) {
    throw new Error('El máximo de días no puede ser menor que el mínimo.');
  }
  if (anniversaryMonth != null && (!Number.isFinite(anniversaryMonth) || anniversaryMonth < 1 || anniversaryMonth > 12)) {
    throw new Error('El mes de aniversario debe estar entre 1 y 12.');
  }
  if (anniversaryMode !== 'any' && anniversaryMonth == null) {
    throw new Error('Selecciona el mes que deseas incluir o excluir por aniversario.');
  }

  return {
    ...offerRestRules(input),
    ...purchasedProductRules(input),
    play_type: normalizeKind(input.kind),
    min_purchase_count: minPurchaseCount,
    max_purchase_count: maxPurchaseCount,
    min_net_revenue_usd: Number(minNetRevenueUsd.toFixed(2)),
    min_days_since_purchase: minDaysSincePurchase,
    max_days_since_purchase: maxDaysSincePurchase,
    first_purchase_from: dateKey(input.firstPurchaseFrom, 'La compra inicial desde'),
    first_purchase_to: dateKey(input.firstPurchaseTo, 'La compra inicial hasta'),
    last_purchase_from: dateKey(input.lastPurchaseFrom, 'La última compra desde'),
    last_purchase_to: dateKey(input.lastPurchaseTo, 'La última compra hasta'),
    last_gift_from: dateKey(input.lastGiftFrom, 'El último obsequio desde'),
    last_gift_to: dateKey(input.lastGiftTo, 'El último obsequio hasta'),
    include_never_gifted: input.includeNeverGifted !== false,
    exclude_previous_month_gifts: input.excludePreviousMonthGifts === true,
    anniversary_mode: anniversaryMode,
    anniversary_month: anniversaryMonth,
    fulfillment: normalizeFulfillment(input.fulfillment),
    included_advisor_ids: normalizeAdvisorIds(input.includedAdvisorIds),
    excluded_client_ids: Array.from(new Set(excludedClientIds.filter((id) => Number.isInteger(id) && id > 0))),
  };
}

function readExcludedClientIds(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const ids = (value as Record<string, unknown>).excluded_client_ids;
  if (!Array.isArray(ids)) return [];
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function actionError(error: unknown): PlayActionResult {
  return {
    ok: false,
    error: error instanceof Error ? error.message : 'No se pudo completar la acción de la jugada.',
  };
}

async function insertPlayBenefitUpgrades(
  supabase: Awaited<ReturnType<typeof requireMasterOrAdminContext>>['supabase'],
  playId: number,
  benefitOptions: Array<PlayBenefitInput>,
  insertedBenefits: Array<{ id: number | string; product_id: number | string }>,
) {
  const benefitIdByProduct = new Map(
    insertedBenefits.map((row) => [Number(row.product_id), Number(row.id)]),
  );
  const upgrades = benefitOptions.flatMap((option) => option.upgradeProductIds.map((targetProductId, index) => ({
    play_id: playId,
    play_benefit_id: benefitIdByProduct.get(option.productId),
    target_product_id: targetProductId,
    target_quantity: Number(option.quantity.toFixed(3)),
    sort_order: index + 1,
  })));

  if (upgrades.some((upgrade) => !upgrade.play_benefit_id)) {
    throw new Error('No se pudo relacionar una ampliación con su beneficio base.');
  }
  if (upgrades.length === 0) return;

  const { error } = await supabase.from('crm_play_benefit_upgrades').insert(upgrades);
  if (error) throw new Error(error.message);
}


export type ReleaseBudget = { companyCents:number; advisorCents:number; valueCents:number; limitCents:number };
export type ReleaseWindow = { start:string; end:string; special?:boolean; customDays?:boolean };
const budgetError = 'Revisa el presupuesto de la empresa en la definición. Debe cubrir todas las ofertas y sus costos validados.';
function checkedBudget(raw:unknown, cut:GroupDraft):ReleaseBudget {
  const b = raw as ReleaseBudget | null;
  const {definition} = cut;
  const limit = definition.plannedBudgetUsd;
  const cheques = new Set(cut.plan?.groups.filter(g=>g.cheque).map(g=>g.id));
  const uses = cut.assignments.filter(a=>cheques.has(a.groupId)).length;
  const standard = cut.plan?.groups.some(g=>g.kind==='benefit' && !g.cheque && !g.menuOffer);
  if (!b || ![b.companyCents,b.advisorCents,b.valueCents,b.limitCents].every(v=>Number.isSafeInteger(v) && v>=0)
    || !b.limitCents || typeof limit !== 'number' || b.limitCents !== Math.round(limit*100) || b.companyCents>b.limitCents
    || b.valueCents!==uses*400 || b.advisorCents!==uses*100
    || (definition.brand==='vivo' && (standard ? b.companyCents<uses*300 : b.companyCents!==uses*300))) throw Error(budgetError);
  return {companyCents:b.companyCents,advisorCents:b.advisorCents,valueCents:b.valueCents,limitCents:b.limitCents};
}

// Only a saved revision can enter the native publisher. Never accept an audience from the browser.
type GroupCommand =
  | { op: 'list' }
  | { op: 'get'; id: string }
  | { op: 'review'; revision: Revision }
  | { op: 'schedule' | 'activate'; revision: Revision; day: string; maximum: number; follow: boolean;
      expectedBudget?: ReleaseBudget; days?: ScheduleDay[]; expected?: ScheduleLoad[] }
  | { op: 'preview'; input: SavePlayDraftInput; brand: Brand; revision?: Revision }
  | { op: 'save'; revision: Revision; excluded: number[]; plan: GroupPlan | null };

export async function groupDraftAction(cmd: GroupCommand): Promise<
  { ok: true; draft: GroupDraft } | { ok: true; list: GroupHeader[] }
  | { ok: true; review: ReviewSummary; release?: ReleaseWindow; blocked?:string }
  | { ok: true; count:number; published:boolean; budget?:ReleaseBudget; days?:ScheduleLoad[] } | { ok: false; message: string }
> {
  if (process.env.VIVO_PLAY_GROUPS !== '1') return { ok: false, message: 'Los borradores de grupos están desactivados.' };
  const ctx = await requireAdminContext();
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { ok: false, message: 'Falta la configuración de borradores privados.' };
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  async function rpc<T>(request: Record<string, unknown>): Promise<T> {
    const {data, error} = await db.rpc('crm_play_group_draft_v1', { p_request: { ...request, actorId: ctx.user.id } });
    if (error?.code === 'P3001') throw Error('Cambiaron las preferencias de la lista. Vuelve a probar los filtros.');
    if (error || data == null) throw Error(error?.code === '40001'
      ? 'Otra sesión modificó el borrador. Vuelve a abrirlo antes de guardar.'
      : 'No se pudo verificar el borrador. Consulta la lista antes de reintentar.');
    return data as T;
  }
  try {
    if (cmd.op === 'list') return { ok: true, list: await rpc<GroupHeader[]>({op:'list'}) };
    if (cmd.op === 'get') return { ok: true, draft: await rpc<GroupDraft>({op:'get', id:cmd.id}) };
    if (cmd.op === 'preview') {
      const { input, brand, revision } = cmd;
      const name = cleanText(input.name, 120);
      if (!name || input.playId || input.kind === 'anniversary' || !['vivo','muerdeme'].includes(brand))
        throw Error('Revisa nombre, marca y tipo. Aniversario conserva su recorrido habitual.');
      const startsOn = dateKey(input.startsOn, 'La fecha inicial', true);
      const endsOn = dateKey(input.endsOn, 'La fecha final', true);
      if (startsOn > endsOn) throw Error('Revisa las fechas de la jugada.');
      const filters = rulesFromInput(input, []);
      if (!filters.included_advisor_ids.length) throw Error('Selecciona al menos un asesor.');
      if (input.purchaseRequirementMode === 'minimum_order' && (!Number.isFinite(input.minimumOrderAmountUsd) || Number(input.minimumOrderAmountUsd) <= 0))
        throw Error('Indica una compra mínima mayor que cero.');
      if (input.plannedBudgetUsd != null && (!Number.isFinite(input.plannedBudgetUsd) || input.plannedBudgetUsd < 0))
        throw Error('Revisa el presupuesto disponible.');
      if (!Number.isInteger(input.evaluationWindowDays) || input.evaluationWindowDays < 7 || input.evaluationWindowDays > 365)
        throw Error('La ventana de evaluación debe estar entre 7 y 365 días.');
      const overlap = normalizeOverlapPolicy(input.overlapPolicy);
      const compatible = overlap === 'exclusive' ? [] : normalizeCompatiblePlayIds(input.compatiblePlayIds, 0);
      if (overlap !== 'exclusive' && !compatible.length) throw Error('Selecciona las jugadas compatibles.');
      const metric = Math.max(2, Math.min(50, Math.trunc(finiteNumber(input.metricWindow, 6))));
      const definition = { ...input, brand, name, startsOn, endsOn, filters, playId:null, benefits:[], coupon:null,
        kind:filters.play_type, metricWindow:metric, overlapPolicy:overlap, compatiblePlayIds:compatible };
      const draft = await rpc<GroupDraft>({op:'preview', definition, rules_snapshot:filters, starts_at:startBoundary(startsOn),
        ends_at:endBoundary(endsOn), metric_window:metric, overlap_policy:overlap, compatible_play_ids:compatible,
        id:revision?.id, version:revision?.version});
      return { ok:true, draft };
    }
    if (cmd.op !== 'save' && cmd.op !== 'review' && cmd.op !== 'schedule' && cmd.op !== 'activate') throw Error('Acción no disponible.');
    if (cmd.op !== 'save' && process.env.VIVO_B6_REVIEW !== '1') throw Error('Revisión no disponible.');
    if ((cmd.op === 'schedule' || cmd.op === 'activate') && process.env.VIVO_B6_ACTIVATE !== '1')
      throw Error('La publicación de grupos está desactivada.');
    const {id, version} = cmd.revision;
    const cut = await rpc<GroupDraft>({op:'get', id});
    if (cut.version !== version) throw Error('Otra sesión modificó el borrador. Vuelve a abrirlo antes de guardar.');
    const {excluded,plan:inputPlan} = cmd.op === 'save' ? cmd : cut;
    const {original, assignments, products} = prepareDistribution(cut, excluded, inputPlan);
    const special = !!inputPlan?.groups.some(g=>g.menuOffer || g.cheque);
    if (special && process.env.VIVO_B6_REVIEW !== '1') throw Error('Revisión de ofertas no disponible.');
    const ordersReady = process.env.VIVO_B6_ORDER === '1' && process.env.NEXT_PUBLIC_VIVO_B6_ORDER === '1';
    const blocked = special && (!ordersReady || process.env.VIVO_B6_ACTIVATE !== '1')
      ? 'La publicación de estas ofertas y su canje en Pedidos aún no están habilitados.' : undefined;
    if (blocked && (cmd.op==='schedule' || cmd.op==='activate')) throw Error(blocked);
    const plan = inputPlan && special ? await bindDraftTerms(inputPlan,{
      search:page=>searchMuerdemeOrderMenu('', 'burger', page),graph:loadMuerdemeOrderMenu
    },cmd.op !== 'save') : inputPlan;
    if (cut.definition.recurrenceMode === 'daily' && plan?.groups.some(g => g.coupon || g.benefits.length > 1))
      throw Error('La recurrencia diaria admite un solo beneficio por grupo y excluye los cupones de uso único.');
    const names = new Map<number,string>();
    if (products.length) {
      const { data: rows, error } = await ctx.supabase.from('products')
        .select('id,name,type,extra_fields,inventory_group').in('id',products).eq('is_active',true).in('type',[...BENEFIT_PRODUCT_TYPES]);
      if (error || !rows || rows.length !== products.length) throw Error('Verifica que todos los productos sigan disponibles.');
      for (const row of rows) {
        names.set(Number(row.id),row.name);
        if (!allowsCrmCatalogProduct(row) || !catalogMatches(cut.definition.brand, row.extra_fields?.commercial_brand, row.inventory_group))
          throw Error('Revisa el catálogo de la marca antes de guardar.');
        if (cut.definition.brand === 'muerdeme' && row.extra_fields?.commercial_brand !== 'muerdeme') {
          const ref = 'vivo:' + row.id;
          // A shared drink uses a vivo: reference. Only a native menu item has a graph UUID.
          const {data, error: lookupError} = await ctx.supabase.rpc('admin_muerdeme_menu_editor_v1',
            {p_entry_id:null, p_kind:'combo', p_reference_query:String(row.name).slice(0,60)});
          if (lookupError || !data || !decodeMenuEditor(data).lookups.some(e => e.entryId === ref && e.kind === 'drink' && !e.archived))
            throw Error('No se pudo verificar la bebida compartida en el menú de Muérdeme.');
        }
      }
    }
    const release: ReleaseWindow = {start:cut.definition.startsOn,end:cut.definition.endsOn};
    if (process.env.VIVO_B6_CUSTOM_DAYS === '1') {
      release.customDays = true;
      // B4 closes the agenda at midnight after the month that started the play.
      const [year,month]=release.start.split('-').map(Number);
      const lastDay=new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
      if (release.end > lastDay) release.end = lastDay;
    }
    if (special) release.special = true;
    const thursday = plan?.groups.find(g=>g.menuOffer)?.menuOffer?.weekStartsOn;
    if (thursday) {
      const offset = (days:number) => new Date(Date.parse(thursday+'T12:00:00Z')+days*86400000).toISOString().slice(0,10);
      if (release.start < offset(-1)) release.start = offset(-1);
      if (release.end > offset(3)) release.end = offset(3);
    }
    let actions:number | undefined;
    if (cmd.op === 'review' || (special && cmd.op === 'schedule')) {
      if (!plan) throw Error('Guarda primero la distribución en grupos.');
      // Use the authenticated session for these checks, never the service client.
      const {data,error} = await ctx.supabase.rpc('crm_b6_review_v1', {p_id:id,p_version:version});
      if (error?.code === 'P6003') throw Error('Cambió el público, un asesor o una preferencia. Vuelve a probar los filtros.');
      if (error?.code === 'P6002') throw Error('Revisa la marca y la vigencia del borrador.');
      if (error || !data) throw Error('No se pudo verificar esta versión. Actualiza los borradores.');
      const review = reviewGroupDraft(cut,data,names).summary;
      actions = review.actions;
      if (cmd.op==='review') return {ok:true,review,blocked,
        release:process.env.VIVO_B6_ACTIVATE === '1' && !blocked ? release : undefined};
    }
    if (cmd.op === 'schedule' || cmd.op === 'activate') {
      const day = dateKey(cmd.day, 'El primer día', true);
      if (thursday && (cmd.follow || day < release.start || day > release.end))
        throw Error('Muérdeme permite el contacto de miércoles a domingo de la tanda, sin seguimiento.');
      if (!plan || day < release.start || day > release.end ||
        !Number.isInteger(cmd.maximum) || cmd.maximum < 1 || cmd.maximum > 500 || typeof cmd.follow !== 'boolean')
        throw Error('Revisa el primer día y la cantidad de tareas por asesor.');
      const preview = cmd.op === 'schedule';
      // Acknowledgement only. The writer rechecks eligibility and computes the
      // costs inside the transaction. Replaying a closed batch stays idempotent.
      if (special && !preview) checkedBudget(cmd.expectedBudget,cut);
      const args = {p_id:id,p_version:version,p_day:day,p_max:cmd.maximum,p_follow:cmd.follow,p_preview:preview};
      if ((cmd.days !== undefined && !release.customDays) ||
          (cmd.expected !== undefined && (preview || cmd.days === undefined)))
        throw Error('Actualiza el calendario y vuelve a revisar la distribución.');
      const dates = cmd.days === undefined ? null : scheduleDays(cmd.days,release.start,release.end,day,cmd.maximum);
      const expected = dates && !preview
        ? scheduleLoad(cmd.expected,dates,cut.audience,plan,assignments)
          .map(({day,advisor,used,max,assigned})=>({day,advisor,used,max,assigned})) : null;
      const {data,error} = dates
        ? await ctx.supabase.rpc('crm_b6_schedule_v2',{...args,p_days:dates,p_expected:expected})
        : await ctx.supabase.rpc('crm_b6_activate_v1',args);
      if (error) {
        const reasons: Record<string,string> = {
          '42501':'La publicación requiere Administración y los módulos activos.',
          P6001:'Actualiza la versión del borrador.', P6002:'Verifica marca y vigencia.',
          P6003:'Hay un cruce o un cambio de elegibilidad. Vuelve a comprobar la lista.',
          P6004:'La distribución ya está cerrada. Revisa la agenda.',
          P6005:'La carga supera la vigencia. Revisa fecha, mes y máximo por día.',
          P6010:'Cambió la carga de trabajo. Revisa la distribución otra vez antes de confirmar.',
          P6006:'Esta modalidad requiere validación antes de publicarse.',
          P6103:'Falta validar la oferta con las variantes y precios del menú de Muérdeme.',
          P6107:'La activación de estas ofertas aún no está habilitada en el sistema.',
          P6108:thursday ? 'Verifica el costo adicional certificado de cada oferta de Muérdeme y el presupuesto disponible.' : budgetError,
          P6109:thursday ? 'Revisa la semana, el menú y los costos de las ofertas de Muérdeme antes de publicar.'
            : 'Revisa que el cheque sea de NC o LC y que coincida con el tipo de Jugada y las condiciones guardadas.',
        };
        throw Error(reasons[error.code] || 'Revisa el estado del reparto antes de reintentar.');
      }
      if (data?.ok!==true || !Number.isSafeInteger(data.count) || data.count < 0 || (actions!==undefined && actions!==data.count))
        throw Error('No llegó una confirmación válida. Revisa la agenda.');
      const budget = preview && special ? checkedBudget(data.budget,cut) : undefined;
      const days = preview && dates ? scheduleLoad(data.days,dates,cut.audience,plan,assignments) : undefined;
      if (days && days.reduce((sum,row)=>sum+row.assigned,0) !== data.count)
        throw Error('El total de tareas cambió. Vuelve a consultar el calendario.');
      if (!preview) {
        revalidatePath('/app/admin/jugadas');
        revalidatePath('/app/advisor/plays');
        revalidatePath('/app/advisor/tasks');
      }
      return {ok:true,count:data.count,published:!preview,...(budget ? {budget} : {}),...(days ? {days} : {})};
    }
    const draft = await rpc<GroupDraft>({op:'save', id, version, excluded, plan, original, assignments});
    return {ok:true,draft};
  } catch (error) {
    return {ok:false, message:error instanceof Error && !(error instanceof TypeError) ? error.message : 'No se pudo verificar la configuración.'};
  }
}

export async function savePlayDraftAction(input: SavePlayDraftInput): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(input.playId, 0));
    const name = cleanText(input.name, 120);
    const description = cleanText(input.description, 1000) || null;
    const advisorGuidance = cleanText(input.advisorGuidance, 4000) || null;
    const messageTemplate = cleanText(input.messageTemplate, 6000) || null;
    const startsOn = dateKey(input.startsOn, 'La fecha inicial', true);
    const endsOn = dateKey(input.endsOn, 'La fecha final', true);
    const plannedBudgetUsd = input.plannedBudgetUsd == null
      ? null
      : finiteNumber(input.plannedBudgetUsd, Number.NaN);
    const coupon = input.coupon;
    const couponFamilies = coupon?.families ?? COUPON_FAMILIES;
    if (coupon && (!Array.isArray(couponFamilies) || !couponFamilies.length || couponFamilies.some(f => !COUPON_FAMILIES.includes(f)))) throw new Error('Selecciona las familias permitidas para el cupón.');
    if (coupon && (!Number.isFinite(coupon.capUsd) || coupon.capUsd <= 0 || coupon.capUsd > 1000
      || (coupon.advisorContributionUsd != null && (!Number.isFinite(coupon.advisorContributionUsd) || coupon.advisorContributionUsd < 0 || coupon.advisorContributionUsd > coupon.capUsd))
      || (coupon.costsReviewed && coupon.advisorContributionUsd == null))) throw new Error('Revisa el límite y el aporte del asesor del cupón.');
    const benefitSelectionMode = coupon ? 'multiple' : normalizeBenefitSelectionMode(input.benefitSelectionMode);
    const purchaseRequirementMode = normalizePurchaseRequirementMode(input.purchaseRequirementMode);
    const minimumOrderAmountUsd = purchaseRequirementMode === 'minimum_order'
      ? finiteNumber(input.minimumOrderAmountUsd, Number.NaN)
      : null;
    const overlapPolicy = normalizeOverlapPolicy(input.overlapPolicy);
    const compatiblePlayIds = normalizeCompatiblePlayIds(input.compatiblePlayIds, playId);
    const benefitStackPolicy = normalizeBenefitStackPolicy(input.benefitStackPolicy);
    const evaluationWindowDays = Math.trunc(finiteNumber(input.evaluationWindowDays, 90));
    const metricWindow = Math.max(2, Math.min(50, Math.trunc(finiteNumber(input.metricWindow, 6))));
    let benefitOptions = Array.isArray(input.benefits)
      ? input.benefits.slice(0, 8).map((option) => ({
          productId: Math.trunc(finiteNumber(option.productId, 0)),
          quantity: finiteNumber(option.quantity, 0),
          unitBenefitValueUsd: finiteNumber(option.unitBenefitValueUsd, Number.NaN),
          unitAdvisorCostUsd: finiteNumber(option.unitAdvisorCostUsd, Number.NaN),
          unitCompanyCostUsd: finiteNumber(option.unitCompanyCostUsd, Number.NaN),
          upgradeProductIds: Array.from(new Set(
            (Array.isArray(option.upgradeProductIds) ? option.upgradeProductIds : [])
              .slice(0, 8)
              .map((value) => Math.trunc(finiteNumber(value, 0)))
              .filter((value) => value > 0),
          )),
        }))
      : [];

    if (coupon) {
      const { data: catalog, error } = await ctx.supabase.from('products')
        .select('id,name,sku,type,inventory_group,is_active,extra_fields').eq('is_active',true).eq('type','product');
      if (error) throw new Error(error.message);
      benefitOptions = (catalog ?? []).filter(p => isCouponCatalogProduct(p, couponFamilies) && allowsCrmCatalogProduct(p)).map(p => ({
        productId:Number(p.id),quantity:1,unitBenefitValueUsd:Number(coupon.capUsd.toFixed(2)),
        unitAdvisorCostUsd:coupon.advisorContributionUsd ?? 0,
        unitCompanyCostUsd:Number((coupon.capUsd-(coupon.advisorContributionUsd ?? 0)).toFixed(2)),upgradeProductIds:[],
      }));
    }

    if (!name) throw new Error('Escribe un nombre para la jugada.');
    if (Date.parse(startBoundary(startsOn)) >= Date.parse(endBoundary(endsOn))) {
      throw new Error('La fecha final debe ser posterior a la fecha inicial.');
    }
    if (benefitOptions.length === 0) {
      throw new Error('Selecciona al menos un beneficio.');
    }
    if (benefitOptions.some((option) => option.productId <= 0 || option.quantity <= 0)) {
      throw new Error('Cada beneficio debe tener un producto y una cantidad válida.');
    }
    if (benefitOptions.some((option) =>
      !Number.isFinite(option.unitBenefitValueUsd) || option.unitBenefitValueUsd < 0
      || !Number.isFinite(option.unitAdvisorCostUsd) || option.unitAdvisorCostUsd < 0
      || !Number.isFinite(option.unitCompanyCostUsd) || option.unitCompanyCostUsd < 0
    )) {
      throw new Error('Cada beneficio debe tener valores válidos para el asesor y la empresa.');
    }
    if (benefitOptions.some((option) =>
      Math.abs(option.unitBenefitValueUsd - option.unitAdvisorCostUsd - option.unitCompanyCostUsd) > 0.011
    )) {
      throw new Error('En cada beneficio, el aporte del asesor más el de la empresa debe ser igual al valor total.');
    }
    if (plannedBudgetUsd != null && (!Number.isFinite(plannedBudgetUsd) || plannedBudgetUsd < 0)) {
      throw new Error('El presupuesto de la jugada no es válido.');
    }
    if (purchaseRequirementMode === 'minimum_order'
      && (!Number.isFinite(minimumOrderAmountUsd) || Number(minimumOrderAmountUsd) <= 0)) {
      throw new Error('Indica una compra mínima mayor que cero o marca la jugada sin condición de compra.');
    }
    if (evaluationWindowDays < 7 || evaluationWindowDays > 365) {
      throw new Error('La ventana de evaluación debe estar entre 7 y 365 días.');
    }
    if (overlapPolicy === 'exclusive' && compatiblePlayIds.length > 0) {
      throw new Error('Una jugada exclusiva no puede seleccionar convivencias.');
    }
    const benefitProductIds = benefitOptions.map((option) => option.productId);
    if (new Set(benefitProductIds).size !== benefitProductIds.length) {
      throw new Error('Un mismo beneficio no puede aparecer dos veces.');
    }

    if (benefitOptions.some((option) => option.upgradeProductIds.includes(option.productId))) {
      throw new Error('El producto base no puede repetirse como ampliación del mismo beneficio.');
    }

    const allProductIds = Array.from(new Set(benefitOptions.flatMap((option) => [
      option.productId,
      ...option.upgradeProductIds,
    ])));
    const { data: products, error: productError } = await ctx.supabase
      .from('products')
      .select('id, is_active, type, extra_fields')
      .in('id', allProductIds)
      .eq('is_active', true)
      .in('type', [...BENEFIT_PRODUCT_TYPES]);
    if (productError) throw new Error(productError.message);
    if ((products ?? []).length !== allProductIds.length || (products ?? []).some((product) => !allowsCrmCatalogProduct(product))) {
      throw new Error('Uno de los beneficios o ampliaciones no está disponible para una jugada.');
    }

    const primaryBenefit = benefitOptions[0];

    let excludedClientIds: number[] = [];
    if (playId > 0) {
      const { data: currentPlay, error: currentPlayError } = await ctx.supabase
        .from('crm_plays')
        .select('id, status, rules_snapshot')
        .eq('id', playId)
        .maybeSingle();
      if (currentPlayError) throw new Error(currentPlayError.message);
      if (!currentPlay) throw new Error('La jugada ya no existe.');
      if (currentPlay.status !== 'draft') throw new Error('La definición ya fue confirmada y no se puede editar.');
      if (readCrmCoupon(currentPlay.rules_snapshot) && !coupon) throw new Error('Actualiza la página para conservar el cupón y su límite compartido.');
      excludedClientIds = readExcludedClientIds(currentPlay.rules_snapshot);
    }

    const recurrenceMode = input.recurrenceMode === 'daily' ? 'daily' : 'once';
    const benefitFulfillment = ['pickup', 'delivery_zone_1'].includes(input.benefitFulfillment ?? '') ? input.benefitFulfillment : 'any';
    if (recurrenceMode === 'daily' && benefitSelectionMode !== 'single') throw new Error('Una jugada diaria permite un beneficio por cliente y por día.');
    const rulesSnapshot = rulesFromInput(input, excludedClientIds);
    if (coupon) Object.assign(rulesSnapshot, { coupon_draft: {
      schema_version:1,label:`Cupón VIVO de hasta $${coupon.capUsd}`,maximum_discount_usd:Number(coupon.capUsd.toFixed(2)),
      eligibility_mode:'families',eligible_categories:couponFamilies,auto_include_new_products:coupon.autoIncludeNewProducts === true,
      allow_combination:true,shared_cap_per_order:true,uses_per_client:1,
      single_order:true,carry_forward_balance:false,cash_redemption:false,pay_excess:true,
      execution_support:'shared_cap_v1',expires_on:endsOn,
      economics:{review_status:coupon.costsReviewed?'approved':'pending',advisor_contribution_usd:coupon.advisorContributionUsd,
        company_contribution_usd:coupon.advisorContributionUsd == null ? null : Number((coupon.capUsd-coupon.advisorContributionUsd).toFixed(2))},
    }});
    const payload = {
      name,
      description,
      advisor_guidance: advisorGuidance,
      greeting_template: cleanText(input.greetingTemplate, 500) || null,
      message_template: messageTemplate,
      rules_snapshot: rulesSnapshot,
      selection_summary: {},
      metric_window: metricWindow,
      gift_product_id: primaryBenefit.productId,
      gift_quantity: Number(primaryBenefit.quantity.toFixed(3)),
      planned_budget_usd: plannedBudgetUsd == null ? null : Number(plannedBudgetUsd.toFixed(2)),
      benefit_selection_mode: benefitSelectionMode,
      benefit_recurrence_mode: recurrenceMode,
      benefit_fulfillment: benefitFulfillment,
      purchase_requirement_mode: purchaseRequirementMode,
      minimum_order_amount_usd: minimumOrderAmountUsd == null
        ? null
        : Number(Number(minimumOrderAmountUsd).toFixed(2)),
      overlap_policy: overlapPolicy,
      benefit_stack_policy: benefitStackPolicy,
      evaluation_window_days: evaluationWindowDays,
      starts_at: startBoundary(startsOn),
      ends_at: endBoundary(endsOn),
    };

    if (playId > 0) {
      // Clear the old cut first so a partial request can never leave stale
      // members attached to a newly edited definition.
      const { error: clearError } = await ctx.supabase
        .from('crm_play_members')
        .delete()
        .eq('play_id', playId);
      if (clearError) throw new Error(clearError.message);

      const { error: clearBenefitsError } = await ctx.supabase
        .from('crm_play_benefits')
        .delete()
        .eq('play_id', playId);
      if (clearBenefitsError) throw new Error(clearBenefitsError.message);

      const { error: updateError } = await ctx.supabase
        .from('crm_plays')
        .update(payload)
        .eq('id', playId)
        .eq('status', 'draft');
      if (updateError) throw new Error(updateError.message);

      const { data: insertedBenefits, error: benefitsError } = coupon
        ? { data: [], error: (await ctx.supabase.rpc('crm_sync_coupon_options_v1', { p_play_id: playId })).error }
        : await ctx.supabase
        .from('crm_play_benefits')
        .insert(benefitOptions.map((option, index) => ({
          play_id: playId,
          product_id: option.productId,
          quantity: Number(option.quantity.toFixed(3)),
          unit_benefit_value_usd: Number(option.unitBenefitValueUsd.toFixed(2)),
          unit_advisor_cost_usd: Number(option.unitAdvisorCostUsd.toFixed(2)),
          unit_company_cost_usd: Number(option.unitCompanyCostUsd.toFixed(2)),
          unit_budget_cost_usd: Number(option.unitCompanyCostUsd.toFixed(2)),
          sort_order: index + 1,
        })))
        .select('id, product_id');
      if (benefitsError) throw new Error(benefitsError.message);
      await insertPlayBenefitUpgrades(ctx.supabase, playId, benefitOptions, insertedBenefits ?? []);

      await syncPlayCompatibilities(ctx.supabase, playId, overlapPolicy, compatiblePlayIds, ctx.user.id);

      revalidatePath('/app/master/plays');
      return { ok: true, playId, message: 'Definición actualizada. Genera nuevamente la lista.' };
    }

    const seriesKey = normalizeKind(input.kind);
    const { data: latestVersion, error: versionError } = await ctx.supabase
      .from('crm_plays')
      .select('version')
      .eq('series_key', seriesKey)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (versionError) throw new Error(versionError.message);

    const { data: created, error: createError } = await ctx.supabase
      .from('crm_plays')
      .insert({
        ...payload,
        series_key: seriesKey,
        version: Math.max(1, Math.trunc(finiteNumber(latestVersion?.version, 0)) + 1),
        status: 'draft',
        created_by_user_id: ctx.user.id,
      })
      .select('id')
      .single();
    if (createError) throw new Error(createError.message);

    const createdId = Number(created.id);
    const { data: insertedBenefits, error: benefitsError } = coupon
      ? { data: [], error: (await ctx.supabase.rpc('crm_sync_coupon_options_v1', { p_play_id: createdId })).error }
      : await ctx.supabase
      .from('crm_play_benefits')
      .insert(benefitOptions.map((option, index) => ({
        play_id: createdId,
        product_id: option.productId,
        quantity: Number(option.quantity.toFixed(3)),
        unit_benefit_value_usd: Number(option.unitBenefitValueUsd.toFixed(2)),
        unit_advisor_cost_usd: Number(option.unitAdvisorCostUsd.toFixed(2)),
        unit_company_cost_usd: Number(option.unitCompanyCostUsd.toFixed(2)),
        unit_budget_cost_usd: Number(option.unitCompanyCostUsd.toFixed(2)),
        sort_order: index + 1,
      })))
      .select('id, product_id');
    if (benefitsError) throw new Error(benefitsError.message);
    await insertPlayBenefitUpgrades(ctx.supabase, createdId, benefitOptions, insertedBenefits ?? []);

    await syncPlayCompatibilities(ctx.supabase, createdId, overlapPolicy, compatiblePlayIds, ctx.user.id);

    revalidatePath('/app/master/plays');
    return { ok: true, playId: createdId, message: 'Jugada guardada en diseño. Todavía no es visible para los asesores.' };
  } catch (error) {
    return actionError(error);
  }
}

async function refreshPlayPreviewSummary(
  supabase: Awaited<ReturnType<typeof requireMasterOrAdminContext>>['supabase'],
  playId: number,
) {
  const { data, error } = await supabase.rpc('crm_refresh_play_preview_summary_v1', {
    p_play_id: playId,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function generatePlayListAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const { error } = await ctx.supabase.rpc('crm_prepare_play_preview_v2', {
      p_play_id: playId,
    });
    if (error) throw new Error(error.message);

    const { data: playSummary, error: summaryError } = await ctx.supabase
      .from('crm_plays')
      .select('selection_summary')
      .eq('id', playId)
      .single();
    if (summaryError) throw new Error(summaryError.message);
    const data = playSummary.selection_summary;

    const total = data && typeof data === 'object' && !Array.isArray(data)
      ? Math.max(0, Math.trunc(finiteNumber((data as Record<string, unknown>).total, 0)))
      : 0;
    revalidatePath('/app/master/plays');
    return { ok: true, playId, message: `Prueba generada con ${total.toLocaleString('es-VE')} candidatos.` };
  } catch (error) {
    return actionError(error);
  }
}

export async function testPlayDefinitionAction(input: SavePlayDraftInput): Promise<PlayActionResult> {
  const saved = await savePlayDraftAction(input);
  if (!saved.ok || !saved.playId) return saved;

  const generated = await generatePlayListAction(saved.playId);
  if (!generated.ok) return generated;
  return {
    ...generated,
    message: generated.message || 'La definición fue probada. Revisa los candidatos antes de confirmar.',
  };
}

export async function excludePlayClientAction(playIdInput: number, clientIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    const clientId = Math.trunc(finiteNumber(clientIdInput, 0));
    if (playId <= 0 || clientId <= 0) throw new Error('La jugada o el cliente no son válidos.');

    const { error } = await ctx.supabase.rpc('crm_exclude_play_client_v1', {
      p_play_id: playId,
      p_client_id: clientId,
    });
    if (error) throw new Error(error.message);

    await refreshPlayPreviewSummary(ctx.supabase, playId);

    revalidatePath('/app/master/plays');
    return { ok: true, playId, message: 'Cliente retirado. No volverá al regenerar esta lista.' };
  } catch (error) {
    return actionError(error);
  }
}

export async function amendPublishedPlayMessageAction(
  input: AmendPublishedPlayMessageInput,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(input.playId, 0));
    const reason = cleanText(input.reason, 500);
    if (playId <= 0) throw new Error('La jugada no es válida.');
    if (reason.length < 3) throw new Error('Explica brevemente el motivo del cambio.');

    const { error } = await ctx.supabase.rpc('crm_amend_play_message_v2', {
      p_greeting_template: cleanText(input.greetingTemplate, 500) || null,
      p_play_id: playId,
      p_message_template: cleanText(input.messageTemplate, 6000) || null,
      p_advisor_guidance: cleanText(input.advisorGuidance, 4000) || null,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return { ok: true, playId, message: 'Mensaje actualizado. La versión anterior quedó registrada.' };
  } catch (error) {
    return actionError(error);
  }
}

export async function addManualPlayMemberAction(
  input: AddManualPlayMemberInput,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(input.playId, 0));
    const clientId = Math.trunc(finiteNumber(input.clientId, 0));
    const advisorId = cleanText(input.advisorId, 80);
    const reason = cleanText(input.reason, 500);
    if (playId <= 0 || clientId <= 0) throw new Error('La jugada o el cliente no son válidos.');
    if (!advisorId) throw new Error('Selecciona el asesor que recibirá al cliente.');
    if (reason.length < 3) throw new Error('Explica brevemente por qué deseas incluirlo.');

    const { data, error } = await ctx.supabase.rpc('crm_add_manual_play_member_v1', {
      p_play_id: playId,
      p_client_id: clientId,
      p_advisor_id: advisorId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    const result = data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return {
      ok: true,
      playId,
      message: result.restored
        ? 'Cliente reincorporado y asignado. El cambio quedó registrado.'
        : 'Cliente incluido manualmente. Ya forma parte de la lista y quedó registrado.',
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function removePublishedPlayClientAction(
  playIdInput: number,
  clientIdInput: number,
  reasonInput: string,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    const clientId = Math.trunc(finiteNumber(clientIdInput, 0));
    const reason = cleanText(reasonInput, 500);
    if (playId <= 0 || clientId <= 0) throw new Error('La jugada o el cliente no son válidos.');
    if (reason.length < 3) throw new Error('Explica brevemente por qué deseas retirarlo.');

    const { error } = await ctx.supabase.rpc('crm_remove_published_play_member_v1', {
      p_play_id: playId,
      p_client_id: clientId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return { ok: true, playId, message: 'Cliente retirado. Conservamos sus contactos previos y la razón del cambio.' };
  } catch (error) {
    return actionError(error);
  }
}

export async function excludePublishedPlayAdvisorAction(
  playIdInput: number,
  advisorIdInput: string,
  reasonInput: string,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    const advisorId = cleanText(advisorIdInput, 80);
    const reason = cleanText(reasonInput, 500);
    if (playId <= 0 || !advisorId) throw new Error('La jugada o el asesor no son válidos.');
    if (reason.length < 3) throw new Error('Explica brevemente por qué deseas retirar al asesor.');

    const { data, error } = await ctx.supabase.rpc('crm_exclude_play_advisor_v1', {
      p_play_id: playId,
      p_advisor_id: advisorId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    const result = data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};
    const removedCount = Math.max(0, Math.trunc(finiteNumber(result.removed_client_count, 0)));
    const preservedCount = Math.max(0, Math.trunc(finiteNumber(result.preserved_redeemed_client_count, 0)));

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return {
      ok: true,
      playId,
      message: `${removedCount.toLocaleString('es-VE')} clientes retirados del asesor.${preservedCount > 0 ? ` ${preservedCount.toLocaleString('es-VE')} se conservaron porque ya usaron el beneficio.` : ''}`,
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function confirmPlayListAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const { data, error } = await ctx.supabase.rpc('crm_confirm_play_v1', {
      p_play_id: playId,
    });
    if (error) throw new Error(error.message);
    if (!data) throw new Error('La jugada ya no está disponible para confirmar.');

    revalidatePath('/app/master/plays');
    return { ok: true, playId, message: 'Lista confirmada. Aún no ha sido compartida con los asesores.' };
  } catch (error) {
    return actionError(error);
  }
}

export async function clonePlayAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const { data, error } = await ctx.supabase.rpc('crm_clone_play_v2', {
      p_source_play_id: playId,
      p_name: null,
    });
    if (error) throw new Error(error.message);

    const result = data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};
    const clonedPlayId = Math.trunc(finiteNumber(result.play_id, 0));
    if (clonedPlayId <= 0) throw new Error('No se pudo identificar la copia creada.');

    revalidatePath('/app/master/plays');
    return {
      ok: true,
      playId: clonedPlayId,
      message: 'Copia creada en diseño. Ajusta fechas, reglas y mensaje antes de probarla.',
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function clonePlayForNextPeriodAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const { data, error } = await ctx.supabase.rpc('crm_clone_play_v3', {
      p_source_play_id: playId,
      p_name: null,
      p_shift_months: 1,
    });
    if (error) throw new Error(error.message);

    const result = data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};
    const clonedPlayId = Math.trunc(finiteNumber(result.play_id, 0));
    if (clonedPlayId <= 0) throw new Error('No se pudo identificar el siguiente período creado.');

    revalidatePath('/app/master/plays');
    return {
      ok: true,
      playId: clonedPlayId,
      message: 'Siguiente período preparado en diseño. Conserva la definición, pero generará una lista nueva.',
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function activatePlayAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const activatedAt = new Date().toISOString();
    const { data, error } = await ctx.supabase
      .from('crm_plays')
      .update({
        status: 'active',
        activated_at: activatedAt,
        activated_by_user_id: ctx.user.id,
      })
      .eq('id', playId)
      .eq('status', 'frozen')
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('Primero confirma la lista que deseas compartir.');

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return { ok: true, playId, message: 'Jugada compartida. Cada asesor ya puede ver únicamente sus clientes.' };
  } catch (error) {
    return actionError(error);
  }
}

export async function changePlayLifecycleAction(
  playIdInput: number,
  command: PlayLifecycleCommand,
): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const transitions: Record<PlayLifecycleCommand, { message: string }> = {
      pause: {
        message: 'Jugada pausada. Los asesores conservan la lista, pero no pueden aplicar beneficios.',
      },
      resume: {
        message: 'Jugada reactivada para los asesores.',
      },
      close: {
        message: 'Jugada cerrada. El snapshot queda disponible para evaluación histórica.',
      },
    };
    const transition = transitions[command];
    if (!transition) throw new Error('La acción solicitada no es válida.');

    const { data, error } = await ctx.supabase.rpc('crm_change_play_lifecycle_v1', {
      p_play_id: playId,
      p_command: command,
    });
    if (error) throw new Error(error.message);
    if (!data) throw new Error('La jugada cambió de estado. Actualiza la pantalla e inténtalo nuevamente.');

    revalidatePath('/app/master/plays');
    revalidatePath('/app/advisor/plays');
    return { ok: true, playId, message: transition.message };
  } catch (error) {
    return actionError(error);
  }
}

export async function deleteDraftPlayAction(playIdInput: number): Promise<PlayActionResult> {
  try {
    const ctx = await requireMasterOrAdminContext();
    const playId = Math.trunc(finiteNumber(playIdInput, 0));
    if (playId <= 0) throw new Error('La jugada no es válida.');

    const { error } = await ctx.supabase.rpc('crm_delete_draft_play_v1', {
      p_play_id: playId,
    });
    if (error) throw new Error(error.message);

    revalidatePath('/app/master/plays');
    return { ok: true, playId, message: 'La prueba fue eliminada por completo.' };
  } catch (error) {
    return actionError(error);
  }
}
