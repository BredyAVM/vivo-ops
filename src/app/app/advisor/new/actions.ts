'use server';

import { withB6Decision } from '@/lib/crm/b6-order';
import type { B6Decision } from '@/lib/crm/b6-order-contract';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { deliverAdvisorCreatedPush } from '@/lib/orders/advisor-created-push';
import {revalidateRewardWallet} from '@/lib/rewards/revalidate-wallet';
import { rewardFundingChanged } from '@/lib/rewards/order-funding';
import { createClient } from '@supabase/supabase-js';
import { requireAuthContext } from '@/lib/auth';
import { verifyMuerdemeOrderItems } from '@/lib/brands/order-menu-save';
import { hasMenuOrderDetails } from '@/lib/brands/order-menu';
import { canAdvisorModifyOrder } from '@/lib/domain/order-domain';
import { loadAdvisorCrmOrderContext } from '@/lib/crm/advisor-order-context';
import { decideCatalogGift, type CatalogGiftCandidate } from '@/lib/crm/catalog-gift';
import { readEventBudgetPayload } from '@/lib/events/event-budget';
import {
  sanitizeOrderChangeDetails,
  summarizeOrderChangeDetails,
  type OrderChangeDetail,
  type OrderChangeSection,
} from '@/lib/orders/order-change-detail';
import { formatOrderDisplayLabel } from '@/lib/orders/order-labels';
import { normalizeOrderDetailForSave, type DetailComponent } from '@/lib/orders/order-detail-persistence';
import { storedApprovedPriceLine } from '@/lib/orders/approved-price-preservation';
import { advisorApprovedPriceEvidence } from '@/lib/orders/advisor-approved-price';
import { scheduleTime12 } from '@/lib/orders/advisor-logistics';
import { preservedAgreedPriceSnapshot } from '@/lib/orders/operational-edit-pricing';
import { sendPushToRoleDevices } from '@/lib/push';

const STALE_ORDER_EDIT_MESSAGE =
  'No se guardaron los cambios porque otra persona actualizó esta orden después de que la abriste. Para evitar pisar su trabajo, actualiza la orden, revisa lo nuevo y vuelve a guardar si todavía aplica.';

type ReplaceAdvisorOrderItemInput = {
  rewardGrantId?: number | null;
  rewardPurpose?: 'customer_gift' | 'personal_purchase' | null;
  rewardAmountUsd?: number | null;
  orderItemId: number | null;
  draftPriceAgreementKey?: string | null;
  productId: number;
  qty: number;
  sourcePriceCurrency: 'VES' | 'USD';
  sourcePriceAmount: number;
  unitPriceUsdSnapshot: number;
  lineTotalUsd: number;
  unitPriceBsSnapshot: number;
  lineTotalBsSnapshot: number;
  skuSnapshot: string | null;
  productNameSnapshot: string;
  editableDetailLines: string[];
  crmPlayMemberId: number | null;
  crmPlayBenefitId: number | null;
  crmPlayBenefitUpgradeId: number | null;
};

type AdvisorOrderChangeSummaryInput = {
  sections?: string[];
  summary?: string[];
};

type AdvisorOrderHeaderInput = {
  orderId: number;
  expectedLastModifiedAt?: string | null;
  payload: {
    client_id: number;
    attributed_advisor_id: string;
    source: string;
    status: string;
    fulfillment: 'pickup' | 'delivery';
    total_usd: number;
    total_bs_snapshot: number;
    is_price_locked: boolean;
    delivery_address: string | null;
    receiver_name: string | null;
    receiver_phone: string | null;
    notes: string | null;
    extra_fields: Record<string, unknown>;
  };
};

type CreateAdvisorOrderInput = {
  b6Decision?: B6Decision;
  firstContactInitiator?: 'client' | 'advisor';
  firstContactLink?: { reference: string; brand: 'vivo' | 'muerdeme' } | null;
  requestId: string;
  draftId?: number | null;
  payload: AdvisorOrderHeaderInput['payload'];
  items: ReplaceAdvisorOrderItemInput[];
};

type AdvisorOrderDraftStatus = 'draft' | 'quoted';

type SaveAdvisorOrderDraftInput = {
  draftId?: number | null;
  status?: AdvisorOrderDraftStatus;
  title?: string | null;
  clientId?: number | null;
  clientSnapshot?: Record<string, unknown> | null;
  newClientSnapshot?: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  quoteText?: string | null;
  totalUsd?: number | null;
  totalBs?: number | null;
  fxRate?: number | null;
};

function createSupabaseServiceRoleServer() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error('Falta configurar SUPABASE_SERVICE_ROLE_KEY para guardar items de orden.');
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function scheduleAdvisorCreatedPush(orderId: number, advisorId: string) {
  try {
    after(async () => {
      try {
        const supabase = createSupabaseServiceRoleServer();
        const claimId = randomUUID();
        await deliverAdvisorCreatedPush({ orderId, claimId }, {
          claim: async () => {
            const { data, error } = await supabase.rpc('claim_advisor_created_push_v1', {
              p_order_id: orderId, p_advisor_id: advisorId, p_claim_id: claimId,
            });
            if (error) throw new Error(error.message);
            const receipt = sanitizePlainObject(data);
            return { claimed: receipt.claimed === true, eventId: Number(receipt.eventId) };
          },
          send: sendPushToRoleDevices,
          finish: async (receipt) => {
            const { data, error } = await supabase.rpc('finish_advisor_created_push_v1', {
              p_event_id: receipt.eventId, p_claim_id: receipt.claimId, p_status: receipt.status,
              p_delivered: receipt.delivered, p_failures: receipt.failures,
            });
            if (error || data !== true) throw new Error('No se pudo registrar el resultado de la alerta.');
          },
          report: (receipt) => console.info('advisor_created_push', receipt),
        });
      } catch {
        // The order is already committed: a transport error must not invite recreation.
        console.warn('advisor_created_push_incomplete', { orderId });
      }
    });
  } catch {
    console.warn('advisor_created_push_not_scheduled', { orderId });
  }
}

function toFiniteNumber(value: unknown, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function assertAdvisorCanEditOrderStatus(status: unknown) {
  if (!canAdvisorModifyOrder(String(status || ''))) {
    throw new Error('El asesor solo puede modificar una orden antes de entrar a cocina.');
  }
}

function sanitizePlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function nestedRecord(source: Record<string, unknown>, key: string) {
  return sanitizePlainObject(source[key]);
}

function comparableChangeValue(value: unknown) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value).replace(/\s+/g, ' ').trim();
}

function readableText(value: unknown) {
  const normalized = String(value ?? '').replace(/\s+/g, ' ').trim();
  return normalized || 'Sin indicar';
}

function readableBoolean(value: unknown) {
  return Boolean(value) ? 'Si' : 'No';
}

function readableNumber(value: unknown, prefix = '') {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 'Sin indicar';
  const formatted = new Intl.NumberFormat('es-VE', { maximumFractionDigits: 2 }).format(amount);
  return `${prefix}${formatted}`;
}

function readableDate(value: unknown) {
  const normalized = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : readableText(normalized);
}

function readableFulfillment(value: unknown) {
  return String(value || '') === 'delivery' ? 'Delivery' : 'Retiro en local';
}

function readablePaymentMethod(value: unknown) {
  const normalized = String(value || '').trim();
  const labels: Record<string, string> = {
    pending: 'Por definir',
    cash: 'Efectivo',
    cash_usd: 'Efectivo USD',
    cash_ves: 'Efectivo VES',
    payment_mobile: 'Pago movil',
    transfer: 'Transferencia',
    pos: 'Punto de venta',
    zelle: 'Zelle',
    wallet_usd: 'Wallet USD',
    mixed: 'Pago mixto',
  };
  return labels[normalized] ?? readableText(normalized);
}

