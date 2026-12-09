const quantity = new Intl.NumberFormat('es-VE', { maximumFractionDigits: 2 });

/** Stock is never replaced by availability. Keep units and horizon on the visible card. */
export default function InventoryStockBreakdown({ stock, committed, free, unit, horizonDays = 10 }: {
  stock: number | null;
  committed: number | null;
  free: number | null;
  unit: string;
  horizonDays?: number;
}) {
  const values = [
    { label: 'Existencia', value: stock, detail: 'Saldo del sistema' },
    { label: 'Comprometidos', value: committed, detail: `Próximos ${horizonDays} días` },
    { label: 'Libres', value: free, detail: 'Sin sumar reposiciones' },
  ];
  return (
    <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
      {values.map(({ label, value, detail }) => (
        <div key={label} className="min-w-0 rounded-lg bg-[#16161F] px-2 py-2">
          <dt className="text-[10px] text-[#A6A6B2]">{label}</dt>
          <dd className={`mt-1 font-bold ${value != null && value < 0 ? 'text-red-300' : 'text-white'}`}>
            {value == null || !Number.isFinite(value) ? '—' : `${quantity.format(value)} ${unit}`}
          </dd>
          <div className="mt-1 text-[9px] text-[#858591]">{detail}</div>
        </div>
      ))}
    </dl>
  );
}
