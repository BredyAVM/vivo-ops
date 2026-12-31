import type { B6Decision, B6Input, B6Preview } from './b6-order-contract';
import { readMenuOrderQuote } from '../brands/order-menu';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const bad = () => new Error('Revisa el beneficio y su importe antes de guardar el pedido.');
export function orderPreviewEnabled() {
  return process.env.VIVO_B6_ORDER === '1' && process.env.NEXT_PUBLIC_VIVO_B6_ORDER === '1';
}

// Only the requested member, selection and expected amounts cross this boundary.
// SQL derives the actual amount under lock. Never trust supplied receipt metadata.
export function withB6Decision(extra: Record<string, unknown>, decision?: B6Decision,
    delegatedAdvisor?: string): Record<string, unknown> {
  if (['b6_request','b6_delegated_advisor','b6_finalize'].some(k => Object.hasOwn(extra,k))) throw bad();
  if (!decision) return extra;
  if (!orderPreviewEnabled() || typeof decision.apply !== 'boolean' || !positive(decision.memberId)
    || !positive(decision.creditCents) || !positive(decision.creditBsCents)) throw bad();
  // A declaration on this order only. Never a preference, a release or a cancellation.
  if (!decision.apply) return {...extra,b6_client_decision:'declined'};
  if (delegatedAdvisor !== undefined && (!uuid.test(delegatedAdvisor) || !uuid.test(decision.requestId || ''))) throw bad();
  const menu = decision.entryId !== undefined || decision.variantKey !== undefined;
  if (menu && (!uuid.test(decision.entryId || '') || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(decision.variantKey || ''))) throw bad();
  return {
    ...extra,
    ...delegatedAdvisor ? { b6_delegated_advisor: delegatedAdvisor } : {},
    b6_request: {
      memberId: decision.memberId,
      ...(menu ? {entryId: decision.entryId, variantKey: decision.variantKey} : {}),
      expected: {usd:decision.creditCents, bs:decision.creditBsCents},
    },
  };
}

export function b6PreviewArgs(input: B6Input, actor: string, canDelegate: boolean) {
  const advisor = input.advisorId || actor;
  if (!positive(input.clientId) || !uuid.test(advisor) || (!canDelegate && actor !== advisor)
    || (input.orderId != null && !positive(input.orderId)) || !Array.isArray(input.items)
    || !input.items.length || input.items.length>200) throw bad();
  const extra=record(input.extraFields), price=record(extra.pricing), schedule=record(extra.schedule);
  const items=input.items.map(raw=>{
    const i=record(raw);
    const quote=readMenuOrderQuote(Array.isArray(i.editableDetailLines) ? i.editableDetailLines : null);
    if(!positive(i.productId) || !Number.isFinite(i.qty) || Number(i.qty)<=0 ||
      !Number.isFinite(i.lineTotalUsd) || Number(i.lineTotalUsd)<0) throw bad();
    return {product:i.productId,qty:i.qty,usd:i.lineTotalUsd,
      other:!!(i.crmPlayMemberId || i.crmPlayBenefitId || i.rewardGrantId || i.adminPriceOverrideUsd != null),
      ...(quote ? {selection:quote.selection,revisions:quote.revisions}: {})};
  });
  return {
    p_client: input.clientId,p_advisor:advisor,p_order:input.orderId??null,
    p_basket:{items,rate:price.fx_rate,pct:price.discount_enabled ? price.discount_pct : 0,
      tax:price.invoice_tax_pct??0,fund:record(extra.payment).client_fund_used_usd??0,
      date:schedule.date,time:schedule.time_24,asap:schedule.asap},
  };
}

export function parseB6Preview(value: unknown): B6Preview|null {
  if (value==null) return null;
  const d=record(value);
  if (!positive(d.memberId) || !['A','B','new_client','reconnect'].includes(String(d.kind))) throw bad();
  const menu=d.kind==='A'||d.kind==='B';
  const reason=typeof d.reason==='string' && d.reason ? d.reason : null;
  if (!reason && (!positive(d.creditCents)||!positive(d.creditBsCents)
      || (menu && (!uuid.test(String(d.entryId))||typeof d.variantKey!=='string')))) throw bad();
  return {
    memberId:d.memberId,brand:menu?'muerdeme':'vivo',existing:d.existing===true,
    title:d.kind==='A'?'Doble al precio de sencilla':d.kind==='B'?'Papas y Coca-Cola bombita de 355 ml':
      d.kind==='new_client'?'USD 4 en la segunda compra':'USD 4 en la compra de recuperación',
    condition:menu?'Primera compra en la semana asignada, de jueves a domingo de 5 a 9 p. m.':
      'Desde USD 15 netos de VIVO, sin envío.'+(d.kind==='new_client'?' Dentro de los 14 días siguientes a la primera compra.':''),
    reason,creditCents:reason?0:Number(d.creditCents),creditBsCents:reason?0:Number(d.creditBsCents),
    ...(menu&&!reason?{entryId:String(d.entryId),variantKey:String(d.variantKey)}:{}),
  };
}
