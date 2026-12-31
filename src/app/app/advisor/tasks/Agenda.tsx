'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useContext, useEffect, useRef, useState, useTransition } from 'react';
import { GoalsVisibility } from '../GoalsVisibility';
import { saveDailyTask } from '@/app/app/daily-task-actions';
import type { AgendaData, Task } from '@/lib/daily-tasks/model';
import { agendaHref } from '@/lib/daily-tasks/navigation';
import { withAdvisorReturnTo } from '@/lib/advisor-navigation';

const path = '/app/advisor/tasks';
const brandNames = { vivo: 'VIVO Fritos', muerdeme: 'Muérdeme' };
const kindNames = { followup: 'Seguimiento', quote: 'Cotización', other: 'General' };
const viewNames = { today: 'Hoy', week: 'Semana', period: 'Período' };
const dayFormat = new Intl.DateTimeFormat('es-VE', {
  timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
});
// The server provides Caracas civil dates. Do not shift them into the device's timezone.
const label = (day: string) => dayFormat.format(new Date(day + 'T12:00:00Z'));
const card = 'rounded-2xl border border-[#262D3B] bg-[#12151D]';
const control = 'min-h-11 rounded-xl border border-[#343C4E] bg-[#12151D] px-3 text-sm text-[#F5F7FB]';
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F0D000]';

function DateRange({ from, until, brand }: Pick<AgendaData, 'from' | 'until'> & { brand: string }) {
  const [error, setError] = useState(false);
  return (
    <form action={path} method="get" onSubmit={event => {
      const fields = new FormData(event.currentTarget);
      const distance = Date.parse(String(fields.get('until'))) - Date.parse(String(fields.get('from')));
      if (!Number.isFinite(distance) || distance < 0 || distance >= 93 * 86400000) {
        event.preventDefault();
        setError(true);
      }
    }} className="space-y-2">
      <input type="hidden" name="view" value="period" />
      {brand && <input type="hidden" name="brand" value={brand} />}
      <div className="flex flex-wrap items-end gap-2">
        {([['from', 'Desde', from], ['until', 'Hasta', until]] as const).map(([name, title, value]) =>
          <label key={name} className="min-w-0 flex-1 basis-36 text-xs text-[#B2BDCF]">
            {title}
            <input type="date" required name={name} defaultValue={value} onChange={() => setError(false)}
              className={control + ' mt-1 block w-full min-w-0 [color-scheme:dark] ' + focus} />
          </label>)}
        <button className={control + ' grow font-semibold text-[#F7DA66] ' + focus} type="submit">Ver período</button>
      </div>
      {error && <p role="alert" className="text-sm text-amber-200">Elige fechas en orden y un máximo de 93 días.</p>}
    </form>
  );
}

function byDate(a: Task, b: Task) {
  return a.day.localeCompare(b.day) || a.title.localeCompare(b.title, 'es') || a.id.localeCompare(b.id);
}

function organize(data: AgendaData, brand: string) {
  const { today, from, until } = data;
  const inside = (date: string) => from <= date && date <= until;
  const all = data.tasks.filter(t => !brand || t.brand === brand);
  const assigned = all.filter(t => inside(t.day));
  const scheduled = assigned.filter(t => t.status !== 'withdrawn');
  const pending = scheduled.filter(t => t.status === 'open').sort(byDate);
  const previous = all.filter(t => t.status === 'open' && t.day < from).sort(byDate);
  const next = all.filter(t => t.status === 'open' && t.day > until).sort(byDate);
  const finished = all.filter(t => t.status === 'done' && t.doneDay && inside(t.doneDay));
  const history = all.filter(t => t.status === 'done' && (inside(t.day) || (t.doneDay && inside(t.doneDay))))
    .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || byDate(a, b));
  const withdrawn = assigned.filter(t => t.status === 'withdrawn').sort(byDate);
  const target = scheduled.length;
  const done = target - pending.length;
  const early = finished.filter(t => t.doneDay && t.doneDay < t.day).length;
  const resumed = finished.filter(t => t.doneDay && t.doneDay > t.day).length;
  // A week starts Monday, but today's actionable cards come first.
  const ordered = pending.filter(t => t.day === today).concat(pending.filter(t => t.day !== today));
  return { target, done, previous, next, pending: ordered, history, withdrawn, early, resumed, finished: finished.length };
}

