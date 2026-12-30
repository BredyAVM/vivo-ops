'use client';

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { schedulePlay, type PlayOption, type PlayPlan, type PlayPreview } from './play-actions';

const input = 'mt-1.5 block w-full min-w-0 min-h-11 rounded-lg border border-[#343440] bg-[#0B0B10] px-3 text-base text-zinc-100 [color-scheme:dark] focus-visible:outline-2 focus-visible:outline-yellow-300 sm:text-sm';
const primary = 'min-h-11 rounded-lg bg-[#ffff00] px-4 text-sm font-semibold text-black hover:bg-yellow-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-yellow-200 disabled:opacity-50';
const format = (date: string) => date.split('-').reverse().join('/');
type Review = { plan: PlayPlan; preview: PlayPreview; snapshot: string };
type Notice = { ok: boolean; message: string };

export default function PlaySchedule({ today, plays }: { today: string; plays: PlayOption[] | null }) {
  const router = useRouter();
  const [selected, setSelected] = useState('');
  const [follow, setFollow] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const current = plays?.find(p => String(p.id) === selected);
  const snapshot = JSON.stringify([current, today]);
  const reviewed = review?.snapshot === snapshot ? review : null;

  function invalidate() {
    setNotice(null);
    setReview(null);
  }

  function submit(plan: PlayPlan, preview?: PlayPreview) {
    if (busy.current || pending || !current?.available) return;
    busy.current = true;
    setNotice(null);
    start(async () => {
      try {
        const answer = await schedulePlay(preview ? { ...plan, op: 'apply', token: preview.token }
          : { ...plan, op: 'preview' });
        if (!answer) throw new Error();
        if (!preview) {
          setReview({ plan, preview: answer, snapshot });
          return;
        }
        setReview(null);
        setSelected('');
        setFollow(false);
        setNotice({ ok: true, message: 'Reparto confirmado · ' + answer.count + (answer.count === 1 ? ' tarea.' : ' tareas.') });
        router.refresh();
      } catch {
        setReview(null);
        setNotice({ ok: false, message: preview
          ? 'No pudimos verificar el reparto. Revisa la agenda actualizada antes de preparar otro.'
          : 'No pudimos preparar el reparto. Revisa la vigencia, los días disponibles y el máximo diario.' });
        if (preview) router.refresh();
      } finally {
        busy.current = false;
      }
    });
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Enter in any input can only request a preview. Applying needs a distinct click.
    if (!current?.available || reviewed) return;
    const form = new FormData(event.currentTarget);
    submit({ play: current.id, day: String(form.get('day')), perDay: Number(form.get('perDay')),
      follow, delay: follow && form.get('delay') ? Number(form.get('delay')) : null });
  }

  return (
    <details className="min-w-0 rounded-2xl border border-[#2A2A38] bg-[#121218] px-4">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold text-yellow-200">Programar Jugada de VIVO</summary>
      <div className="space-y-3 pb-4">
        <p className="text-sm text-zinc-300">Distribuye las gestiones pendientes entre días. Cada cliente conserva su asesor. Los días son sugeridos y los mensajes los envía el asesor.</p>
        {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-emerald-200' : 'text-amber-200'}>{notice.message}</p>}
        {!plays ? <p role="alert" className="text-amber-200">No pudimos consultar las Jugadas. Pulsa «Actualizar» para volver a intentar.</p>
          : !plays.length ? <p role="status" className="text-zinc-300">No hay Jugadas activas disponibles.</p>
          : <form onSubmit={prepare} onChange={invalidate} method="post" className="space-y-3" aria-busy={pending}>
            <fieldset className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-4" disabled={pending}>
              <label className="min-w-0 md:col-span-2">Jugada
                <select name="play" required className={input} value={current ? selected : ''} onChange={e => setSelected(e.target.value)}>
                  <option value="">Selecciona una Jugada activa</option>
                  {plays.map(p => <option key={p.id} value={p.id}>{p.name} · {p.available} por programar</option>)}
                </select>
              </label>
              <label className="min-w-0">Primer día
                <input name="day" type="date" className={input} required defaultValue={today} min={today} max={current?.ends ?? undefined} />
              </label>
              <label className="min-w-0">Máximo por asesor y día
                <input name="perDay" className={input} type="number" inputMode="numeric" required min={1} max={500} step={1} />
              </label>
              {current && <p className="text-xs text-zinc-300 md:col-span-2 xl:col-span-4">
                {current.available} por programar · {current.planned} ya programadas{current.ends && ' · Hasta el ' + format(current.ends)}
              </p>}
              <label className="flex min-h-11 items-center gap-2 md:col-span-2">
                <input type="checkbox" name="follow" checked={follow} onChange={e => setFollow(e.target.checked)}
                  className="size-5 accent-yellow-300" />Permitir seguimiento
              </label>
              {follow && <label className="min-w-0 md:col-span-2">Días sugeridos
                <input name="delay" className={input} type="number" inputMode="numeric" min={1} max={365} step={1} placeholder="Opcional" />
                <span className="mt-1 block text-xs text-zinc-400">Desde el lanzamiento. El asesor decide si programa según la respuesta del cliente.</span>
              </label>}
            </fieldset>
            {review && !reviewed && <p role="alert" className="text-amber-200">La selección cambió. Vuelve a revisar el reparto.</p>}
            {reviewed ? <section className="space-y-3 rounded-xl bg-zinc-950 p-3" aria-label="Vista previa del reparto">
              <h3 role="status" className="font-semibold">Vista previa · {reviewed.preview.count} por programar</h3>
              <ul className="max-h-56 divide-y divide-zinc-800 overflow-auto" tabIndex={0} aria-label="Gestiones por día">
                {reviewed.preview.days.map(row => <li key={row.day} className="flex flex-wrap justify-between gap-2 py-2">
                  <time dateTime={row.day}>{format(row.day)}</time>
                  <span>{row.people} {row.people === 1 ? 'gestión' : 'gestiones'}</span>
                </li>)}
              </ul>
              <p className="text-xs text-zinc-300">Al confirmar aparecerán las tareas en la agenda de cada asesor.</p>
              <button type="button" className={primary} disabled={pending}
                onClick={() => submit(reviewed.plan, reviewed.preview)}>{pending ? 'Confirmando…' : 'Confirmar reparto'}</button>
            </section> : <button type="submit" className={primary} disabled={pending || !current?.available}>
              {pending ? 'Actualizando…' : 'Ver reparto'}
            </button>}
          </form>}
      </div>
    </details>
  );
}
