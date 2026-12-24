import type { AutomaticPrefriedUse } from '@/lib/inventory/automatic-prefried';

const quantity = (n: number) => n.toLocaleString('es-VE', { maximumFractionDigits: 4 });

export default function AutomaticPrefriedNotice({ preview = [], used = [] }: {
  preview?: AutomaticPrefriedUse[];
  used?: AutomaticPrefriedUse[];
}) {
  if (!preview.length && !used.length) return null;
  return <section className="rounded-xl border border-amber-400/40 bg-amber-400/5 p-3 text-xs text-amber-100" aria-label="Uso automático de prefritos">
    {preview.length > 0 && <div>
      <h3 className="font-semibold">{preview.some(row => row.kitchenAssigned) ? 'Prefritos en preparación' : 'Esta orden necesitaría prefritos'}</h3>
      {preview.map((row, index) => <p key={`${row.rawItemId}-${index}`} className="mt-1">
        {row.prefriedName}: {quantity(row.units)} UND ({quantity(row.services)} servicios).
        {row.kitchenAssigned && ' Reservados en cocina hasta marcar lista.'}
      </p>)}
      {preview.some(row => !row.kitchenAssigned) && <p className="mt-2 text-amber-100/80">Sin asignar: estimación con el saldo actual, no una reserva. Se calcula al iniciar la preparación. No requiere seleccionar una ruta.</p>}
    </div>}
    {used.length > 0 && <div className={preview.length ? 'mt-3 border-t border-amber-400/20 pt-3' : ''}>
      <h3 className="font-semibold">Prefritos ya descontados para esta orden</h3>
      {used.map((row, index) => <p key={`${row.prefriedItemId}-${index}`} className="mt-1">
        {row.prefriedName}: {quantity(row.units)} UND ({quantity(row.services)} servicios).
      </p>)}
      <p className="mt-2 text-amber-100/80">Consumo registrado. No vuelve a descontarse al entregar.</p>
    </div>}
  </section>;
}
