import 'server-only';
import { requireAdminContext } from '@/lib/auth';
import { loadCommercialAnalysis } from '@/lib/admin-finance/commercial-analysis-data';
import type { AnalysisFilters } from '@/lib/admin-finance/commercial-analysis-model';
import { buildBrandAnalysisRows, type BrandAnalysisItem } from './analytics-model';

type ItemReader = (ids: number[], from: number, to: number) => PromiseLike<{
  data: unknown[] | null; error: { message: string } | null;
}>;
// Stable pages, bounded batch sizes, no query per order and no silent API truncation.
export async function readBrandAnalysisItems(ids: number[], read: ItemReader) {
  const items: BrandAnalysisItem[] = [];
  for (let batch = 0; batch < ids.length; batch += 50) {
    for (let offset = 0; ; offset += 250) {
      const result = await read(ids.slice(batch, batch + 50), offset, offset + 249);
      if (result.error || !Array.isArray(result.data)) throw new Error('No se pudo verificar el desglose por marca. Vuelve a consultar.');
      items.push(...result.data as BrandAnalysisItem[]);
      if (items.length > 20000) throw new Error('El desglose supera 20.000 partidas. Reduce el período.');
      if (result.data.length < 250) break;
    }
  }
  return items;
}
export async function loadBrandAnalysis(filters: AnalysisFilters, requested: boolean) {
  const { supabase } = await requireAdminContext();
  if (!requested) return null;
  // Preserve the shared delivered-order cohort, net pricing, filters and balances.
  const data = await loadCommercialAnalysis({ ...filters, details: 'none' }, true);
  if (!data) throw new Error('Selecciona un período para consultar.');
  const items = await readBrandAnalysisItems(data.rows.map(r => r.id), (ids, from, to) => supabase
    .from('order_items')
    .select('id,order_id,qty,line_total_usd,unit_price_usd_snapshot,admin_price_override_usd,notes,product_name_snapshot,sku_snapshot,product:products(name,sku,extra_fields)')
    .in('order_id', ids).order('id').range(from, to));
  return { rows: buildBrandAnalysisRows(data.rows, items), totals: data.totals, asOf: data.asOf };
}
