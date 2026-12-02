import Link from '@/components/navigation/ContextLink';
import WorkspaceForm from '@/components/navigation/WorkspaceForm';
import BrandAnalysisSummary from '@/components/admin/BrandAnalysisSummary';
import { requireAdminContext } from '@/lib/auth';
import { analysisFilters, type AnalysisFilters } from '@/lib/admin-finance/commercial-analysis-model';
import { getCaracasDateKey } from '@/lib/admin-finance/period';
import { loadBrandAnalysis } from '@/lib/brands/analytics-data';
import { BRAND_LABELS, brandFilter, brandAmount, brandBreakdown, selectBrandRows, summarizeBrand } from '@/lib/brands/analytics-model';
import { salesChannelLabel } from '@/lib/clients/commercial-classification';
import { AdminReadError, adminPanel } from '../../_components/AdminReadUi';

export const dynamic = 'force-dynamic';
const root = '/app/admin/analisis/marcas';
const input = 'min-h-11 min-w-0 rounded-lg border border-[#30303D] bg-[#14141C] px-2 text-xs';
const usd = (n: number) => new Intl.NumberFormat('es-VE', { style: 'currency', currency: 'USD' }).format(n);
export default async function BrandAnalysisPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminContext();
  const params = await searchParams;
  const scope = brandFilter(params.marca);
  let filters: AnalysisFilters, data;
  try {
    filters = analysisFilters(params);
    data = await loadBrandAnalysis(filters, params.consultar === '1');
  } catch (error) {
    return <AdminReadError title="Ventas por marca" message={error instanceof Error ? error.message : 'No se pudo consultar el período.'} />;
  }
  const today = getCaracasDateKey(new Date());
  const query = new URLSearchParams(Object.entries({ ...filters, marca: scope, consultar: '1' }).map(([k, v]) => [k, String(v)]));
  const href = (page: number) => { const q = new URLSearchParams(query); q.set('page', String(page)); return `${root}?${q}`; };
  const selected = data ? selectBrandRows(data.rows, scope) : [];
  const summary = summarizeBrand(selected, scope);
  const pages = Math.max(1, Math.ceil(selected.length / 30));
  const page = Math.min(filters.page, pages);
  return <div className="min-w-0 space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold">Ventas por marca</h1>
      <Link href="/app/admin/analisis" prefetch={false} className="inline-flex min-h-11 items-center text-xs text-[#FFFF00]">Análisis general →</Link>
    </header>
    <WorkspaceForm action={root} method="get" className={`${adminPanel} grid gap-2 sm:grid-cols-3`}>
      <input type="hidden" name="consultar" value="1" />
      <label className="grid min-w-0 gap-1 text-xs">Desde<input type="date" name="from" defaultValue={filters.from || today} required className={input} /></label>
      <label className="grid min-w-0 gap-1 text-xs">Hasta<input type="date" name="to" defaultValue={filters.to || today} required className={input} /></label>
      <label className="grid min-w-0 gap-1 text-xs">Fecha<select name="basis" defaultValue={filters.basis} className={input}><option value="scheduled">Programada</option><option value="created">Creación</option></select></label>
      <label className="grid min-w-0 gap-1 text-xs">Detalle de<select name="marca" defaultValue={scope} className={input}>{Object.entries(BRAND_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="grid min-w-0 gap-1 text-xs">Canal<select name="channel" defaultValue={filters.channel} className={input}><option value="all">Todos</option><option value="in_person">Presencial</option><option value="whatsapp">WhatsApp</option><option value="advisor">Asesor</option></select></label>
      <button className="min-h-11 self-end rounded-lg bg-[#FFFF00] px-3 text-xs font-semibold text-black">Consultar ventas</button>
    </WorkspaceForm>
    {data ? <>
      <p className="text-xs text-[#B9B9C4]">Solo pedidos entregados · Facturación neta USD, después de descuentos y sin impuesto.</p>
      <BrandAnalysisSummary rows={data.rows} />
      <details className={adminPanel}>
        <summary className="min-h-11 cursor-pointer content-center text-xs">Cómo se reparten los importes</summary>
        <p className="mt-2 text-xs text-[#B9B9C4]">El neto guardado del pedido se distribuye proporcionalmente según los precios de sus partidas, incluidos ajustes administrativos. No se utilizan precios actuales del catálogo. Los extras y papas incluidos pertenecen a la hamburguesa; las bebidas vendidas aparte siguen siendo VIVO. El delivery queda separado. Si falta evidencia, se muestra sin desglose, no como cero.</p>
        <p className="mt-2 text-xs text-[#B9B9C4]">Cobranza del conjunto: abonado {usd(data.totals.paidUsd)} · pendiente {usd(data.totals.pendingUsd)}. Son saldos actuales de pedidos completos, con impuestos; no se reparten por marca. Este informe no calcula utilidad ni liquidaciones.</p>
      </details>
      <section className={adminPanel}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">{BRAND_LABELS[scope]} · {usd(summary.netUsd)}</h2><a href={`${root}/exportar?${query}`} className="inline-flex min-h-11 items-center text-xs text-[#FFFF00]">Descargar CSV</a></div>
        <div className="divide-y divide-[#292937]">{brandBreakdown(data.rows, scope, 'salesChannel').map(row => <div key={row.key} className="flex flex-wrap justify-between gap-2 py-2 text-xs"><span>{salesChannelLabel(row.key === 'unknown' ? null : row.key)}</span><span>{row.orders} pedidos · {usd(row.netUsd)}</span></div>)}</div>
        {!summary.orders ? <p className="py-2 text-xs text-[#B9B9C4]">No hay ventas entregadas para esta selección.</p> : null}
      </section>
      <details className={adminPanel}>
        <summary className="min-h-11 cursor-pointer content-center text-xs">Evolución por día · {BRAND_LABELS[scope]}</summary>
        {brandBreakdown(data.rows, scope, 'date').map(row => <div key={row.key} className="flex flex-wrap justify-between gap-2 border-t border-[#292937] py-2 text-xs"><time dateTime={row.key}>{row.key.split('-').reverse().join('/')}</time><span>{row.orders} pedidos · {usd(row.netUsd)}</span></div>)}
      </details>
      <section className={adminPanel}>
        <h2 className="text-sm font-medium">Pedidos · {summary.orders}</h2>
        <div className="divide-y divide-[#292937]">{selected.slice((page - 1) * 30, page * 30).map(row => <Link key={row.id} href={`/app/admin/ordenes?openOrder=${row.id}&focusDate=${row.date}`} prefetch={false} className="grid min-h-11 grid-cols-[55px_minmax(0,1fr)_auto] items-center gap-2 py-2 text-xs">
          <span className="text-[#FFFF00]">#{row.id}</span><span className="min-w-0"><span className="block truncate">{row.client}</span><span className="text-[#9B9BA7]">{row.date} · {row.mixed ? 'Mixto' : row.scopes.map(s => BRAND_LABELS[s]).join(' · ')}</span></span><span className="tabular-nums">{usd(brandAmount(row, scope))}</span>
        </Link>)}</div>
        <nav aria-label="Páginas del desglose" className="mt-2 flex items-center justify-between gap-2 text-xs">
          {page > 1 ? <Link href={href(page - 1)} prefetch={false} className="inline-flex min-h-11 items-center underline">Anterior</Link> : <span />}
          <span>{page} / {pages}</span>
          {page < pages ? <Link href={href(page + 1)} prefetch={false} className="inline-flex min-h-11 items-center underline">Siguiente</Link> : <span />}
        </nav>
      </section>
      <p className="text-[11px] text-[#9B9BA7]">Consultado: {new Intl.DateTimeFormat('es-VE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Caracas' }).format(new Date(data.asOf))} · Caracas.</p>
    </> : <p className="text-xs text-[#B9B9C4]">Selecciona el período y consulta. Este desglose no carga datos al abrir la dashboard.</p>}
  </div>;
}
