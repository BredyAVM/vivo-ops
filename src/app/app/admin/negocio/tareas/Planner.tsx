'use client';

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { saveDailyTask } from '@/app/app/daily-task-actions';
import type { AgendaData, Task, TaskChange } from '@/lib/daily-tasks/model';

const input = 'mt-1.5 block w-full min-w-0 min-h-11 rounded-lg border border-[#343440] bg-[#0B0B10] px-3 text-base text-zinc-100 [color-scheme:dark] focus-visible:outline-2 focus-visible:outline-yellow-300 disabled:opacity-60 sm:text-sm';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-zinc-700 px-3 text-sm font-medium text-zinc-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-yellow-300 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#ffff00] px-4 text-sm font-semibold text-black hover:bg-yellow-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-yellow-200 disabled:opacity-50';
const panel = 'min-w-0 rounded-2xl border border-[#2A2A38] bg-[#121218] p-4';
const brands = { vivo: 'VIVO Fritos', muerdeme: 'Muérdeme' };
const types = { followup: 'Seguimiento', quote: 'Cotización', other: 'Otra' };
const statuses = { open: 'Pendiente', done: 'Completada', withdrawn: 'Retirada' };
const dayMs = 86_400_000;
const dayLabel = new Intl.DateTimeFormat('es-VE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const format = (iso: string) => dayLabel.format(Date.parse(iso));
const plus = (iso: string, offset: number) => new Date(Date.parse(iso) + offset * dayMs).toISOString().slice(0, 10);
const range = (from: string, until: string) => Array.from({ length: 1 + (Date.parse(until) - Date.parse(from)) / dayMs }, (_, i) => plus(from, i));
type Filter = 'period' | 'open' | 'done' | 'withdrawn' | 'outside';
type Edit = { task: Task; op: 'move' | 'withdraw' };
type Notice = { ok: boolean; message: string };
type Payload = {
  [K in 'create' | 'move' | 'withdraw']: Omit<Extract<TaskChange, {op: K}>, 'requestId'>
}['create' | 'move' | 'withdraw'];

// Store only a digest and a random id in the current tab, never the task text.
async function pendingKey(actor: string, payload: string) {
  if (typeof window === 'undefined' || !crypto.subtle) return '';
  const bytes = new TextEncoder().encode(actor + ':' + payload);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'vivo.task.retry.' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

export default function Planner({ data, actor, children }: { data: AgendaData; actor: string; children?: React.ReactNode }) {
  const { advisors, tasks, today, from, until } = data;
  const router = useRouter();
  const [advisor, setAdvisor] = useState('');
  const [day, setDay] = useState(today);
  const [member, setMember] = useState('');
  const [date, setDate] = useState('');
  const [filter, setFilter] = useState<Filter>('period');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, transition] = useTransition();
  const busy = useRef(false);
  // Conservar el identificador ante una respuesta interrumpida aunque se cambie de formulario.
  const retries = useRef(new Map<string, string>());
  const titleRef = useRef<HTMLInputElement>(null);
  const limit = plus(today, 365);
  const days = range(from, until);
  const names = new Map(advisors.map(a => [a.id, a.name]));
  for (const t of tasks) if (!names.has(t.advisor)) names.set(t.advisor, 'Asesor inactivo');
  const inPeriod = (d: string) => d >= from && d <= until;
  const load = new Map<string, number>();
  let outside = 0;
  for (const t of tasks) {
    if (t.status !== 'open') continue;
    if (!inPeriod(t.day)) outside++;
    const key = t.advisor + '/' + t.day;
    load.set(key, (load.get(key) ?? 0) + 1);
  }
  const matches = tasks.filter(t => {
    if (member && t.advisor !== member) return false;
    if (filter === 'outside') return t.status === 'open' && !inPeriod(t.day);
    if (filter === 'done') return t.status === 'done' && t.doneDay && inPeriod(t.doneDay);
    return inPeriod(t.day) && (!date || date === t.day) && (filter === 'period' || t.status === filter);
  }).sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title, 'es'));
  const active = edit && tasks.find(t => t.id === edit.task.id);
  const stale = edit && (!active || active.version !== edit.task.version || active.status !== 'open');

  function showTasks(nextFilter: Filter, nextMember = '', nextDay = '') {
    setFilter(nextFilter);
    setMember(nextMember);
    setDate(nextDay);
    setEdit(null);
  }

  function save(payload: Payload, onSuccess: () => void) {
    if (busy.current || pending) return;
    busy.current = true;
    setNotice(null);
    const key = JSON.stringify(payload);
    transition(async () => {
      try {
        const storageKey = payload.op === 'create' ? await pendingKey(actor, key) : '';
        let saved: string | null = null;
        try { if (storageKey) saved = sessionStorage.getItem(storageKey); } catch { /* storage unavailable */ }
        const requestId = retries.current.get(key) ?? saved ?? crypto.randomUUID();
        retries.current.set(key, requestId);
        try { if (storageKey) sessionStorage.setItem(storageKey, requestId); } catch { /* in-memory retry */ }
        const result = await saveDailyTask({ ...payload, requestId });
        setNotice(result);
        if (result.ok) {
          retries.current.delete(key);
          try { if (storageKey) sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
          onSuccess();
        }
        router.refresh();
      } catch {
        setNotice({ ok: false, message: 'No se pudo confirmar el cambio. Reintenta con los mismos datos.' });
      } finally {
        busy.current = false;
      }
    });
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const title = String(values.get('title') || '').trim();
    if (!title) return setNotice({ ok: false, message: 'Escribe una tarea.' });
    save({ op: 'create', advisor, day, title, brand: values.get('brand') as Task['brand'], kind: values.get('kind') as Task['kind'] }, () => {
      if (titleRef.current) titleRef.current.value = '';
      showTasks(inPeriod(day) ? 'open' : 'outside', advisor, inPeriod(day) ? day : '');
    });
  }

  function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || stale) return;
    const values = new FormData(event.currentTarget);
    const reason = String(values.get('reason') || '').trim();
    const next = String(values.get('newDay') || '');
    if (reason.length < 3) return setNotice({ ok: false, message: 'Escribe el motivo del cambio.' });
    if (edit.op === 'move' && next === edit.task.day) return setNotice({ ok: false, message: 'Selecciona un día diferente.' });
    const target = { id: edit.task.id, version: edit.task.version, reason };
    save(edit.op === 'move' ? { ...target, op: 'move', day: next } : { ...target, op: 'withdraw' }, () => {
      setEdit(null);
      if (next) showTasks(inPeriod(next) ? 'open' : 'outside', edit.task.advisor, inPeriod(next) ? next : '');
    });
  }

  function period(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const start = String(values.get('from'));
    const end = String(values.get('until'));
    if (start > end || Date.parse(end) - Date.parse(start) > 92 * dayMs) {
      return setNotice({ ok: false, message: 'Elige un período de 1 a 93 días.' });
    }
    showTasks('period');
    setNotice(null);
    router.push('/app/admin/negocio/tareas?view=period&from=' + start + '&until=' + end);
  }

  return (
    <div className="min-w-0 space-y-4 text-sm text-zinc-100">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Tareas</h1>
          <p className="mt-1 text-sm text-zinc-400">Organiza el trabajo de los asesores. Pueden adelantar o retomar tareas otro día.</p>
        </div>
        <button type="button" className={button} onClick={() => router.refresh()} disabled={pending}>Actualizar</button>
      </header>
      {children}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={'sticky top-16 z-10 rounded-xl p-3 ' + (notice.ok ? 'bg-emerald-950 text-emerald-200' : 'bg-rose-950 text-rose-200')}>{notice.message}</p>}
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[21rem_minmax(0,1fr)]">
        <section className={panel} aria-labelledby="new-task">
          <h2 id="new-task" className="font-semibold">Nueva tarea</h2>
          {!advisors.length && <p role="status" className="mt-2 text-amber-200">No hay asesores activos para asignar.</p>}
          <form method="post" onSubmit={create}>
            <fieldset disabled={pending || !advisors.length} className="mt-4 min-w-0 space-y-3">
              <label className="block">Asesor
                <select required name="advisor" value={advisor} className={input} onChange={e => setAdvisor(e.target.value)}>
                  <option value="">Selecciona asesor</option>
                  {advisors.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="min-w-0">Marca
                  <select name="brand" className={input}>{Object.entries(brands).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
                </label>
                <label className="min-w-0">Tipo
                  <select name="kind" className={input}>{Object.entries(types).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
                </label>
              </div>
              <label className="block">Título
                <input name="title" ref={titleRef} required maxLength={100} autoComplete="off" className={input} placeholder="Revisar cotizaciones pendientes" aria-describedby="privacy-note"/>
              </label>
              <p id="privacy-note" className="text-xs text-zinc-400">Sin nombres de clientes, teléfonos ni datos de pago. Evita correos y enlaces.</p>
              <label className="block">Día sugerido
                <input type="date" name="day" min={today} max={limit} value={day} onChange={e => setDay(e.target.value)} required className={input}/>
              </label>
              {advisor && day && <p className="text-xs text-zinc-300">Pendientes ese día en ambas marcas · <strong className="text-yellow-200">{load.get(advisor + '/' + day) ?? 0}</strong></p>}
              <button type="submit" className={primary + ' w-full'}>{pending ? 'Guardando…' : 'Asignar tarea'}</button>
            </fieldset>
          </form>
        </section>

        <section aria-labelledby="workload" className={panel}>
          <h2 id="workload" className="font-semibold">Pendientes por asesor</h2>
          <p className="mt-1 text-xs text-zinc-400">Ambas marcas · {format(from)} – {format(until)} · Hora de Maracaibo</p>
          <form key={from+until} onSubmit={period} className="my-4 flex flex-wrap items-end gap-2">
            <label className="min-w-0 grow basis-36 text-xs">Desde<input type="date" name="from" defaultValue={from} required className={input}/></label>
            <label className="min-w-0 grow basis-36 text-xs">Hasta<input type="date" name="until" defaultValue={until} required className={input}/></label>
            <button className={button} type="submit" disabled={pending}>Ver período</button>
            <button className={button} type="button" disabled={pending} onClick={() => { showTasks('period'); setNotice(null); router.push('/app/admin/negocio/tareas?view=today'); }}>Hoy</button>
            <button className={button} type="button" disabled={pending} onClick={() => { showTasks('period'); setNotice(null); router.push('/app/admin/negocio/tareas?view=week'); }}>Esta semana</button>
          </form>
          {names.size > 0 && <div className="overflow-x-auto rounded-xl border border-zinc-800">
            <table className="w-full text-center text-xs tabular-nums">
              <caption className="sr-only">Tareas pendientes por día sugerido y asesor</caption>
              <thead className="text-zinc-400"><tr>
                <th scope="col" className="sticky left-0 bg-[#191920] px-3 text-left font-medium">Asesor</th>
                {days.map(d => <th scope="col" key={d} className={'min-w-16 whitespace-nowrap p-2 font-medium ' + (d === today ? 'text-yellow-200' : '')}>{format(d)}</th>)}
              </tr></thead>
              <tbody>{Array.from(names, ([id, name]) => (
                <tr key={id} className="border-t border-zinc-800">
                  <th scope="row" className="sticky left-0 bg-[#191920] px-3 text-left font-medium"><span className="block w-24 break-words py-2 sm:w-36">{name}</span></th>
                  {days.map(d => {
                    const count = load.get(id + '/' + d) ?? 0;
                    const selected = member === id && date === d;
                    return <td key={d}>
                      <button type="button" disabled={pending} aria-label={name + ' · ' + format(d) + ' · ' + count + ' pendientes'} aria-pressed={selected} onClick={() => showTasks('open', id, d)}
                        className={'min-h-11 w-full rounded-md font-semibold hover:bg-yellow-200/20 focus-visible:outline-2 focus-visible:outline-yellow-300 ' + (selected ? 'bg-yellow-300/20 text-yellow-200' : count ? 'bg-white/5 text-zinc-100' : 'text-zinc-500')}>{count}</button>
                    </td>;
                  })}
                </tr>
              ))}</tbody>
            </table>
          </div>}
          <p className="mt-3 text-xs text-zinc-400">Selecciona una cifra para ver las tareas de ese día.</p>
          {outside > 0 && <button type="button" className="mt-2 min-h-11 text-sm text-yellow-200 underline underline-offset-4" onClick={() => showTasks('outside')} disabled={pending}>Ver pendientes fuera del período ({outside})</button>}
        </section>
      </div>

      <section className={panel} aria-labelledby="task-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="task-list" className="font-semibold">Detalle de tareas · {matches.length}{date ? ' · '+format(date) : ''}</h2>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <select aria-label="Filtrar por asesor" className={input + ' sm:w-auto sm:max-w-56'} value={member} disabled={pending} onChange={e => showTasks(filter, e.target.value, date)}>
              <option value="">Todos los asesores</option>
              {Array.from(names, ([id,name]) => <option value={id} key={id}>{name}</option>)}
            </select>
            <select aria-label="Filtrar tareas" className={input+' sm:w-auto'} value={filter} disabled={pending} onChange={e => showTasks(e.target.value as Filter, member)}>
              <option value="period">Todas las programadas</option>
              <option value="open">Pendientes del período</option>
              <option value="done">Realizadas en el período</option>
              <option value="withdrawn">Retiradas del período</option>
              <option value="outside">Pendientes fuera del período</option>
            </select>
            {(date || member || filter !== 'period') && <button type="button" className={button + ' mt-1.5'} disabled={pending} onClick={() => showTasks('period')}>Limpiar filtros</button>}
          </div>
        </div>
        {!matches.length && <p className="my-5 text-sm text-zinc-400">No hay tareas para esta selección.</p>}
        <ul className="mt-3 divide-y divide-zinc-800">
          {matches.map(t => (
            <li key={t.id} className="space-y-3 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="text-xs text-zinc-400">{names.get(t.advisor)} · {brands[t.brand]} · {t.playStep && t.playStep !== 'follow_up' ? 'Jugada' : types[t.kind]}</p>
                  <p className="my-1 break-words font-medium">{t.title}</p>
                  <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-300">
                    <span className={t.status === 'done' ? 'text-emerald-300' : t.status === 'open' ? 'text-yellow-200' : 'text-zinc-400'}>{statuses[t.status]}</span>
                    <span>Sugerida {format(t.day)}</span>
                    {t.originalDay !== t.day && <span>Original {format(t.originalDay)}</span>}
                    {t.doneDay && <span>Realizada {format(t.doneDay)}</span>}
                  </p>
                  {t.reason && <p className="mt-2 break-words text-xs text-zinc-400">Motivo · {t.reason}</p>}
                </div>
                {t.status === 'open' && <div className="flex flex-wrap gap-2">
                  <button className={button} type="button" disabled={pending} onClick={() => setEdit({ task:t, op:'move' })}>Reprogramar</button>
                  <button className={button + ' text-rose-200'} type="button" disabled={pending} onClick={() => setEdit({ task:t, op:'withdraw' })}>Retirar</button>
                </div>}
              </div>
              {edit?.task.id === t.id && <form key={edit.op} method="post" onSubmit={change} className="rounded-xl bg-zinc-950 p-3">
                {stale ? <p role="alert" className="text-amber-200">Esta tarea cambió. Vuelve a seleccionarla.</p> :
                  <fieldset className="flex min-w-0 flex-wrap items-end gap-2" disabled={pending}>
                    {edit.op === 'move' && <label className="min-w-0 text-xs">Nuevo día<input type="date" name="newDay" className={input} min={today} max={limit} defaultValue={t.day < today ? today : t.day} required/></label>}
                    <label className="min-w-0 flex-auto text-xs">Motivo<input name="reason" required minLength={3} maxLength={160} autoComplete="off" className={input} placeholder="Sin datos personales"/></label>
                    <button type="submit" className={primary}>{edit.op === 'move' ? 'Guardar cambio' : 'Confirmar retiro'}</button>
                  </fieldset>}
                <button type="button" className="mt-1 min-h-11 px-1 text-xs text-zinc-300 underline" onClick={() => setEdit(null)} disabled={pending}>Cancelar</button>
              </form>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