function appendOrderChangeDetail(
  details: OrderChangeDetail[],
  input: {
    section: OrderChangeSection;
    field: string;
    label: string;
    before: unknown;
    after: unknown;
    format?: (value: unknown) => string;
  }
) {
  if (comparableChangeValue(input.before) === comparableChangeValue(input.after)) return;

  const beforeComparable = comparableChangeValue(input.before);
  const afterComparable = comparableChangeValue(input.after);
  const format = input.format ?? readableText;
  details.push({
    section: input.section,
    field: input.field,
    label: input.label,
    kind: !beforeComparable ? 'added' : !afterComparable ? 'removed' : 'changed',
    before: beforeComparable ? format(input.before) : null,
    after: afterComparable ? format(input.after) : null,
  });
}

function buildAdvisorHeaderChangeDetails(input: {
  order: {
    client_id: number | string | null;
    fulfillment: string | null;
    delivery_address: string | null;
    receiver_name: string | null;
    receiver_phone: string | null;
    notes: string | null;
    total_usd: number | string | null;
    total_bs_snapshot: number | string | null;
    extra_fields: Record<string, unknown> | null;
  };
  payload: AdvisorOrderHeaderInput['payload'];
  clientNameById: Map<number, string>;
}) {
  const { order, payload, clientNameById } = input;
  const details: OrderChangeDetail[] = [];
  const previousExtra = sanitizePlainObject(order.extra_fields);
  const nextExtra = sanitizePlainObject(payload.extra_fields);
  const previousSchedule = nestedRecord(previousExtra, 'schedule');
  const nextSchedule = nestedRecord(nextExtra, 'schedule');
  const previousDelivery = nestedRecord(previousExtra, 'delivery');
  const nextDelivery = nestedRecord(nextExtra, 'delivery');
  const previousPayment = nestedRecord(previousExtra, 'payment');
  const nextPayment = nestedRecord(nextExtra, 'payment');
  const previousPricing = nestedRecord(previousExtra, 'pricing');
  const nextPricing = nestedRecord(nextExtra, 'pricing');
  const previousDocuments = nestedRecord(previousExtra, 'documents');
  const nextDocuments = nestedRecord(nextExtra, 'documents');
  const previousInvoice = nestedRecord(previousDocuments, 'invoice_snapshot');
  const nextInvoice = nestedRecord(nextDocuments, 'invoice_snapshot');
  const previousDeliveryNote = nestedRecord(previousDocuments, 'delivery_note_snapshot');
  const nextDeliveryNote = nestedRecord(nextDocuments, 'delivery_note_snapshot');
  const previousClientId = Number(order.client_id || 0);
  const nextClientId = Number(payload.client_id || 0);
  const clientLabel = (value: unknown) => {
    const id = Number(value || 0);
    return id > 0 ? clientNameById.get(id) ?? `Cliente #${id}` : 'Sin indicar';
  };

  appendOrderChangeDetail(details, { section: 'cliente', field: 'client_id', label: 'Cliente', before: previousClientId, after: nextClientId, format: clientLabel });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'fulfillment', label: 'Tipo de entrega', before: order.fulfillment, after: payload.fulfillment, format: readableFulfillment });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'schedule.date', label: 'Fecha de entrega', before: previousSchedule.date, after: nextSchedule.date, format: readableDate });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'schedule.time_12', label: 'Hora de entrega', before: scheduleTime12(String(previousSchedule.time_24 ?? '')) ?? previousSchedule.time_12, after: nextSchedule.time_12 });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'schedule.asap', label: 'Entrega lo antes posible', before: Boolean(previousSchedule.asap), after: Boolean(nextSchedule.asap), format: readableBoolean });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'receiver_name', label: 'Persona que recibe', before: order.receiver_name, after: payload.receiver_name });
  appendOrderChangeDetail(details, { section: 'entrega', field: 'receiver_phone', label: 'Telefono de quien recibe', before: order.receiver_phone, after: payload.receiver_phone });
  appendOrderChangeDetail(details, { section: 'direccion', field: 'delivery_address', label: 'Direccion de entrega', before: order.delivery_address ?? previousDelivery.address, after: payload.delivery_address ?? nextDelivery.address });
  appendOrderChangeDetail(details, { section: 'direccion', field: 'delivery.gps_url', label: 'Ubicacion GPS', before: previousDelivery.gps_url, after: nextDelivery.gps_url });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.method', label: 'Metodo de pago', before: previousPayment.method, after: nextPayment.method, format: readablePaymentMethod });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.currency', label: 'Moneda de pago', before: previousPayment.currency, after: nextPayment.currency });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.requires_change', label: 'Solicita cambio', before: Boolean(previousPayment.requires_change), after: Boolean(nextPayment.requires_change), format: readableBoolean });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.change_for', label: 'Cambio para', before: previousPayment.change_for, after: nextPayment.change_for, format: readableNumber });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.change_currency', label: 'Moneda del cambio', before: previousPayment.change_currency, after: nextPayment.change_currency });
  appendOrderChangeDetail(details, { section: 'pago', field: 'payment.notes', label: 'Nota de pago', before: previousPayment.notes, after: nextPayment.notes });
  appendOrderChangeDetail(details, { section: 'precio', field: 'pricing.fx_rate', label: 'Tasa de la orden', before: previousPricing.fx_rate, after: nextPricing.fx_rate, format: (value) => readableNumber(value, 'Bs ') });
  appendOrderChangeDetail(details, { section: 'precio', field: 'pricing.discount_pct', label: 'Descuento', before: Number(previousPricing.discount_pct || 0), after: Number(nextPricing.discount_pct || 0), format: (value) => `${readableNumber(value)}%` });
  appendOrderChangeDetail(details, { section: 'precio', field: 'total_usd', label: 'Total USD', before: order.total_usd, after: payload.total_usd, format: (value) => readableNumber(value, '$') });
  appendOrderChangeDetail(details, { section: 'precio', field: 'total_bs_snapshot', label: 'Total VES', before: order.total_bs_snapshot, after: payload.total_bs_snapshot, format: (value) => readableNumber(value, 'Bs ') });
  appendOrderChangeDetail(details, { section: 'factura', field: 'documents.has_invoice', label: 'Factura', before: Boolean(previousDocuments.has_invoice), after: Boolean(nextDocuments.has_invoice), format: readableBoolean });
  appendOrderChangeDetail(details, { section: 'factura', field: 'invoice.company_name', label: 'Razon social', before: previousInvoice.company_name, after: nextInvoice.company_name });
  appendOrderChangeDetail(details, { section: 'factura', field: 'invoice.tax_id', label: 'RIF', before: previousInvoice.tax_id, after: nextInvoice.tax_id });
  appendOrderChangeDetail(details, { section: 'factura', field: 'invoice.address', label: 'Direccion fiscal', before: previousInvoice.address, after: nextInvoice.address });
  appendOrderChangeDetail(details, { section: 'factura', field: 'invoice.phone', label: 'Telefono fiscal', before: previousInvoice.phone, after: nextInvoice.phone });
  appendOrderChangeDetail(details, { section: 'nota_entrega', field: 'documents.has_delivery_note', label: 'Nota de entrega', before: Boolean(previousDocuments.has_delivery_note), after: Boolean(nextDocuments.has_delivery_note), format: readableBoolean });
  appendOrderChangeDetail(details, { section: 'nota_entrega', field: 'delivery_note.name', label: 'Nombre en nota de entrega', before: previousDeliveryNote.name, after: nextDeliveryNote.name });
  appendOrderChangeDetail(details, { section: 'nota_entrega', field: 'delivery_note.document_id', label: 'Documento en nota de entrega', before: previousDeliveryNote.document_id, after: nextDeliveryNote.document_id });
  appendOrderChangeDetail(details, { section: 'nota_entrega', field: 'delivery_note.address', label: 'Direccion en nota de entrega', before: previousDeliveryNote.address, after: nextDeliveryNote.address });
  appendOrderChangeDetail(details, { section: 'nota_entrega', field: 'delivery_note.phone', label: 'Telefono en nota de entrega', before: previousDeliveryNote.phone, after: nextDeliveryNote.phone });
  appendOrderChangeDetail(details, { section: 'nota', field: 'notes', label: 'Nota del pedido', before: order.notes, after: payload.notes });

  return sanitizeOrderChangeDetails(details);
}

