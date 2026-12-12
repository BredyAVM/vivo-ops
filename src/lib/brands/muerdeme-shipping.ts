import { readMenuOrderQuote } from './order-menu.ts';
import { calculateOrderLineSnapshot, type OrderLineSnapshot } from '../pricing/order-snapshots.ts';

// Fixed selection for the two-day campaign. Only the database's kitchen certificate
// can authorize the waiver. Names, free samples and standalone fries never qualify.
const burgerEntries = new Set([
  '6bc68fb5-a240-4d5a-9c06-9ae675a9936f', '07fc113d-0661-4af9-9496-a59e81525e26',
  'dc92f492-8984-43fe-b18a-b50e8919f209', '990df954-fb45-40a5-9968-125173fba91d',
  '0b931710-c94b-4d59-baae-f868b06e577a',
]);
type ShippingLine = {
  productId: number; qty: number; editableDetailLines?: string[] | null;
  skuSnapshot?: string | null; sourcePriceAmount: number; crmPlayMemberId?: number | null;
  rewardGrantId?: number | null; adminPriceOverrideUsd?: number | null;
};
export const shippingConflict = 'VIVO cubre el envío con Muérdeme. Quita el otro beneficio o ajuste del delivery y agrega Delivery 1 o 2 del catálogo. Puedes conservar los demás obsequios.';
export const shippingLabel = 'Delivery gratis con Muérdeme · 100 % a cargo de VIVO';

export function burgerShipping(fulfillment: string, date: string, lines: ShippingLine[]) {
  if (fulfillment !== 'delivery' || (date !== '2026-12-12' && date !== '2026-12-13')) return false;
  return lines.some(line => {
    if (line.qty !== 1 || line.crmPlayMemberId || line.rewardGrantId || line.sourcePriceAmount <= 0) return false;
    try {
      const quote = readMenuOrderQuote(line.editableDetailLines);
      return !!quote && quote.productId === line.productId && quote.unitUsd > 0 && !quote.selection.tastingAdvisorId &&
        (burgerEntries.has(quote.selection.entryId) || quote.selection.slots.some(s => burgerEntries.has(s.entryId)));
    } catch { return false; } // Malformed drafts are rejected by the existing menu validator.
  });
}
export function promoTariff(line: ShippingLine) {
  return line.qty === 1 && ((line.skuSnapshot === 'DEL_V2_1' && line.productId === 217) ||
    (line.skuSnapshot === 'DEL_V2_2' && line.productId === 218));
}
export function shippingFunded(line: ShippingLine) {
  return Boolean(line.crmPlayMemberId || line.rewardGrantId || line.adminPriceOverrideUsd != null);
}
export function shippingPrice(active: boolean, line: ShippingLine, amount: OrderLineSnapshot, fxRate: number): OrderLineSnapshot {
  if (!promoTariff(line) || shippingFunded(line)) return amount;
  if (active) return {unitUsd:0, lineUsd:0, unitBs:0, lineBs:0};
  // Editing an existing waiver can restore the agreed tariff without repricing other products.
  if (amount.lineUsd === 0 && line.sourcePriceAmount > 0) {
    return calculateOrderLineSnapshot({sourceCurrency:'USD',sourceAmount:line.sourcePriceAmount,quantity:1,fxRate});
  }
  return amount;
}
