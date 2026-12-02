import type { AnalysisRow } from '../admin-finance/commercial-analysis-model.ts';
import { getOrderLineTotalUsd, type OrderLineMoneySource } from '../orders/order-money.ts';
import { isMuerdemeCommissionLine } from './order-incentives.ts';

export const BRAND_SCOPES = ['vivo', 'muerdeme', 'delivery', 'unknown'] as const;
export type BrandScope = typeof BRAND_SCOPES[number];
export type BrandFilter = 'all' | BrandScope;
export const BRAND_LABELS: Record<BrandFilter, string> = {
  all: 'Total del negocio', vivo: 'Vivo Frito', muerdeme: 'Muérdeme',
  delivery: 'Delivery compartido', unknown: 'Sin desglose verificable',
};
export type BrandAnalysisItem = OrderLineMoneySource & {
  id: number; order_id: number; notes?: string | null;
  product_name_snapshot?: string | null; sku_snapshot?: string | null;
  product: { name?: string; sku?: string; extra_fields?: { commercial_brand?: string } } | null;
};
export type BrandAnalysisRow = AnalysisRow & {
  amounts: Record<BrandScope, number>; scopes: BrandScope[]; mixed: boolean;
};
export function brandFilter(value: unknown): BrandFilter {
  return BRAND_SCOPES.includes(value as BrandScope) ? value as BrandScope : 'all';
}
function cents(value: number) {
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 100))) {
    throw new Error('No se pudo verificar un importe del desglose.');
  }
  return Math.round(value * 100);
}
function validNumber(value: unknown) {
  return value != null && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
}
function itemScope(item: BrandAnalysisItem): BrandScope {
  // Saved menu marker and existing commercial discriminator, never the burger name.
  if (isMuerdemeCommissionLine(item)) return 'muerdeme';
  const name = item.product_name_snapshot || item.product?.name || '';
  const sku = item.sku_snapshot || item.product?.sku || '';
  if (/delivery/i.test(name) || /(^|_)DEL(IV)?(_|$)/i.test(sku)) return 'delivery';
  if (!item.product || (item.product.extra_fields?.commercial_brand && item.product.extra_fields.commercial_brand !== 'vivo')) return 'unknown';
  return 'vivo'; // canonical legacy assignment: no explicit brand means VIVO
}
function lineAmount(item: BrandAnalysisItem) {
  if (item.admin_price_override_usd != null) {
    if (!validNumber(item.admin_price_override_usd) || !validNumber(item.qty)) return null;
  } else if (item.line_total_usd != null) {
    if (!validNumber(item.line_total_usd)) return null;
  } else if (!validNumber(item.qty) || !validNumber(item.unit_price_usd_snapshot)) return null;
  return cents(getOrderLineTotalUsd({ ...item, line_total_usd: item.line_total_usd ?? undefined }));
}

/** Allocate saved net billing, not payments. Largest remainders retain every cent. */
export function buildBrandAnalysisRows(orders: AnalysisRow[], items: BrandAnalysisItem[]): BrandAnalysisRow[] {
  const ids = new Set(orders.map(o => o.id));
  if (ids.size !== orders.length) throw new Error('Hay pedidos duplicados en la consulta.');
  const seen = new Set<number>(), byOrder = new Map<number, BrandAnalysisItem[]>();
  for (const item of items) {
    if (!ids.has(Number(item.order_id)) || seen.has(Number(item.id))) throw new Error('El desglose contiene partidas duplicadas o ajenas a la consulta.');
    seen.add(Number(item.id));
    const list = byOrder.get(Number(item.order_id)) ?? [];
    list.push(item); byOrder.set(Number(item.order_id), list);
  }
  return orders.map(order => {
    const net = cents(order.netUsd), lines = byOrder.get(order.id) ?? [];
    const weights = { vivo: 0, muerdeme: 0, delivery: 0, unknown: 0 };
    const scopes = new Set<BrandScope>();
    let incomplete = !lines.length;
    for (const line of lines) {
      const amount = lineAmount(line), scope = itemScope(line);
      if (amount == null) incomplete = true;
      else if (amount > 0) { weights[scope] += amount; scopes.add(scope); }
    }
    const gross = Object.values(weights).reduce((sum, n) => sum + n, 0);
    if (incomplete || !gross) {
      return { ...order, amounts: { vivo: 0, muerdeme: 0, delivery: 0, unknown: net / 100 }, scopes: ['unknown'], mixed: false };
    }
    const parts = BRAND_SCOPES.map(scope => ({ scope, exact: net * weights[scope] / gross, value: Math.floor(net * weights[scope] / gross) }));
    let remaining = net - parts.reduce((sum, p) => sum + p.value, 0);
    for (const part of [...parts].sort((a, b) => (b.exact - b.value) - (a.exact - a.value))) {
      if (remaining-- > 0) part.value++;
    }
    const amounts = Object.fromEntries(parts.map(p => [p.scope, p.value / 100])) as Record<BrandScope, number>;
    return { ...order, amounts, scopes: [...scopes], mixed: scopes.has('vivo') && scopes.has('muerdeme') };
  });
}
export function selectBrandRows(rows: BrandAnalysisRow[], scope: BrandFilter) {
  return scope === 'all' ? rows : rows.filter(row => row.scopes.includes(scope));
}
export function brandAmount(row: BrandAnalysisRow, scope: BrandFilter) {
  return scope === 'all' ? row.netUsd : row.amounts[scope];
}
export function summarizeBrand(rows: BrandAnalysisRow[], scope: BrandFilter) {
  const selected = selectBrandRows(rows, scope);
  const netUsd = selected.reduce((sum, row) => sum + cents(brandAmount(row, scope)), 0) / 100;
  return { orders: selected.length, netUsd, averageUsd: selected.length ? Math.round(netUsd * 100 / selected.length) / 100 : 0 };
}
export function brandBreakdown(rows: BrandAnalysisRow[], scope: BrandFilter, by: 'date' | 'salesChannel') {
  const groups = new Map<string, BrandAnalysisRow[]>();
  for (const row of selectBrandRows(rows, scope)) {
    const key = row[by] || 'unknown', group = groups.get(key) ?? [];
    group.push(row); groups.set(key, group);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) => ({ key, ...summarizeBrand(group, scope) }));
}