type AdvisorComparableOrderItem = {
  productId: number;
  productName: string;
  qty: number;
  unitPriceUsd: number;
  detailLines: string[];
};

function normalizeItemDetailLines(value: unknown) {
  const lines = Array.isArray(value)
    ? value
    : String(value ?? '').split('\n');
  return lines
    .map((line) => String(line || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 20);
}

function advisorItemSignature(item: AdvisorComparableOrderItem) {
  return `${item.productId}|${item.detailLines.map((line) => line.toLocaleLowerCase('es-VE')).join('|')}`;
}

function itemQuantityText(item: AdvisorComparableOrderItem) {
  const quantity = readableNumber(item.qty);
  return item.detailLines.length > 0
    ? `x${quantity} (${item.detailLines.join('; ')})`
    : `x${quantity}`;
}

function buildAdvisorItemChangeDetails(
  previousItems: AdvisorComparableOrderItem[],
  nextItems: AdvisorComparableOrderItem[]
) {
  const aggregate = (items: AdvisorComparableOrderItem[]) => {
    const result = new Map<string, AdvisorComparableOrderItem>();
    for (const item of items) {
      const key = advisorItemSignature(item);
      const existing = result.get(key);
      if (existing) {
        existing.qty += item.qty;
        continue;
      }
      result.set(key, { ...item, detailLines: [...item.detailLines] });
    }
    return result;
  };
  const previousBySignature = aggregate(previousItems);
  const nextBySignature = aggregate(nextItems);
  const signatures = Array.from(new Set([...previousBySignature.keys(), ...nextBySignature.keys()]));
  const details: OrderChangeDetail[] = [];

  for (const signature of signatures) {
    const previous = previousBySignature.get(signature);
    const next = nextBySignature.get(signature);
    const visible = next ?? previous;
    if (!visible) continue;
    const fieldKey = signature.slice(0, 80);

    if (!previous || !next) {
      appendOrderChangeDetail(details, {
        section: 'pedido',
        field: `item.${fieldKey}`,
        label: visible.productName,
        before: previous ? itemQuantityText(previous) : null,
        after: next ? itemQuantityText(next) : null,
      });
      continue;
    }

    appendOrderChangeDetail(details, {
      section: 'pedido',
      field: `item.${fieldKey}.qty`,
      label: `Cantidad · ${visible.productName}`,
      before: previous.qty,
      after: next.qty,
      format: readableNumber,
    });
    appendOrderChangeDetail(details, {
      section: 'pedido',
      field: `item.${fieldKey}.unit_price_usd`,
      label: `Precio unitario · ${visible.productName}`,
      before: previous.unitPriceUsd,
      after: next.unitPriceUsd,
      format: (value) => readableNumber(value, '$'),
    });
  }

  return sanitizeOrderChangeDetails(details);
}

function mergePendingOrderChangeDetails(existingInput: unknown, incomingInput: unknown) {
  const existing = sanitizeOrderChangeDetails(existingInput);
  const incoming = sanitizeOrderChangeDetails(incomingInput);
  const byField = new Map(existing.map((detail) => [`${detail.section}:${detail.field}`, detail]));

  for (const detail of incoming) {
    const key = `${detail.section}:${detail.field}`;
    const previous = byField.get(key);
    const merged = previous
      ? { ...detail, before: previous.before }
      : detail;
    if (merged.before === merged.after) byField.delete(key);
    else byField.set(key, merged);
  }

  return sanitizeOrderChangeDetails(Array.from(byField.values()));
}

async function clearAdvisorReviewActionRecipients(
  supabase: ReturnType<typeof createSupabaseServiceRoleServer>,
  orderId: number,
  advisorUserId: string,
  nowIso: string
) {
  const { data: actionEvents, error: eventsError } = await supabase
    .from('order_timeline_events')
    .select('id')
    .eq('order_id', orderId)
    .in('event_type', ['order_returned_to_review', 'order_changes_rejected']);

  if (eventsError) throw new Error(eventsError.message);

  const eventIds = (actionEvents ?? [])
    .map((event) => Number(event.id))
    .filter((id) => Number.isFinite(id) && id > 0);

  if (eventIds.length === 0) return;

  const { error: recipientsError } = await supabase
    .from('order_timeline_event_recipients')
    .update({
      requires_action: false,
      read_at: nowIso,
    })
    .in('event_id', eventIds)
    .or(`target_user_id.eq.${advisorUserId},target_role.eq.advisor`);

  if (recipientsError) throw new Error(recipientsError.message);
}

async function appendAdvisorCorrectionSubmittedEvent(params: {
  supabase: ReturnType<typeof createSupabaseServiceRoleServer>;
  orderId: number;
  orderNumber: string | number | null;
  advisorUserId: string;
  changeDetails?: OrderChangeDetail[] | null;
}) {
  const changeDetails = sanitizeOrderChangeDetails(params.changeDetails);
  const sections = Array.from(new Set(changeDetails.map((detail) => detail.section)));
  const summary = changeDetails.length > 0
    ? [summarizeOrderChangeDetails(changeDetails)]
    : [];
  const message = summary.length > 0
    ? summary.join(' ')
    : 'El asesor corrigio la orden y la reenvio para aprobacion.';

  const { data: event, error: eventError } = await params.supabase
    .from('order_timeline_events')
    .insert({
      order_id: params.orderId,
      order_number: params.orderNumber,
      event_type: 'order_modified',
      event_group: 'approval',
      title: 'Correccion reenviada',
      message,
      severity: 'warning',
      actor_user_id: params.advisorUserId,
      payload: {
        change_details: changeDetails,
        changed_sections: sections,
        change_summary: summary,
        source: 'advisor_mobile',
        submitted_for_master_review: true,
      },
    })
    .select('id')
    .single();

  if (eventError || !event) {
    throw new Error(eventError?.message || 'No se pudo registrar el reenvio de la orden.');
  }

  const { error: recipientsError } = await params.supabase
    .from('order_timeline_event_recipients')
    .insert([
      { event_id: event.id, target_role: 'master', target_user_id: null, requires_action: true },
      { event_id: event.id, target_role: 'admin', target_user_id: null, requires_action: true },
      { event_id: event.id, target_role: null, target_user_id: params.advisorUserId, requires_action: false },
    ]);

  if (recipientsError) throw new Error(recipientsError.message);

  try {
    const orderLabel = formatOrderDisplayLabel(params.orderId);
    await sendPushToRoleDevices({
      roles: ['master', 'admin'],
      title: `${orderLabel}: Correccion reenviada`,
      body: message,
      url: `/app/master/ops?openOrder=${params.orderId}&tab=cambios`,
      tag: `master-order-${params.orderId}-advisor-correction`,
      tone: 'critical',
      requireInteraction: true,
    });
  } catch (pushError) {
    console.warn(
      'advisor correction role push skipped',
      pushError instanceof Error ? pushError.message : 'unknown push error',
    );
  }
}

function normalizeDraftStatus(value: unknown): AdvisorOrderDraftStatus {
  return value === 'quoted' ? 'quoted' : 'draft';
}

function normalizeDraftTitle(value: unknown) {
  const title = String(value || '').trim();
  return title ? title.slice(0, 140) : 'Borrador de pedido';
}

export async function saveAdvisorOrderDraftAction(input: SaveAdvisorOrderDraftInput) {
  const ctx = await requireAuthContext();
  const adminSupabase = createSupabaseServiceRoleServer();
  const draftId = Number(input.draftId || 0);
  const status = normalizeDraftStatus(input.status);
  const nowIso = new Date().toISOString();

  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    throw new Error('No se pudo guardar el borrador: faltan los datos del pedido.');
  }
  if (readEventBudgetPayload(input.payload)) {
    throw new Error('Los presupuestos de eventos solo pueden ser modificados por Administración.');
  }

  const draftPayload = {
    advisor_user_id: ctx.user.id,
    status,
    title: normalizeDraftTitle(input.title),
    client_id: Number(input.clientId || 0) > 0 ? Number(input.clientId) : null,
    client_snapshot: sanitizePlainObject(input.clientSnapshot),
    new_client_snapshot: sanitizePlainObject(input.newClientSnapshot),
    payload: sanitizePlainObject(input.payload),
    quote_text: input.quoteText == null ? null : String(input.quoteText),
    total_usd: toFiniteNumber(input.totalUsd),
    total_bs: toFiniteNumber(input.totalBs),
    fx_rate: input.fxRate == null || !Number.isFinite(Number(input.fxRate)) ? null : Number(input.fxRate),
    ...(status === 'quoted' ? { quoted_at: nowIso } : {}),
  };

  if (Number.isFinite(draftId) && draftId > 0) {
    const { data: existing, error: existingError } = await adminSupabase
      .from('advisor_order_drafts')
      .select('id, advisor_user_id, status, payload')
      .eq('id', draftId)
      .maybeSingle();

    if (existingError || !existing) {
      throw new Error(existingError?.message || 'No se pudo cargar el borrador.');
    }

    if (existing.advisor_user_id !== ctx.user.id) {
      throw new Error('No puedes modificar este borrador.');
    }
    if (readEventBudgetPayload(existing.payload)) {
      throw new Error('Los presupuestos de eventos son de solo lectura para el asesor.');
    }

    if (existing.status === 'converted' || existing.status === 'archived') {
      throw new Error('Este borrador ya fue cerrado.');
    }

    const { data, error } = await adminSupabase
      .from('advisor_order_drafts')
      .update(draftPayload)
      .eq('id', draftId)
      .select('id, status')
      .single();

    if (error) throw new Error(error.message);

    revalidatePath('/app/advisor/drafts');
    revalidatePath('/app/advisor/new');
    return { id: Number(data.id), status: String(data.status) as AdvisorOrderDraftStatus };
  }

  const { data, error } = await adminSupabase
    .from('advisor_order_drafts')
    .insert(draftPayload)
    .select('id, status')
    .single();

  if (error) throw new Error(error.message);

  revalidatePath('/app/advisor/drafts');
  revalidatePath('/app/advisor/new');
  return { id: Number(data.id), status: String(data.status) as AdvisorOrderDraftStatus };
}

