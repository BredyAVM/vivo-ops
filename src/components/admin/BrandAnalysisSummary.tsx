import { BRAND_LABELS, BRAND_SCOPES, summarizeBrand, type BrandAnalysisRow } from '@/lib/brands/analytics-model';

const usd = (n: number) => new Intl.NumberFormat('es-VE', { style: 'currency', currency: 'USD' }).format(n);
export default function BrandAnalysisSummary({ rows }: { rows: BrandAnalysisRow[] }) {
  const total = summarizeBrand(rows, 'all');
  const mixed = rows.filter(r => r.mixed).length;
  return <section aria-label="Ventas por marca" className="space-y-3">
    <div className="grid gap-2 sm:grid-cols-3">
      {(['all', 'vivo', 'muerdeme'] as const).map(scope => {
        const summary = summarizeBrand(rows, scope);
        return <article key={scope} className="min-w-0 rounded-xl border border-[#30303D] bg-[#111118] p-3">
          <h2 className="text-xs text-[#B9B9C4]">{BRAND_LABELS[scope]}</h2>
          <p className="mt-1 break-words text-xl font-semibold tabular-nums text-[#DEDEE6]">{usd(summary.netUsd)}</p>
          <p className="mt-1 text-xs text-[#B9B9C4]">{summary.orders} pedidos · Promedio {usd(summary.averageUsd)}</p>
          {scope !== 'all' ? <p className="mt-1 text-xs text-[#B9B9C4]">{total.netUsd ? (100 * summary.netUsd / total.netUsd).toFixed(1) : '0'}% del total</p> : null}
        </article>;
      })}
    </div>
    {BRAND_SCOPES.filter(scope => scope === 'delivery' || scope === 'unknown').map(scope => {
      const summary = summarizeBrand(rows, scope);
      return summary.orders ? <p key={scope} className={`text-xs ${scope === 'unknown' ? 'text-amber-200' : 'text-[#B9B9C4]'}`}>
        {BRAND_LABELS[scope]}: {usd(summary.netUsd)} · {summary.orders} pedidos.
      </p> : null;
    })}
    <p className="text-xs text-[#B9B9C4]">{mixed} pedidos mixtos. Cada pedido cuenta una sola vez en el total; puede aparecer en ambas marcas.</p>
  </section>;
}
