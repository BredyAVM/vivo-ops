export type OrderMoneySource = {
  total_usd?: number | string | null;
  total_bs_snapshot?: number | string | null;
  extra_fields?: {
    pricing?: {
      [key: string]: unknown;
      fx_rate?: number | string | null;
      subtotal_usd?: number | string | null;
      subtotal_bs?: number | string | null;
      discount_enabled?: boolean | null;
      discount_pct?: number | string | null;
      discount_amount_usd?: number | string | null;
      discount_amount_bs?: number | string | null;
      subtotal_after_discount_usd?: number | string | null;
      subtotal_after_discount_bs?: number | string | null;
      invoice_tax_pct?: number | string | null;
      invoice_tax_amount_usd?: number | string | null;
      invoice_tax_amount_bs?: number | string | null;
      total_usd?: number | string | null;
      total_bs?: number | string | null;
      rounding_closed_usd?: number | string | null;
      rounding_gain_closed_usd?: number | string | null;
    } | null;
    payment?: {
      [key: string]: unknown;
      rounding_close?: {
        [key: string]: unknown;
        closed_balance_usd?: number | string | null;
      } | null;
      rounding_gain_close?: {
        [key: string]: unknown;
        closed_balance_usd?: number | string | null;
      } | null;
    } | null;
  } | null;
};

export type OrderLineMoneySource = {
  qty?: number | string | null;
  unit_price_usd_snapshot?: number | string | null;
  line_total_usd?: number | string | null;
  unit_price_bs_snapshot?: number | string | null;
  line_total_bs_snapshot?: number | string | null;
  admin_price_override_usd?: number | string | null;
};

export type OrderMoneySnapshot = {
  fxRate: number;
  subtotalUsd: number;
  subtotalBs: number;
  discountEnabled: boolean;
  discountPct: number;
  discountAmountUsd: number;
  discountAmountBs: number;
  subtotalAfterDiscountUsd: number;
  subtotalAfterDiscountBs: number;
  hasInvoice: boolean;
  invoiceTaxPct: number;
  invoiceTaxAmountUsd: number;
  invoiceTaxAmountBs: number;
  totalUsd: number;
  totalBs: number;
};

export function toOrderMoneyNumber(value: unknown, fallback = 0) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : fallback;
}

export function roundOrderMoney(value: unknown) {
  return Number(toOrderMoneyNumber(value, 0).toFixed(2));
}

export function getOrderRoundingClosureSnapshot(order: OrderMoneySource) {
  const pricing = order.extra_fields?.pricing ?? {};
  const payment = order.extra_fields?.payment ?? {};
  const shortfallClosedUsd = roundOrderMoney(
    toOrderMoneyNumber(
      payment.rounding_close?.closed_balance_usd,
      toOrderMoneyNumber(pricing.rounding_closed_usd, 0)
    )
  );
  const gainClosedUsd = roundOrderMoney(
    toOrderMoneyNumber(
      payment.rounding_gain_close?.closed_balance_usd,
      toOrderMoneyNumber(pricing.rounding_gain_closed_usd, 0)
    )
  );

  return {
    shortfallClosedUsd,
    gainClosedUsd,
    isClosed: shortfallClosedUsd > 0.005 || gainClosedUsd > 0.005,
  };
}

// A receipt annotation only. The stored net already includes this benefit.
export function getOrderReceiptBenefit(order: OrderMoneySource): {
  brand: 'vivo' | 'muerdeme'; usd: number; bs: number;
} | null {
  const raw = order.extra_fields?.pricing?.b6_credit;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { brand, creditCents, creditBsCents, baseCents, totalCents, memberId, revision } =
    raw as Record<string,unknown>;
  if ((brand !== 'vivo' && brand !== 'muerdeme') ||
      ![creditCents,creditBsCents,baseCents,totalCents,memberId,revision].every(
        n => Number.isSafeInteger(n) && Number(n)>0)) return null;
  const snapshot=getOrderMoneySnapshot(order);
  const cents=(n:number)=>Math.round(n*100);
  if (cents(snapshot.subtotalUsd)-cents(snapshot.discountAmountUsd)!==baseCents ||
      Number(baseCents)-Number(creditCents)!==totalCents ||
      cents(snapshot.subtotalAfterDiscountUsd)!==totalCents ||
      cents(snapshot.subtotalBs)-cents(snapshot.discountAmountBs)-cents(snapshot.subtotalAfterDiscountBs)!==creditBsCents ||
      cents(snapshot.totalUsd)!==totalCents || cents(snapshot.totalBs)!==cents(snapshot.subtotalAfterDiscountBs) ||
      (order.total_usd!=null && cents(Number(order.total_usd))!==totalCents) ||
      (order.total_bs_snapshot!=null && cents(Number(order.total_bs_snapshot))!==cents(snapshot.totalBs))) return null;
  return {brand,usd:Number(creditCents)/100,bs:Number(creditBsCents)/100};
}