export async function markAdvisorOrderDraftConvertedAction(input: { draftId: number; orderId: number }) {
  const ctx = await requireAuthContext();
  const draftId = Number(input.draftId);
  const orderId = Number(input.orderId);

  if (!Number.isFinite(draftId) || draftId <= 0 || !Number.isFinite(orderId) || orderId <= 0) {
    throw new Error('No se pudo cerrar el borrador convertido.');
  }

  const adminSupabase = createSupabaseServiceRoleServer();
  const { data: existing, error: existingError } = await adminSupabase
    .from('advisor_order_drafts')
    .select('id, advisor_user_id, status, payload')
    .eq('id', draftId)
    .maybeSingle();

  if (existingError || !existing) {
    throw new Error(existingError?.message || 'No se pudo cargar el borrador.');
  }

  if (existing.advisor_user_id !== ctx.user.id) {
    throw new Error('No puedes cerrar este borrador.');
  }
  if (readEventBudgetPayload(existing.payload)) {
    throw new Error('Solo Administración puede convertir un presupuesto de evento.');
  }

  const { error } = await adminSupabase
    .from('advisor_order_drafts')
    .update({
      status: 'converted',
      converted_order_id: orderId,
      converted_at: new Date().toISOString(),
    })
    .eq('id', draftId);

  if (error) throw new Error(error.message);

  revalidatePath('/app/advisor/drafts');
}

export async function ensureAdvisorOrderCreatedEventAction(input: { orderId: number }) {
  const ctx = await requireAuthContext();
  const orderId = Number(input.orderId);

  if (!Number.isFinite(orderId) || orderId <= 0) {
    throw new Error('Orden invalida.');
  }

  const adminSupabase = createSupabaseServiceRoleServer();
  const { data: order, error: orderError } = await adminSupabase
    .from('orders')
    .select('id, order_number, created_at, created_by_user_id, attributed_advisor_id, source, fulfillment, extra_fields')
    .eq('id', orderId)
    .maybeSingle();

  if (orderError || !order) {
    throw new Error(orderError?.message || 'No se pudo cargar la orden.');
  }

  if (order.attributed_advisor_id !== ctx.user.id || order.source !== 'advisor') {
    throw new Error('No puedes registrar el evento inicial de esta orden.');
  }

  scheduleAdvisorCreatedPush(orderId, ctx.user.id);

  revalidatePath(`/app/advisor/orders/${orderId}`);
  revalidatePath('/app/advisor/orders');
  revalidatePath('/app/advisor/inbox');
  revalidatePath('/app/master/dashboard');
}

export async function updateAdvisorOrderHeaderAction(input: AdvisorOrderHeaderInput) {
  const ctx = await requireAuthContext();
  const orderId = Number(input.orderId);

  if (!Number.isFinite(orderId) || orderId <= 0) {
    throw new Error('Orden invalida.');
  }

  const payload = input.payload;
  if (!payload || Number(payload.client_id) <= 0) {
    throw new Error('Falta el cliente de la orden.');
  }

  if (payload.attributed_advisor_id !== ctx.user.id) {
    throw new Error('No puedes modificar esta orden.');
  }

  const { data: order, error: orderError } = await ctx.supabase
    .from('orders')
    .select('id, client_id, attributed_advisor_id, status, last_modified_at, fulfillment, delivery_address, receiver_name, receiver_phone, notes, total_usd, total_bs_snapshot, extra_fields')
    .eq('id', orderId)
    .maybeSingle();

  if (orderError || !order) {
    throw new Error(orderError?.message || 'No se pudo cargar la orden.');
  }

  if (order.attributed_advisor_id !== ctx.user.id) {
    throw new Error('No puedes modificar esta orden.');
  }

  assertAdvisorCanEditOrderStatus(order.status);

  const expectedLastModifiedAt =
    typeof input.expectedLastModifiedAt === 'string' && input.expectedLastModifiedAt.trim()
      ? input.expectedLastModifiedAt.trim()
      : null;
  const currentLastModifiedAt =
    typeof order.last_modified_at === 'string' && order.last_modified_at.trim()
      ? order.last_modified_at.trim()
      : null;

  if (expectedLastModifiedAt !== currentLastModifiedAt) {
    return { ok: false as const, code: 'stale_order_edit', message: STALE_ORDER_EDIT_MESSAGE };
  }

  const adminSupabase = createSupabaseServiceRoleServer();
  const nowIso = new Date().toISOString();
  const existingExtraFields = sanitizePlainObject(order.extra_fields);
  const existingReview = sanitizePlainObject(existingExtraFields.review);
  const nextExtraFields =
    payload.extra_fields && typeof payload.extra_fields === 'object' && !Array.isArray(payload.extra_fields)
      ? { ...(payload.extra_fields as Record<string, unknown>) }
      : {};
  const incomingReview = sanitizePlainObject(nextExtraFields.review);
  const clientIds = Array.from(
    new Set([Number(order.client_id || 0), Number(payload.client_id || 0)].filter((id) => id > 0))
  );
  const clientNameById = new Map<number, string>();
  if (clientIds.length > 0) {
    const { data: clients, error: clientsError } = await adminSupabase
      .from('clients')
      .select('id, full_name')
      .in('id', clientIds);
    if (clientsError) throw new Error(clientsError.message);
    for (const client of clients ?? []) {
      clientNameById.set(Number(client.id), String(client.full_name || '').trim() || `Cliente #${client.id}`);
    }
  }
  const headerChangeDetails = buildAdvisorHeaderChangeDetails({
    order,
    payload,
    clientNameById,
  });
  const pendingChangeDetails = mergePendingOrderChangeDetails(
    existingReview.advisor_pending_change_details,
    headerChangeDetails
  );
  if (Object.keys(existingReview).length > 0 || Object.keys(incomingReview).length > 0) {
    nextExtraFields.review = {
      ...existingReview,
      ...incomingReview,
      advisor_pending_change_details: pendingChangeDetails,
      advisor_pending_change_started_at: nowIso,
      advisor_pending_change_started_by: ctx.user.id,
    };
  } else {
    nextExtraFields.review = {
      advisor_pending_change_details: pendingChangeDetails,
      advisor_pending_change_started_at: nowIso,
      advisor_pending_change_started_by: ctx.user.id,
    };
  }
  let updateOrderQuery = adminSupabase
    .from('orders')
    .update({
      ...payload,
      status: 'created',
      queued_needs_reapproval: false,
      queued_last_modified_at: null,
      queued_last_modified_by: null,
      delivery_address: payload.fulfillment === 'delivery' ? payload.delivery_address : null,
      extra_fields: nextExtraFields,
      last_modified_at: nowIso,
      last_modified_by: ctx.user.id,
    })
    .eq('id', orderId)
    .eq('attributed_advisor_id', ctx.user.id);
  updateOrderQuery =
    expectedLastModifiedAt === null
      ? updateOrderQuery.is('last_modified_at', null)
      : updateOrderQuery.eq('last_modified_at', expectedLastModifiedAt);

  const { data: updatedOrderRows, error: updateError } = await updateOrderQuery.select('id');

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (!updatedOrderRows || updatedOrderRows.length === 0) {
    return { ok: false as const, code: 'stale_order_edit', message: STALE_ORDER_EDIT_MESSAGE };
  }

  revalidatePath(`/app/advisor/orders/${orderId}`);
  revalidatePath('/app/advisor/orders');
  revalidatePath('/app/advisor/inbox');
  revalidatePath('/app/master/ops');
  revalidatePath('/app/master/dashboard');

  return { ok: true as const, lastModifiedAt: nowIso };
}

