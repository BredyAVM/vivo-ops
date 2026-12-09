import type { InventoryCoveragePlan } from '@/lib/inventory/coverage-plan';

const quantity = new Intl.NumberFormat('es-VE', { maximumFractionDigits: 3 });
const date = new Intl.DateTimeFormat('es-VE', {
  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Caracas',
});

export default function InventoryCoverageNotice({ plan, unit }: {
  plan: InventoryCoveragePlan | null | undefined;
  unit: string;
}) {
  if (!plan) return <div className="text-xs text-[#9696A3]">Planificación no disponible</div>;
  const first = plan.gaps[0];
  const prefried = plan.prefriedSupport;
  const negativeOpening = first && first.demandThroughDate === 0 && plan.onHandUnits != null && plan.onHandUnits < 0;
  return (
    <div className="space-y-1 text-xs font-normal">
      {prefried ? (
        <div className="rounded-lg border border-sky-300/15 bg-sky-300/5 px-2 py-1.5 text-sky-100">
          <div className="font-semibold">Cobertura para fritos</div>
          <div>{quantity.format(plan.onHandUnits ?? 0)} {unit} crudas · {quantity.format(prefried.freeServices)} servicios prefritos libres = {quantity.format(prefried.availableUnits)} {unit}</div>
          <details className="mt-1 text-[10px] text-[#A6A6B2]">
            <summary className="cursor-pointer underline decoration-dotted underline-offset-2">Ver apoyo de prefritos</summary>
            <div>{prefried.name}: {quantity.format(prefried.onHandServices)} servicios en existencia − {quantity.format(prefried.committedServices)} comprometidos.</div>
            <div>{quantity.format(prefried.ratio)} {unit} por servicio. El cálculo utiliza {quantity.format(prefried.allocatedUnits)} {unit} prefritas para estos pedidos, una sola vez.</div>
            <div>Es una proyección, no un descuento ni una reserva adicional. No cubre ventas en crudo.</div>
          </details>
        </div>
      ) : null}
      {first ? (
        <>
          <div className="font-semibold text-amber-200">{negativeOpening ? `Revisar saldo actual: ${quantity.format(plan.onHandUnits!)} ${unit}` : `Por cubrir: ${quantity.format(first.additionalUnits)} ${unit}`}</div>
          <div className="text-[#C7C7D1]">{negativeOpening ? 'El saldo ya era negativo; no es un pedido nuevo.' : `Antes del ${date.format(new Date(first.neededAt))}`}</div>
          <details className="text-[#A6A6B2]">
            <summary className="cursor-pointer text-[11px] underline decoration-dotted underline-offset-2">Ver cálculo y fechas</summary>
            <div className="mt-2 space-y-2">
              {plan.gaps.map((gap) => (
                <div key={gap.neededAt}>
                  <div>{date.format(new Date(gap.neededAt))}: {quantity.format(gap.additionalUnits)} {unit} adicionales por cubrir.</div>
                  <div className="text-[10px]">Hasta esa fecha: pedidos y apartados {quantity.format(gap.demandThroughDate)} {unit} · entradas previstas {quantity.format(gap.incomingThroughDate)} {unit}.</div>
                  {gap.prefriedThroughDate > 0 ? <div className="text-[10px] text-sky-200">Cobertura prevista con prefritos: {quantity.format(gap.prefriedThroughDate)} {unit}.</div> : null}
                </div>
              ))}
              <div>Total adicional en el horizonte: {quantity.format(plan.requiredUnits)} {unit}. No se suman dos veces los faltantes.</div>
            </div>
          </details>
        </>
      ) : plan.status === 'needs_review' ? (
        <div className="text-amber-200">Revisar fecha de los pedidos pendientes</div>
      ) : (
        <div className={plan.status === 'covered_with_incoming' ? 'text-sky-200' : 'text-emerald-200'}>
          {plan.status === 'covered_with_incoming' ? 'Cubierto con entradas previstas' : 'Cubierto con existencia actual'}
        </div>
      )}
      {plan.overdueIncomingCount > 0 ? <div className="text-[10px] text-amber-200">{plan.overdueIncomingCount} entrada(s) vencida(s): confirmar llegada o nueva fecha; no incluidas.</div> : null}
      {plan.unconfirmedIncomingCount > 0 ? <div className="text-[10px] text-amber-200">Hay entradas sin fecha o cantidad confirmada; no incluidas.</div> : null}
      {plan.undatedDemandUnits > 0 ? <div className="text-[10px] text-amber-200">Además, {quantity.format(plan.undatedDemandUnits)} {unit} en pedidos sin fecha.</div> : null}
    </div>
  );
}