export default function Agenda({ data, initialBrand = '' }: { data: AgendaData; initialBrand?: string }) {
  const showGoals = useContext(GoalsVisibility);
  const router = useRouter();
  const [brand, setBrand] = useState(initialBrand);
  const returnTo = agendaHref(data, brand);
  const [busy, start] = useTransition();
  const [saving, setSaving] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const lock = useRef(false);
  const requests = useRef(new Map<string, string>());
  const { today, from, until, view } = data;
  const agenda = organize(data, brand);
  const { done, target, pending } = agenda;
  const percent = target ? Math.floor(100 * done / target) : 0;
  const rangeLabel = view === 'today' ? 'hoy' : view === 'week' ? 'esta semana' : 'en el período';

  useEffect(() => {
    let timer: number;
    function refresh() {
      if (document.hidden || !navigator.onLine || lock.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => start(() => router.refresh()), 150);
    }
    // Caracas civil midnight. No continuous polling.
    const remaining = Date.parse(today + 'T00:00:00-04:00') + 86400000 - Date.now();
    const midnight = window.setTimeout(refresh, Math.max(1000, remaining + 500));
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(midnight);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [router, today]);

  function complete(task: Task) {
    if (busy || lock.current || task.outreach || task.playStep || task.status !== 'open') return;
    if (!navigator.onLine) {
      setNotice({ ok: false, message: 'Sin conexión. Reconéctate y actualiza tus tareas antes de reintentar.' });
      return;
    }
    lock.current = true;
    setSaving(task.id);
    setNotice(null);
    start(async () => {
      try {
        const key = task.id + ':' + task.version;
        const requestId = requests.current.get(key) ?? crypto.randomUUID();
        requests.current.set(key, requestId);
        const result = await saveDailyTask({ op: 'complete', requestId, id: task.id, version: task.version });
        setNotice(result);
        router.refresh();
      } catch {
        setNotice({ ok: false, message: 'No se pudo confirmar el resultado. Actualiza antes de volver a intentarlo.' });
      } finally {
        lock.current = false;
        setSaving('');
      }
    });
  }

  function list(tasks: Task[]) {
    return <ul className="divide-y divide-[#262D3B]">
      {tasks.map(task => (
        <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3">
          <div className="min-w-0 flex-1 basis-48 space-y-1 [overflow-wrap:anywhere]">
            <p className="text-xs text-[#B2BDCF]">
              <span className={task.brand === 'vivo' ? 'text-[#F7DA66]' : 'text-orange-300'}>
                {brandNames[task.brand]}
              </span> · {task.playStep && task.playStep !== 'follow_up' ? 'Jugada' : kindNames[task.kind]}
            </p>
            <h3 className="text-sm font-semibold leading-5">{task.title}</h3>
            <p className="text-xs text-[#B2BDCF]">Prevista para {task.day === today ? 'hoy' : label(task.day)}</p>
            {task.originalDay !== task.day &&
              <p className="text-xs text-[#B2BDCF]">Fecha original · {label(task.originalDay)}</p>}
            {task.status === 'done' && task.doneDay &&
              <p className="text-xs font-medium text-emerald-300">Realizada · {label(task.doneDay)}</p>}
            {task.status === 'withdrawn' && <p className="text-xs text-zinc-300">Retirada</p>}
          </div>
          {task.status === 'open' && task.outreach && (
            <Link prefetch={false} className={control + ' flex items-center text-yellow-200 ' + focus}
              href={withAdvisorReturnTo('/app/advisor/plays?play=' + task.outreach.play + '&focusMember=' + task.outreach.member, returnTo)}>
              {task.outreach.step === 'contact' ? 'Abrir saludo' : task.outreach.step === 'follow_up' ? 'Abrir seguimiento' : 'Abrir gestión'} →
            </Link>
          )}
          {task.status === 'open' && !task.outreach && task.playStep &&
            <span className="text-xs text-amber-200">Gestión en pausa · Actualiza la agenda</span>}
          {task.status === 'open' && !task.outreach && !task.playStep &&
            <button type="button" disabled={busy || !!saving} onClick={() => complete(task)}
              aria-label={'Marcar realizada · ' + task.title + ' · ' + brandNames[task.brand] + ' · ' + label(task.day)}
              className={'min-h-11 grow rounded-xl border border-[#786C23] bg-[#302C14] px-3 py-2 text-xs font-semibold text-[#FFE96E] hover:bg-[#443D16] sm:grow-0 ' + focus}>
              {saving === task.id ? 'Guardando…' : 'Marcar realizada'}
            </button>}
        </li>
      ))}
    </ul>;
  }

  return <div className="space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Tareas</h1>
        <p className="mt-1 text-xs text-[#B2BDCF]">{from === until ? label(from) : label(from) + ' – ' + label(until)}</p>
      </div>
      {showGoals && <Link href={withAdvisorReturnTo('/app/advisor/commissions', returnTo)} prefetch={false} className={control + ' flex items-center ' + focus}>Ver Metas</Link>}
      <button type="button" className={control + ' ' + focus} disabled={busy}
        onClick={() => start(() => router.refresh())}>Actualizar</button>
      <select aria-label="Filtrar por marca" value={brand} onChange={e => setBrand(e.target.value)}
        className={control + ' max-w-full ' + focus}>
        <option value="">Ambas marcas</option>
        <option value="vivo">VIVO Fritos</option>
        <option value="muerdeme">Muérdeme</option>
      </select>
    </header>
    <nav aria-label="Vista de tareas" className="grid grid-cols-3 gap-1 rounded-2xl bg-[#171B24] p-1 text-sm font-semibold">
      {(['today', 'week', 'period'] as const).map(v =>
        <Link key={v} href={path + '?view=' + v + (brand ? '&brand=' + brand : '')} prefetch={false}
          aria-current={v === view ? 'page' : undefined}
          className={'flex min-h-11 items-center justify-center rounded-xl ' + focus +
            (v === view ? ' bg-[#F0D000] text-[#12151D]' : ' text-[#C4CCDC] hover:bg-[#262D3B]')}>
          {viewNames[v]}
        </Link>)}
    </nav>
    {view === 'period' && <DateRange key={from + until} from={from} until={until} brand={brand} />}
    <section className={card + ' space-y-3 p-4 tabular-nums'} aria-label="Progreso de tareas">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-[#C4CCDC]">
          {view === 'today' ? 'Tareas de hoy' : 'Tareas previstas ' + rangeLabel}
        </h2>
        {!!target && <span className="font-semibold text-[#F7DA66]">{percent} %</span>}
      </div>
      <p className="text-xl font-semibold tracking-tight">
        {target ? done + ' de ' + target + (target === 1 ? ' completada' : ' completadas') : 'Sin tareas activas'}
      </p>
      {target > 0 && <progress aria-label="Progreso de tareas" className="block h-2 w-full overflow-hidden rounded-full accent-[#F0D000]" value={done} max={target} />}
      {target > 0 && done === target &&
        <p className="text-sm text-emerald-300">¡Completaste todas las tareas previstas!</p>}
      <div className="border-t border-[#2B3242] pt-3">
        <p className="text-sm font-medium">Realizadas {rangeLabel} · {agenda.finished}</p>
        <p className="mt-1 text-xs leading-5 text-[#B2BDCF]">
          {agenda.early} {agenda.early === 1 ? 'adelantada' : 'adelantadas'} · {agenda.resumed} {agenda.resumed === 1 ? 'retomada' : 'retomadas'} · {pending.length} por hacer {rangeLabel}
        </p>
      </div>
    </section>
    <p className="px-1 text-xs leading-5 text-[#B2BDCF]">
      Puedes adelantar o retomar tareas. Márcalas solo cuando las hayas realizado.
    </p>
    {(notice || busy) && <div role={notice && !notice.ok ? 'alert' : 'status'}
      className={card + ' sticky top-[calc(env(safe-area-inset-top)+4.5rem)] z-10 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm shadow-lg'}>
      <p>{busy ? 'Actualizando tus tareas…' : notice?.message}</p>
    </div>}
    <details key={view + from + until + brand} open aria-busy={busy} className={card}>
      <summary className={'min-h-11 cursor-pointer rounded-xl px-3 py-3 text-sm font-semibold ' + focus}>
        Pendientes · {pending.length}
      </summary>
      {pending.length ? list(pending) :
        <p className="p-3 text-sm text-[#B2BDCF]">No hay tareas pendientes para estas fechas.</p>}
    </details>
    {([
      ['Días anteriores', agenda.previous],
      ['Próximos días', agenda.next],
      ['Historial de tareas realizadas', agenda.history],
      ['Retiradas', agenda.withdrawn],
    ] as const).map(([title, items]) => items.length > 0 &&
      <details key={title} className={card}>
        <summary className={'min-h-11 cursor-pointer rounded-xl px-3 py-3 text-sm font-semibold ' + focus}>
          {title} · {items.length}
        </summary>
        {list(items)}
      </details>)}
  </div>;
}