export async function resolveAdvisorCatalogGiftAction(input: { clientId: number; productId: number; quantity: number }) {
  const ctx = await requireAuthContext();
  if (!Number.isSafeInteger(input.clientId) || input.clientId <= 0
    || !Number.isSafeInteger(input.productId) || input.productId <= 0
    || !Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error('Selección inválida.');
  const { data, error } = await ctx.supabase.rpc('crm_resolve_catalog_gift_v1', {
    p_client_id: input.clientId, p_product_id: input.productId,
  });
  if (error || !Array.isArray(data)) throw new Error('No se pudo comprobar la jugada. Intenta nuevamente antes de agregar este obsequio.');
  const candidates: CatalogGiftCandidate[] = data.map((row) => ({
    play_member_id: Number(row.play_member_id), play_benefit_id: Number(row.play_benefit_id),
    play_benefit_upgrade_id: row.play_benefit_upgrade_id == null ? null : Number(row.play_benefit_upgrade_id),
    benefit_status: String(row.benefit_status), quantity: Number(row.quantity),
  }));
  const decision = decideCatalogGift(candidates, input.quantity);
  if (decision.kind === 'unavailable') throw new Error('Este beneficio ya está reservado o aplicado. Revisa el pedido existente para no duplicarlo.');
  if (decision.kind === 'invalid_quantity') throw new Error('Agrega el beneficio con la cantidad indicada por la jugada, una sola vez.');
  if (decision.kind === 'discretionary') return [];
  const matches = decision.kind === 'match' ? [decision.candidate] : decision.candidates;
  return Promise.all(matches.map(async (candidate) => {
    const context = await loadAdvisorCrmOrderContext({
      supabase: ctx.supabase, advisorUserId: ctx.user.id, clientId: input.clientId,
      playMemberId: candidate.play_member_id,
    });
    if (!context || !context.benefits.some((benefit) => benefit.playBenefitId === candidate.play_benefit_id
      && (candidate.play_benefit_upgrade_id == null || benefit.upgrades.some((u) => u.id === candidate.play_benefit_upgrade_id)))) {
      throw new Error('La jugada cambió. Actualiza la pantalla para revisar el beneficio disponible.');
    }
    return { context, benefitId: candidate.play_benefit_id, upgradeId: candidate.play_benefit_upgrade_id, quantity: candidate.quantity };
  }));
}

export async function prepareAdvisorCrmPlayBenefitsAction(input: {
  playMemberId: number;
  playBenefitIds: number[];
  orderId?: number | null;
}) {
  try {
    const ctx = await requireAuthContext();
    const playMemberId = Math.trunc(Number(input.playMemberId));
    const playBenefitIds = Array.from(new Set(
      (Array.isArray(input.playBenefitIds) ? input.playBenefitIds : [])
        .map((value) => Math.trunc(Number(value)))
        .filter((value) => value > 0),
    ));
    if (playMemberId <= 0 || playBenefitIds.length === 0) {
      return { ok: false as const, message: 'La selección del beneficio no es válida.' };
    }

    const { error } = await ctx.supabase.rpc('crm_prepare_coupon_selection_v1', {
      p_member: playMemberId,
      p_benefits: playBenefitIds,
      p_order: input.orderId ?? null,
    });
    if (error) return { ok: false as const, message: error.message };

    return { ok: true as const };
  } catch (error) {
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : 'No se pudo preparar el beneficio de la jugada.',
    };
  }
}

export async function loadAdvisorExistingOrderCrmContextAction(input: { orderId: number }) {
  const ctx = await requireAuthContext();
  const orderId = Math.trunc(Number(input.orderId));
  if (orderId <= 0) throw new Error('Orden inválida.');

  const { data: order, error } = await ctx.supabase
    .from('orders')
    .select('client_id, attributed_advisor_id, status')
    .eq('id', orderId)
    .eq('attributed_advisor_id', ctx.user.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order || order.attributed_advisor_id !== ctx.user.id) return null;
  if (!canAdvisorModifyOrder(String(order.status || ''))) return null;

  const clientId = Number(order.client_id || 0);
  if (clientId <= 0) return null;

  return loadAdvisorCrmOrderContext({
    supabase: ctx.supabase,
    advisorUserId: ctx.user.id,
    clientId,
    orderId,
  });
}

export async function submitAdvisorOrderCorrectionForReviewAction(input: {
  orderId: number;
  changeSummary?: AdvisorOrderChangeSummaryInput | null;
}) {
  const ctx = await requireAuthContext();
  const orderId = Number(input.orderId);

  if (!Number.isFinite(orderId) || orderId <= 0) {
    throw new Error('Orden invalida.');
  }

  const adminSupabase = createSupabaseServiceRoleServer();
  const { data: order, error: orderError } = await adminSupabase
    .from('orders')
    .select('id, order_number, attributed_advisor_id, status, extra_fields')
    .eq('id', orderId)
    .maybeSingle();

  if (orderError || !order) {
    throw new Error(orderError?.message || 'No se pudo cargar la orden.');
  }

  if (order.attributed_advisor_id !== ctx.user.id) {
    throw new Error('No puedes reenviar esta orden.');
  }

  if (String(order.status || '') !== 'created') {
    throw new Error('La orden debe quedar en creado para volver a revision.');
  }

  const nowIso = new Date().toISOString();
  const extraFields = sanitizePlainObject(order.extra_fields);
  const review = sanitizePlainObject(extraFields.review);
  const wasReturnedToAdvisor = Boolean(review.returned_to_advisor);
  const changeDetails = sanitizeOrderChangeDetails(review.advisor_pending_change_details);

  if (wasReturnedToAdvisor) {
    const { error: clearReturnError } = await adminSupabase
      .from('orders')
      .update({
        extra_fields: {
          ...extraFields,
          review: {
            ...review,
            returned_to_advisor: false,
            returned_to_advisor_corrected_at: nowIso,
            returned_to_advisor_corrected_by: ctx.user.id,
          },
        },
        last_modified_at: nowIso,
        last_modified_by: ctx.user.id,
      })
      .eq('id', orderId)
      .eq('attributed_advisor_id', ctx.user.id);

    if (clearReturnError) throw new Error(clearReturnError.message);

    await clearAdvisorReviewActionRecipients(adminSupabase, orderId, ctx.user.id, nowIso);
  }

  await appendAdvisorCorrectionSubmittedEvent({
    supabase: adminSupabase,
    orderId,
    orderNumber: order.order_number ?? null,
    advisorUserId: ctx.user.id,
    changeDetails,
  });

  const clearedReview: Record<string, unknown> = {
    ...review,
    ...(wasReturnedToAdvisor
      ? {
          returned_to_advisor: false,
          returned_to_advisor_corrected_at: nowIso,
          returned_to_advisor_corrected_by: ctx.user.id,
        }
      : {}),
  };
  delete clearedReview.advisor_pending_change_details;
  delete clearedReview.advisor_pending_change_started_at;
  delete clearedReview.advisor_pending_change_started_by;
  const { error: clearPendingDetailsError } = await adminSupabase
    .from('orders')
    .update({
      extra_fields: {
        ...extraFields,
        review: clearedReview,
      },
    })
    .eq('id', orderId)
    .eq('attributed_advisor_id', ctx.user.id);
  if (clearPendingDetailsError) throw new Error(clearPendingDetailsError.message);

  revalidatePath(`/app/advisor/orders/${orderId}`);
  revalidatePath('/app/advisor/orders');
  revalidatePath('/app/advisor/inbox');
  revalidatePath('/app/master/ops');
  revalidatePath('/app/master/dashboard');
}