export function getOrderMoneySnapshot(order: OrderMoneySource): OrderMoneySnapshot {
  const pricing = order.extra_fields?.pricing ?? {};
  const totalUsd = roundOrderMoney(
    toOrderMoneyNumber(pricing.total_usd, toOrderMoneyNumber(order.total_usd, 0))
  );
  const totalBs = roundOrderMoney(
    toOrderMoneyNumber(pricing.total_bs, toOrderMoneyNumber(order.total_bs_snapshot, 0))
  );
  const fxRate = toOrderMoneyNumber(
    pricing.fx_rate,
    totalUsd > 0 && totalBs > 0 ? totalBs / totalUsd : 0
  );

  const invoiceTaxAmountUsd = roundOrderMoney(pricing.invoice_tax_amount_usd);
  const invoiceTaxAmountBs = roundOrderMoney(pricing.invoice_tax_amount_bs);
  const invoiceTaxPct = toOrderMoneyNumber(pricing.invoice_tax_pct, 0);
  const discountAmountUsd = roundOrderMoney(pricing.discount_amount_usd);
  const discountAmountBs = roundOrderMoney(pricing.discount_amount_bs);
  const discountPct = toOrderMoneyNumber(pricing.discount_pct, 0);
  const subtotalAfterDiscountUsd = roundOrderMoney(
    toOrderMoneyNumber(
      pricing.subtotal_after_discount_usd,
      Math.max(0, totalUsd - invoiceTaxAmountUsd)
    )
  );
  const subtotalAfterDiscountBs = roundOrderMoney(
    toOrderMoneyNumber(
      pricing.subtotal_after_discount_bs,
      Math.max(0, totalBs - invoiceTaxAmountBs)
    )
  );
  const subtotalUsd = roundOrderMoney(
    toOrderMoneyNumber(pricing.subtotal_usd, subtotalAfterDiscountUsd + discountAmountUsd)
  );
  const subtotalBs = roundOrderMoney(
    toOrderMoneyNumber(pricing.subtotal_bs, subtotalAfterDiscountBs + discountAmountBs)
  );

  return {
    fxRate,
    subtotalUsd,
    subtotalBs,
    discountEnabled: Boolean(pricing.discount_enabled) || discountAmountUsd > 0 || discountAmountBs > 0,
    discountPct,
    discountAmountUsd,
    discountAmountBs,
    subtotalAfterDiscountUsd,
    subtotalAfterDiscountBs,
    hasInvoice: invoiceTaxPct > 0 && (invoiceTaxAmountUsd > 0 || invoiceTaxAmountBs > 0),
    invoiceTaxPct,
    invoiceTaxAmountUsd,
    invoiceTaxAmountBs,
    totalUsd,
    totalBs,
  };
}

/**
 * Amount used for commercial reporting and commissions.
 * It includes discounts already granted to the client, but never invoice tax.
 */
export function getOrderCommercialNetUsd(order: OrderMoneySource) {
  return getOrderMoneySnapshot(order).subtotalAfterDiscountUsd;
}

export function getOrderLineTotalUsd(item: OrderLineMoneySource) {
  const qty = toOrderMoneyNumber(item.qty, 0);

  // An authorized administrative override is the effective unit price. Older
  // custom-event lines can retain a zero USD snapshot even though the override
  // and its Bs equivalent were stored correctly. Prefer the explicit override
  // so commercial and commission calculations remain faithful to the order.
  if (item.admin_price_override_usd != null && String(item.admin_price_override_usd).trim() !== '') {
    const overrideUnitUsd = toOrderMoneyNumber(item.admin_price_override_usd, Number.NaN);
    if (Number.isFinite(overrideUnitUsd) && overrideUnitUsd >= 0) {
      return roundOrderMoney(overrideUnitUsd * qty);
    }
  }

  return roundOrderMoney(
    toOrderMoneyNumber(
      item.line_total_usd,
      toOrderMoneyNumber(item.unit_price_usd_snapshot, 0) * qty
    )
  );
}

export function getOrderLineTotalBs(item: OrderLineMoneySource, fxRate = 0) {
  const qty = toOrderMoneyNumber(item.qty, 0);
  const storedLineBs = toOrderMoneyNumber(item.line_total_bs_snapshot, Number.NaN);
  if (Number.isFinite(storedLineBs)) return roundOrderMoney(storedLineBs);

  const unitBs = toOrderMoneyNumber(item.unit_price_bs_snapshot, Number.NaN);
  if (Number.isFinite(unitBs)) return roundOrderMoney(unitBs * qty);

  return fxRate > 0 ? roundOrderMoney(getOrderLineTotalUsd(item) * fxRate) : 0;
}
