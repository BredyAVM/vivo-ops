import { getAuthContext, isAdminRole } from '@/lib/auth';
import { analysisFilters } from '@/lib/admin-finance/commercial-analysis-model';
import { adminCsv } from '@/lib/admin-finance/reports-model';
import { loadBrandAnalysis } from '@/lib/brands/analytics-data';
import { BRAND_LABELS, brandFilter, brandAmount, selectBrandRows } from '@/lib/brands/analytics-model';
import { salesChannelLabel } from '@/lib/clients/commercial-classification';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const ctx = await getAuthContext();
  if (!ctx) return Response.json({ error: 'Inicia sesión para descargar.' }, { status: 401, headers });
  if (!isAdminRole(ctx.roles)) return Response.json({ error: 'Solo Administración.' }, { status: 403, headers });
  try {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const filters = analysisFilters(params), scope = brandFilter(params.marca);
    const data = await loadBrandAnalysis(filters, true);
    if (!data) throw new Error('Selecciona un período.');
    const rows = selectBrandRows(data.rows, scope);
    const csv = adminCsv([
      ['Corte UTC', 'Desde', 'Hasta', 'Fecha utilizada', 'Detalle seleccionado', 'Orden', 'Cliente', 'Fecha Caracas', 'Canal', 'Neto selección USD', 'Neto pedido USD', 'Vivo Frito USD', 'Muérdeme USD', 'Delivery compartido USD', 'Sin desglose USD', 'Mixto'],
      ...rows.map(r => [data.asOf, filters.from, filters.to, filters.basis, BRAND_LABELS[scope], r.id, r.client, r.date, salesChannelLabel(r.salesChannel), brandAmount(r, scope), r.netUsd, r.amounts.vivo, r.amounts.muerdeme, r.amounts.delivery, r.amounts.unknown, r.mixed ? 'Sí' : 'No']),
    ]);
    return new Response(csv, { headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ventas-marcas-${scope}-${filters.from}-${filters.to}.csv"`, 'X-Report-Rows': String(rows.length) } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'No se pudo consultar.' }, { status: 503, headers });
  }
}