type AdvisorDetailInput = { productId: number; qty: number; editableDetailLines: string[] };

async function normalizeAdvisorItemDetails(
  supabase: Awaited<ReturnType<typeof requireAuthContext>>['supabase'], items: AdvisorDetailInput[],
) {
  if (!Array.isArray(items) || !items.length || items.length > 200) throw new Error('La orden debe contener entre 1 y 200 ítems.');
  const ids = [...new Set(items.map(item => Number(item.productId)))];
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Producto inválido.');
  const [products, components] = await Promise.all([
    supabase.from('products').select('id,name,inventory_policy,is_detail_editable,detail_units_limit').in('id', ids),
    supabase.from('product_components').select('parent_product_id,component_product_id,component_mode,quantity,is_required,counts_toward_detail_limit,sort_order').in('parent_product_id', ids).order('sort_order'),
  ]);
  if (products.error || components.error) throw new Error('No se pudo verificar la composición. Intenta guardar nuevamente.');
  const childIds = [...new Set((components.data ?? []).map(c => Number(c.component_product_id)))];
  const children = childIds.length ? await supabase.from('products').select('id,name').in('id', childIds) : { data: [], error: null };
  if (children.error) throw new Error('No se pudieron verificar las piezas. Intenta guardar nuevamente.');
  const names = new Map((children.data ?? []).map(p => [Number(p.id), String(p.name)]));
  return items.map((item, index) => {
    const product = products.data?.find(p => Number(p.id) === Number(item.productId));
    if (!product) throw new Error(`Ítem ${index + 1}: no se encontró el producto.`);
    const detailComponents: DetailComponent[] = (components.data ?? []).filter(c => Number(c.parent_product_id) === Number(item.productId)).map(c => ({
      component_product_id: Number(c.component_product_id), component_mode: c.component_mode,
      quantity: Number(c.quantity), is_required: Boolean(c.is_required),
      counts_toward_detail_limit: Boolean(c.counts_toward_detail_limit), name: names.get(Number(c.component_product_id)) ?? '',
    }));
    if (detailComponents.some(c => !c.name)) throw new Error(`Ítem ${index + 1}: falta una pieza en el catálogo.`);
    try { return normalizeOrderDetailForSave(product, Number(item.qty), item.editableDetailLines, detailComponents); }
    catch (error) { throw new Error(`Ítem ${index + 1}: ${error instanceof Error ? error.message : 'Detalle inválido.'}`); }
  });
}

/** Read-only preflight, before the composer writes a client or order header. */
export async function validateAdvisorOrderDetailsAction(items: AdvisorDetailInput[]) {
  const ctx = await requireAuthContext();
  return normalizeAdvisorItemDetails(ctx.supabase, items);
}

export async function validateAdvisorMuerdemeItemsAction(items: Parameters<typeof verifyMuerdemeOrderItems>[1], orderId?:number|null) {
  const ctx = await requireAuthContext();
  await verifyMuerdemeOrderItems(ctx.supabase, items,orderId);
}

