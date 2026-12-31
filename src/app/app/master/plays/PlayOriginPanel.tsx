import type { PlayOrigin } from '@/lib/crm/play-origin';

export default function PlayOriginPanel({ stats }: { stats: PlayOrigin | null }) {
  if (!stats) return <p role="status" className="mt-3 rounded-xl bg-amber-950/40 p-3 text-xs text-amber-100">
    No se pudo verificar el origen de las aplicaciones. Actualiza la página.
  </p>;
  const spontaneous = stats.declared + stats.automatic;
  const contributions = stats.b6Vivo;
  const categories = [
    ['Con lanzamiento proactivo previo', stats.prior, 'El asesor confirmó la propuesta antes del pedido y la cronología es compatible.'],
    ['Aplicación espontánea', spontaneous, 'Inició el cliente, sin lanzamiento previo. ' + stats.declared + ' por declaración del asesor y ' + stats.automatic + ' por registro automático de Máster.'],
    ['Sin determinar', stats.unknown, 'Datos incompletos, correcciones o tiempos que no permiten distinguir la iniciativa.'],
    ['Fuera de cobertura', stats.outside, 'Sin tarea vinculada antes de registrar el pedido.'],
  ] as const;
  return <section aria-label="Origen de las aplicaciones" className="my-4 rounded-xl border border-zinc-700 bg-[#0D0D11] p-4 text-xs text-zinc-300">
    <h3 className="text-sm font-semibold text-white">Origen de las aplicaciones</h3>
    <p className="mt-1 leading-5">El embudo incluye pasos automáticos por reserva. Para medir lanzamientos contamos solo confirmaciones del asesor.</p>
    {stats.assigned ? <p className="my-3 font-medium text-yellow-200">
      Lanzamientos confirmados · {stats.confirmed} de {stats.assigned} gestiones vinculadas, con o sin compra.
    </p> : <p className="my-3">Esta Jugada no tiene tareas vinculadas para medir el origen.</p>}
    {stats.corrected > 0 && <p className="mb-3 text-amber-200">Propuestas desmarcadas sin relanzar · {stats.corrected}. Revisar el historial de Ejecutor.</p>}
    <p className="font-semibold text-white">Aplicaciones entregadas · {stats.total}</p>
    {stats.total > 0 && <dl className="mt-2 grid gap-2 md:grid-cols-2">
      {categories.map(([title,value,note]) => <div key={title} className="rounded-lg bg-white/5 p-3">
        <dt className="font-medium text-white">{title}</dt>
        <dd className="mt-1"><strong className="block text-xl text-white">{value}</strong><span className="leading-5">{note}</span></dd>
      </div>)}
    </dl>}
    {contributions === null && <p role="status" className="mt-3 text-amber-200">No se pudieron conciliar los aportes de VIVO.</p>}
    {contributions && <section className="mt-3 rounded-lg bg-white/5 p-3">
      <h4 className="font-semibold text-white">Aportes de VIVO · Cheques de USD 4</h4>
      <p className="mt-1">De las aplicaciones anteriores, {contributions.uses} corresponden a cheques pagados y entregados.</p>
      <dl className="mt-2 grid grid-cols-3 gap-2">
        {([['Aplicado',contributions.creditCents],['VIVO',contributions.vivoCents],['Asesores',contributions.advisorCents]] as const)
          .map(([label,cents]) => <div key={label}><dt>{label}</dt><dd className="font-semibold text-white">USD {(cents/100).toFixed(2)}</dd></div>)}
      </dl>
      {contributions.review > 0 && <p className="mt-2 text-amber-200">Pendientes de conciliar y excluidos de los importes · {contributions.review}</p>}
      <p className="mt-2 text-zinc-400">Valor comercial del beneficio. Los aportes no modifican las comisiones.</p>
    </section>}
    <p className="mt-3 leading-5">Una aplicación por pedido y participación, aunque incluya varios productos. Se excluyen reservas y anulaciones. El origen no demuestra que la Jugada causara la compra ni suma puntos.</p>
  </section>;
}