export async function createAdvisorOrderAction(input: CreateAdvisorOrderInput) {
  try {
    const ctx = await requireAuthContext();
    const who = input.firstContactInitiator;
    const link = input.firstContactLink;
    // With the new build staged and the database still OFF, keep the old writer.
    // A stale form without a choice can never bypass the database guard.
    const capture = process.env.VIVO_FIRST_CONTACT === '1'
      && (who !== undefined || (await ctx.supabase.rpc('advisor_contact_enabled_v1')).data === true);
    if (capture && who !== 'client' && who !== 'advisor') {
      throw new Error('Selecciona quién inició el contacto para este pedido.');
    }
    if (capture && link != null && (typeof link.reference !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(link.reference)
      || (link.brand !== 'vivo' && link.brand !== 'muerdeme'))) {
      throw new Error('Revisa la conversación seleccionada en la ficha.');
    }
    await verifyMuerdemeOrderItems(ctx.supabase, input.items);
    const requestId = String(input.requestId || '').trim();
    const payload = input.payload;
    const draftId = input.draftId == null ? null : Math.trunc(Number(input.draftId));

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new Error('No se pudo identificar este intento de creación. Actualiza la página e inténtalo nuevamente.');
    }
    if (!payload || Number(payload.client_id) <= 0) {
      throw new Error('Falta seleccionar el cliente de la orden.');
    }
    if (payload.attributed_advisor_id !== ctx.user.id || payload.source !== 'advisor') {
      throw new Error('No puedes crear una orden a nombre de otro asesor.');
    }
    if (payload.status !== 'created') {
      throw new Error('La orden nueva debe iniciar pendiente de aprobación.');
    }
    if (draftId != null && (!Number.isSafeInteger(draftId) || draftId <= 0)) {
      throw new Error('El borrador seleccionado no es válido.');
    }
    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 200) {
      throw new Error('La orden debe contener entre 1 y 200 ítems.');
    }

    const details = await normalizeAdvisorItemDetails(
      ctx.supabase,
      input.items.map((item) => ({
        productId: Number(item.productId),
        qty: Number(item.qty),
        editableDetailLines: item.editableDetailLines,
      })),
    );
    const itemsPayload = input.items.map((item, index) => {
      const productId = Math.trunc(Number(item.productId));
      const qty = toFiniteNumber(item.qty, -1);
      const sourcePriceAmount = toFiniteNumber(item.sourcePriceAmount, -1);
      const unitPriceUsdSnapshot = toFiniteNumber(item.unitPriceUsdSnapshot, -1);
      const lineTotalUsd = toFiniteNumber(item.lineTotalUsd, -1);
      const unitPriceBsSnapshot = toFiniteNumber(item.unitPriceBsSnapshot, -1);
      const lineTotalBsSnapshot = toFiniteNumber(item.lineTotalBsSnapshot, -1);
      const crmPlayMemberId = toFiniteNumber(item.crmPlayMemberId, 0) > 0
        ? Math.trunc(toFiniteNumber(item.crmPlayMemberId))
        : null;
      const crmPlayBenefitId = toFiniteNumber(item.crmPlayBenefitId, 0) > 0
        ? Math.trunc(toFiniteNumber(item.crmPlayBenefitId))
        : null;
      const crmPlayBenefitUpgradeId = toFiniteNumber(item.crmPlayBenefitUpgradeId, 0) > 0
        ? Math.trunc(toFiniteNumber(item.crmPlayBenefitUpgradeId))
        : null;

      if (!Number.isSafeInteger(productId) || productId <= 0 || qty <= 0) {
        throw new Error(`Ítem ${index + 1}: producto o cantidad inválidos.`);
      }
      if ([sourcePriceAmount, unitPriceUsdSnapshot, lineTotalUsd, unitPriceBsSnapshot, lineTotalBsSnapshot]
        .some((value) => value < 0)) {
        throw new Error(`Ítem ${index + 1}: los precios no son válidos.`);
      }
      if ((crmPlayMemberId == null) !== (crmPlayBenefitId == null)) {
        throw new Error(`Ítem ${index + 1}: el beneficio seleccionado está incompleto.`);
      }

      return {
        product_id: productId,
        // Configured menu prices were verified above and are certified again
        // by the database menu guard. They are not native catalog agreements.
        draft_price_agreement_key: draftId == null || hasMenuOrderDetails(details[index])
          ? null : String(item.draftPriceAgreementKey || '').slice(0, 200) || null,
        qty,
        pricing_origin_currency: item.sourcePriceCurrency === 'VES' ? 'VES' : 'USD',
        pricing_origin_amount: sourcePriceAmount,
        unit_price_usd_snapshot: unitPriceUsdSnapshot,
        line_total_usd: lineTotalUsd,
        unit_price_bs_snapshot: unitPriceBsSnapshot,
        line_total_bs_snapshot: lineTotalBsSnapshot,
        sku_snapshot: item.skuSnapshot || null,
        product_name_snapshot: String(item.productNameSnapshot || '').trim() || 'Ítem',
        notes: details[index].join('\n') || null,
        crm_play_member_id: crmPlayMemberId,
        crm_play_benefit_id: crmPlayBenefitId,
        crm_play_benefit_upgrade_id: crmPlayBenefitUpgradeId,
        reward_grant_id: item.rewardGrantId ?? null,
        reward_purpose: item.rewardPurpose ?? null,
        reward_amount_usd: item.rewardAmountUsd ?? null,
      };
    });

    const submittedExtra = sanitizePlainObject(payload.extra_fields);
    if ('b6_request' in submittedExtra || 'b6_delegated_advisor' in submittedExtra || 'b6_finalize' in submittedExtra) {
      throw new Error('Revisa el beneficio antes de guardar el pedido.');
    }
    const orderArgs = {
      p_request_id: requestId,
      p_client_id: Math.trunc(Number(payload.client_id)),
      p_fulfillment: payload.fulfillment,
      p_total_usd: toFiniteNumber(payload.total_usd),
      p_total_bs_snapshot: toFiniteNumber(payload.total_bs_snapshot),
      p_delivery_address: payload.delivery_address,
      p_receiver_name: payload.receiver_name,
      p_receiver_phone: payload.receiver_phone,
      p_notes: payload.notes,
      p_extra_fields: input.b6Decision ? withB6Decision(submittedExtra,input.b6Decision) : submittedExtra,
      p_items: itemsPayload,
      p_draft_id: draftId,
    };
    const { data, error } = capture
      ? await ctx.supabase.rpc('advisor_create_order_contact_v1', {
          ...orderArgs,
          p_initiator: who,
          p_contact_ref: link?.reference ?? null,
          p_contact_brand: link?.brand ?? null,
        })
      : await ctx.supabase.rpc('advisor_create_order_atomic_v1', orderArgs);

    if (error) {
      const message = String(error.message || '').trim();
      if (message.includes('Este beneficio ya está reservado o entregado en otra orden')) {
        throw new Error(
          'No se creó una orden duplicada: este beneficio ya quedó reservado en otra orden. Actualiza la pantalla y abre la orden existente.',
        );
      }
      throw new Error(message || 'No se pudo crear la orden completa. Intenta nuevamente.');
    }

    const result = sanitizePlainObject(data);
    const orderId = Math.trunc(toFiniteNumber(result.orderId));
    if (orderId <= 0) {
      throw new Error('La creación terminó sin identificar la orden. Actualiza la pantalla antes de intentarlo nuevamente.');
    }

    // Replays use the same durable event claim; never infer deduplication locally.
    scheduleAdvisorCreatedPush(orderId, ctx.user.id);

    revalidatePath(`/app/advisor/orders/${orderId}`);
    revalidatePath('/app/advisor/orders');
    revalidatePath('/app/advisor/inbox');
    revalidatePath('/app/advisor/drafts');
    revalidatePath('/app/master/ops');
    revalidatePath('/app/master/dashboard');
    revalidateRewardWallet();

    return {
      ok: true as const,
      orderId,
      orderNumber: String(result.orderNumber || ''),
      replayed: Boolean(result.replayed),
    };
  } catch (error) {
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : 'No se pudo crear la orden completa. Intenta nuevamente.',
    };
  }
}

export async function replaceAdvisorOrderItemsAction(input: {
  b6Decision?: B6Decision;
  orderId: number;
  logisticsOnly?: boolean;
  expectedLastModifiedAt?: string | null;
  payload: AdvisorOrderHeaderInput['payload'];
  items: ReplaceAdvisorOrderItemInput[];
}) {
  try {
  const ctx = await requireAuthContext();
  const orderId = Number(input.orderId);

  if (!Number.isFinite(orderId) || orderId <= 0) {
    throw new Error('Orden invalida.');
  }

  if (!Array.isArray(input.items) || (input.logisticsOnly ? input.items.length !== 0 : input.items.length === 0)) {
    throw new Error('Debes agregar al menos un item.');
  }

  const { data: order, error: orderError } = await ctx.supabase
    .from('orders')
    .select('id, client_id, attributed_advisor_id, status, last_modified_at, fulfillment, delivery_address, receiver_name, receiver_phone, notes, total_usd, total_bs_snapshot, extra_fields')
    .eq('id', orderId)
    .maybeSingle();

  if (orderError || !order) {
    throw new Error(orderError?.message || 'No se pudo cargar la orden.');
  }

  if (order.attributed_advisor_id !== ctx.user.id) {
    throw new Error('No puedes modificar esta orden.');
  }

  assertAdvisorCanEditOrderStatus(order.status);

  const payload = input.payload;
  if (!payload || Number(payload.client_id) <= 0) {
    throw new Error('Falta el cliente de la orden.');
  }
  if (payload.attributed_advisor_id !== ctx.user.id) {
    throw new Error('No puedes modificar esta orden.');
  }

  if (input.logisticsOnly) {
    const current = sanitizePlainObject(order.extra_fields);
    const extra = sanitizePlainObject(payload.extra_fields);
    const review = nestedRecord(current, 'review');
    const changes = buildAdvisorHeaderChangeDetails({ order, payload, clientNameById: new Map() })
      .filter(detail => ['entrega', 'direccion', 'nota'].includes(detail.section));
    const { data, error } = await ctx.supabase.rpc('advisor_edit_logistics_v1', {
      p_order_id: orderId,
      p_expected_last_modified_at: input.expectedLastModifiedAt ?? null,
      p_patch: {
        client_id: payload.client_id, fulfillment: payload.fulfillment,
        schedule: extra.schedule, delivery_address: payload.delivery_address,
        gps_url: nestedRecord(extra, 'delivery').gps_url ?? null,
        receiver_name: payload.receiver_name, receiver_phone: payload.receiver_phone, notes: payload.notes,
        changes: mergePendingOrderChangeDetails(review.advisor_pending_change_details, changes),
      },
    });
    if (error) throw new Error(error.message);
    const saved = sanitizePlainObject(data);
    if (saved.ok !== true || typeof saved.last_modified_at !== 'string') {
      throw new Error('No se pudo verificar el cambio de entrega. Vuelve a abrir la orden.');
    }
    return { ok: true as const, lastModifiedAt: saved.last_modified_at };
  }

  await verifyMuerdemeOrderItems(ctx.supabase, input.items,orderId);
  const details = await normalizeAdvisorItemDetails(ctx.supabase, input.items);
  const itemsPayload = input.items.map((item, index) => ({
    reward_grant_id: item.rewardGrantId ?? null,
    reward_purpose: item.rewardPurpose ?? null,
    reward_amount_usd: item.rewardAmountUsd ?? null,
    order_item_id: toFiniteNumber(item.orderItemId, 0) > 0
      ? Math.trunc(toFiniteNumber(item.orderItemId))
      : null,
    product_id: Number(item.productId),
    qty: toFiniteNumber(item.qty),
    pricing_origin_currency: item.sourcePriceCurrency === 'VES' ? 'VES' : 'USD',
    pricing_origin_amount: toFiniteNumber(item.sourcePriceAmount),
    unit_price_usd_snapshot: toFiniteNumber(item.unitPriceUsdSnapshot),
    line_total_usd: toFiniteNumber(item.lineTotalUsd),
    unit_price_bs_snapshot: toFiniteNumber(item.unitPriceBsSnapshot),
    line_total_bs_snapshot: toFiniteNumber(item.lineTotalBsSnapshot),
    sku_snapshot: item.skuSnapshot || null,
    product_name_snapshot: String(item.productNameSnapshot || '').trim() || 'Item',
    notes: details[index].join('\n') || null,
    crm_play_member_id: toFiniteNumber(item.crmPlayMemberId, 0) > 0
      ? Math.trunc(toFiniteNumber(item.crmPlayMemberId))
      : null,
    crm_play_benefit_id: toFiniteNumber(item.crmPlayBenefitId, 0) > 0
      ? Math.trunc(toFiniteNumber(item.crmPlayBenefitId))
      : null,
    crm_play_benefit_upgrade_id: toFiniteNumber(item.crmPlayBenefitUpgradeId, 0) > 0
      ? Math.trunc(toFiniteNumber(item.crmPlayBenefitUpgradeId))
      : null,
  }));

  const adminSupabase = createSupabaseServiceRoleServer();

  const { data: existingItems, error: existingItemsError } = await adminSupabase
    .from('order_items')
    .select('id, product_id, product_name_snapshot, qty, pricing_origin_currency, pricing_origin_amount, pricing_fx_rate_snapshot, unit_price_usd_snapshot, line_total_usd, unit_price_bs_snapshot, line_total_bs_snapshot, admin_price_override_usd, admin_price_override_reason, notes, crm_play_member_id, crm_play_benefit_id, crm_play_benefit_upgrade_id, reward_grant_id, reward_purpose, reward_amount_usd')
    .eq('order_id', orderId);

  if (existingItemsError) {
    throw new Error(existingItemsError.message);
  }

  // Re-read persisted evidence, never browser totals or a product-name match.
  const originalPrices = new Map((existingItems ?? []).map((item) => [Number(item.id), storedApprovedPriceLine(item)]));
  const originalFunding = new Map((existingItems ?? []).map((item) => [Number(item.id), item]));
  for (const [index, item] of input.items.entries()) {
    if (item.crmPlayMemberId) continue; // CRM validates its price; coupon allocation changes when another line is removed.
    // Never restore the former customer's charge over a newly selected prize
    // (or restore the former discount when the advisor removes/changes it).
    if (rewardFundingChanged(item, originalFunding.get(Number(item.orderItemId)))) continue;
    const approved = advisorApprovedPriceEvidence(
      { ...item, editableDetailLines: details[index] }, originalPrices.get(Number(item.orderItemId)),
    );
    if (approved) {
      Object.assign(itemsPayload[index], approved);
      continue;
    }
    const snapshot = preservedAgreedPriceSnapshot({ ...item, adminPriceOverrideUsd: null, adminPriceOverrideReason: null },
      originalPrices.get(Number(item.orderItemId)), Number((order.extra_fields as { pricing?: { fx_rate?: number | string } } | null)?.pricing?.fx_rate || 0));
    if (!snapshot) continue;
    Object.assign(itemsPayload[index], { unit_price_usd_snapshot: snapshot.unitUsd, line_total_usd: snapshot.lineUsd,
      unit_price_bs_snapshot: snapshot.unitBs, line_total_bs_snapshot: snapshot.lineBs });
  }

  const previousComparableItems: AdvisorComparableOrderItem[] = (existingItems ?? []).map((item) => ({
    productId: Number(item.product_id || 0),
    productName: String(item.product_name_snapshot || '').trim() || 'Item',
    qty: toFiniteNumber(item.qty),
    unitPriceUsd: toFiniteNumber(item.unit_price_usd_snapshot),
    detailLines: normalizeItemDetailLines(item.notes),
  }));
  const nextComparableItems: AdvisorComparableOrderItem[] = itemsPayload.map((item) => ({
    productId: Number(item.product_id || 0),
    productName: String(item.product_name_snapshot || '').trim() || 'Item',
    qty: toFiniteNumber(item.qty),
    unitPriceUsd: toFiniteNumber(item.unit_price_usd_snapshot),
    detailLines: normalizeItemDetailLines(item.notes),
  }));
  const itemChangeDetails = buildAdvisorItemChangeDetails(previousComparableItems, nextComparableItems);
  const extraFields = sanitizePlainObject(order.extra_fields);
  const existingReview = sanitizePlainObject(extraFields.review);
  const submittedExtra = sanitizePlainObject(payload.extra_fields);
  if ('b6_request' in submittedExtra || 'b6_delegated_advisor' in submittedExtra || 'b6_finalize' in submittedExtra) {
    throw new Error('Revisa el beneficio antes de guardar el pedido.');
  }
  const nextExtraFields = input.b6Decision ? withB6Decision(submittedExtra,input.b6Decision) : submittedExtra;
  // An invoice edit cannot remove or replace the event's agreed commission.
  if (extraFields.event_budget) nextExtraFields.event_budget = extraFields.event_budget;
  const incomingReview = sanitizePlainObject(nextExtraFields.review);
  const clientIds = Array.from(
    new Set([Number(order.client_id || 0), Number(payload.client_id || 0)].filter((id) => id > 0))
  );
  const clientNameById = new Map<number, string>();
  if (clientIds.length > 0) {
    const { data: clients, error: clientsError } = await adminSupabase
      .from('clients')
      .select('id, full_name')
      .in('id', clientIds);
    if (clientsError) throw new Error(clientsError.message);
    for (const client of clients ?? []) {
      clientNameById.set(Number(client.id), String(client.full_name || '').trim() || `Cliente #${client.id}`);
    }
  }
  const headerChangeDetails = buildAdvisorHeaderChangeDetails({
    order,
    payload,
    clientNameById,
  });
  const mergedChangeDetails = mergePendingOrderChangeDetails(
    existingReview.advisor_pending_change_details,
    [...headerChangeDetails, ...itemChangeDetails],
  );
  const nowIso = new Date().toISOString();
  nextExtraFields.review = {
    ...existingReview,
    ...incomingReview,
    advisor_pending_change_details: mergedChangeDetails,
    advisor_pending_change_started_at: nowIso,
    advisor_pending_change_started_by: ctx.user.id,
  };

  const { data: atomicResult, error: replaceItemsError } = await ctx.supabase.rpc(
    'update_order_core_atomic_v1',
    {
      p_order_id: orderId,
      p_expected_last_modified_at:
        typeof input.expectedLastModifiedAt === 'string' && input.expectedLastModifiedAt.trim()
          ? input.expectedLastModifiedAt.trim()
          : null,
      p_order_patch: {
        ...payload,
        status: 'created',
        delivery_address: payload.fulfillment === 'delivery' ? payload.delivery_address : null,
        extra_fields: nextExtraFields,
        queued_needs_reapproval: false,
        queued_last_modified_at: null,
        queued_last_modified_by: null,
      },
      p_items: itemsPayload,
    },
  );

  if (replaceItemsError) {
    if (replaceItemsError.message.startsWith('Solo Administración puede cambiar una línea con precio especial')) {
      throw new Error('Esta orden tiene un precio especial. Para cambiar solo la entrega, vuelve a abrirla y conserva los productos y cantidades. Para modificar el precio o la composición, solicita ayuda a Administración.');
    }
    throw new Error(replaceItemsError.message);
  }
  revalidateRewardWallet();

  revalidatePath(`/app/advisor/orders/${orderId}`);
  revalidatePath('/app/advisor/orders');
  revalidatePath('/app/master/ops');
  revalidatePath('/app/master/dashboard');

  const resultRecord = sanitizePlainObject(atomicResult);
  return {
    ok: true as const,
    lastModifiedAt: typeof resultRecord.last_modified_at === 'string'
      ? resultRecord.last_modified_at
      : nowIso,
  };
  } catch (error) {
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : 'No se pudo guardar la modificación de la orden.',
    };
  }
}
