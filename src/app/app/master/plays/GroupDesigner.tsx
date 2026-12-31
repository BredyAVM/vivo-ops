'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from '@/components/navigation/ContextLink';
import { catalogMatches, type Brand, type GroupDraft, type GroupHeader, type GroupPlan } from '@/lib/crm/play-group-plan';
import type { PlayBenefit } from './MasterPlaysClient';
import { groupDraftAction, type SavePlayDraftInput, type ReleaseWindow, type ReleaseBudget, type ScheduleDay, type ScheduleLoad } from './actions';
import PlayGroupPanel from './PlayGroupPanel';
import PlayEffectivenessPanel from './PlayEffectivenessPanel';
import type { ReviewSummary } from '@/lib/crm/play-group-review';

const card = 'space-y-3 rounded-2xl border border-[#30303B] bg-[#121218] p-4';
const button = 'min-h-11 rounded-lg border border-[#40404D] px-3 text-xs hover:border-yellow-300 disabled:opacity-40';
const primary = button + ' bg-[#FFFF00] text-black font-semibold';
const field = 'min-h-11 min-w-0 rounded-lg border border-[#40404D] bg-[#0B0B0D] px-3 text-sm';

function usd(cents:number) { return 'USD ' + (cents/100).toFixed(2); }

type CalendarRow = { key:number; day:string; limit:string };
const caracasDate = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit'});
function currentDay() {
  const parts = Object.fromEntries(caracasDate.formatToParts(new Date()).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}
const civilDay = new Intl.DateTimeFormat('es-VE',{timeZone:'UTC',weekday:'long',day:'numeric',month:'long',year:'numeric'});
function dateTitle(day:string) {
  return civilDay.format(new Date(day + 'T12:00:00Z'));
}

function checkDays(rows:CalendarRow[],start:string,end:string): {days:ScheduleDay[]; issue?:string} {
  const days:ScheduleDay[] = [];
  const seen = new Set<string>();
  for (const {day,limit} of rows) {
    const stamp = Date.parse(day + 'T00:00:00Z');
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==day || day<start || day>end)
      return {days:[],issue:'Elige fechas vigentes dentro del intervalo de la Jugada.'};
    if (seen.has(day)) return {days:[],issue:'La fecha del ' + dateTitle(day) + ' se repite. Deja una sola fila por día.'};
    seen.add(day);
    if (!/^\d+$/.test(limit) || Number(limit)<1 || Number(limit)>500)
      return {days:[],issue:'Indica un cupo entero de 1 a 500 tareas por asesor para cada fecha.'};
    days.push({day,max:Number(limit)});
  }
  return {days:days.sort((a,b)=>a.day.localeCompare(b.day))};
}

function LoadPreview({rows,days}:{rows:ScheduleLoad[];days:ScheduleDay[]}) {
  const grouped = new Map<string,ScheduleLoad[]>();
  for (const row of rows) {
    if (!grouped.has(row.day)) grouped.set(row.day,[]);
    grouped.get(row.day)?.push(row);
  }
  return <section aria-label="Carga prevista por asesor y día" className="w-full min-w-0 space-y-3 text-sm">
    <h4 className="font-semibold">Carga prevista en ambas marcas</h4>
    {days.map(({day})=>{
      const entries = grouped.get(day) ?? [];
      const total = entries.reduce((sum,row)=>sum+row.assigned,0);
      return <div key={day} className="rounded-xl bg-zinc-950 p-3">
        <h5 className="font-semibold text-yellow-200">{dateTitle(day)} · {total} {total===1?'nueva':'nuevas'}</h5>
        <ul className="mt-2 divide-y divide-zinc-800">
          {entries.map(row=><li key={row.advisor} className="grid min-w-0 items-center gap-1 py-2 sm:grid-cols-2">
            <span className="break-words">{row.label}</span>
            <dl className="grid grid-cols-3 gap-1 text-xs tabular-nums text-zinc-300">
              <div><dt>Previas</dt><dd>{row.used}</dd></div>
              <div><dt>Nuevas</dt><dd className="font-semibold text-white">+{row.assigned}</dd></div>
              <div><dt>Total / cupo</dt><dd>{row.used+row.assigned} / {row.max}</dd></div>
            </dl>
          </li>)}
        </ul>
      </div>;
    })}
  </section>;
}

function Release({id,data,start,end,special,customDays}:{id:string;data:ReviewSummary} & ReleaseWindow) {
  const [firstDay,select] = useState(start);
  const [limit,change] = useState('');
  const [rows,setRows] = useState<CalendarRow[]>([]);
  const [load,setLoad] = useState<ScheduleLoad[]>();
  const sequence = useRef(0);
  const [chosen,setChosen] = useState(false);
  const custom = !!(customDays && data.actions && chosen);
  const today = currentDay();
  const firstAllowed = start > today ? start : today;
  const lastAllowed = new Date(Date.parse(today+'T00:00:00Z')+365*86400000).toISOString().slice(0,10);
  const last = end < lastAllowed ? end : lastAllowed;
  const availableDays = 1 + (Date.parse(last)-Date.parse(firstAllowed))/86400000;
  const {days,issue} = checkDays(rows,firstAllowed,last);
  const day = custom ? days[0]?.day || '' : firstDay;
  const [follow,toggle] = useState(false);
  const [state,setState] = useState<'edit'|'preview'|'done'>('edit');
  const [budget,quote] = useState<ReleaseBudget>();
  const [error,fail] = useState('');
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const hasOffer = data.groups.some(g => g.kind === 'benefit' && g.count > 0);
  const label = data.brand === 'muerdeme' ? 'Muérdeme' : 'VIVO Fritos';
  const menu = special && data.brand === 'muerdeme';
  const dayLabel = day.split('-').reverse().join('/');
  const maximum = custom ? Math.max(...days.map(d=>d.max)) : data.actions ? Number(limit) : 1;
  const valid = day >= start && day <= end && Number.isInteger(maximum) && maximum >= 1 && maximum <= 500;
  function edit() { setState('edit'); quote(undefined); setLoad(undefined); fail(''); }
  function update(key:number, values:Partial<Pick<CalendarRow,'day'|'limit'>>) {
    edit();
    setRows(rows.map(r=>r.key===key?{...r,...values}:r));
  }
  async function schedule() {
    if (!valid || pending.current || state === 'done') return;
    const publish = state === 'preview';
    if (custom && (day < currentDay() || (publish && !load))) {
      edit(); fail('Vuelve a comprobar los días y la carga disponible.'); return;
    }
    if (publish && special && !budget) return;
    const cost = budget ? ' Empresa ' + usd(budget.companyCents) + ' de ' + usd(budget.limitCents) + ' disponibles.' : '';
    if (publish && !window.confirm('¿Publicar la versión ' + data.version + ' de ' + label + ' con ' + data.actions + ' tareas desde el ' + dayLabel + '?' + cost + ' El reparto quedará fijo.')) return;
    pending.current = true;
    setBusy(true);
    fail('');
    try {
      const r = await groupDraftAction({op:publish ? 'activate' : 'schedule',revision:{id,version:data.version},day,maximum,follow,
        ...(custom ? {days, ...(publish ? {expected:load} : {})} : {}),
        ...(publish && budget ? {expectedBudget:budget} : {})});
      if (!r.ok) { edit(); fail(r.message); return; }
      if (!('count' in r) || r.count !== data.actions || r.published !== publish) throw Error();
      if (custom && !publish) {
        const preview = r.days;
        if (!preview?.length || preview.reduce((sum,row)=>sum+row.assigned,0)!==r.count ||
            !days.every(d=>preview.some(row=>row.day===d.day))) {
          edit(); fail('No se pudo verificar la carga de todos los días. Comprueba la agenda otra vez.'); return;
        }
        setLoad(preview);
      }
      if (!publish && special && !r.budget) { fail('No se pudo verificar el presupuesto. Comprueba la agenda de nuevo.'); return; }
      quote(r.budget);
      setState(publish ? 'done' : 'preview');
    } catch {
      edit();
      fail('No llegó la confirmación. Antes de repetir, revisa la agenda y el estado de la Jugada.');
    } finally { pending.current = false; setBusy(false); }
  }
  if (state === 'done') return <p role="status" className="text-emerald-200">Distribución cerrada · {data.actions} tareas. No se enviaron mensajes.</p>;
  return <fieldset disabled={busy} aria-busy={busy} className="flex min-w-0 flex-wrap items-end gap-3 border-t border-zinc-700 pt-3">
    <legend className="text-sm font-semibold">{label} · Agenda por asesor</legend>
    {!!customDays && data.actions>0 && <label className="grid w-full min-w-0 gap-1">Distribución de tareas
      <select className={field} value={custom?'days':'auto'} onChange={e=>{
        edit();
        setChosen(e.target.value==='days');
        if (!rows.length) setRows([{key:++sequence.current,day:firstDay>=firstAllowed?firstDay:firstAllowed,limit}]);
      }}>
        <option value="auto">Días consecutivos</option>
        <option value="days">Elegir días y cupos</option>
      </select>
    </label>}
    {custom ? <div className="w-full min-w-0 space-y-3">
      <p className="text-xs text-zinc-300">Elige solo los días de reparto. El cupo de cada fecha es el máximo por asesor entre VIVO y Muérdeme. Las tareas se asignan en orden de fecha hasta agotar la lista.</p>
      {rows.map((row,index)=><div key={row.key} className="grid min-w-0 grid-cols-1 items-end gap-2 rounded-xl bg-zinc-950 p-2 min-[440px]:grid-cols-[minmax(0,1fr)_5rem] sm:grid-cols-[1fr_7rem_auto]">
        <label className="grid min-w-0 gap-1 text-xs">Día {index+1}
          <input type="date" required className={field+' w-full'} min={firstAllowed} max={last}
            value={row.day} onChange={e=>update(row.key,{day:e.target.value})}/>
        </label>
        <label className="grid min-w-0 gap-1 text-xs">Cupo <span className="sr-only">del día {index+1}</span>
          <input type="number" required inputMode="numeric" min={1} max={500} step={1} className={field+' w-full'}
            value={row.limit} onChange={e=>update(row.key,{limit:e.target.value})}/>
        </label>
        {rows.length>1 && <button type="button" className={button+' min-[440px]:col-span-2 sm:col-span-1'}
          aria-label={'Quitar día '+(index+1)} onClick={()=>{edit();setRows(rows.filter(r=>r.key!==row.key));}}>Quitar día</button>}
      </div>)}
      <button type="button" className={button} disabled={rows.length>=availableDays} onClick={()=>{
        edit();
        setRows([...rows,{key:++sequence.current,day:'',limit:''}]);
      }}>Añadir día</button>
      {issue && <p role="status" className="text-xs text-amber-200">{issue}</p>}
    </div> : <>
    <label className="grid min-w-0 gap-1">{data.actions ? 'Primer día' : 'Inicio de observación'}
      <input type="date" className={field} value={day} min={start} max={end} onChange={e => {edit();select(e.target.value);}} />
    </label>
    {!!data.actions && <label className="grid gap-1">Máximo de tareas por asesor y día
      <input type="number" min={1} max={500} step={1} value={limit} className={field} onChange={e => {edit();change(e.target.value);}} />
    </label>}
    </>}
    {menu && <p className="w-full text-xs">Contacto desde el miércoles de la tanda hasta el domingo a las 21 h, sin seguimiento. Canje desde el jueves de 17 a 21 h.</p>}
    {hasOffer && !menu && <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" checked={follow} onChange={e => {edit();toggle(e.target.checked);}} />
      Permitir seguimiento según la respuesta a la propuesta
    </label>}
    <p className="w-full text-xs text-zinc-300">Se descuenta la carga ya asignada en ambas marcas. El asesor puede adelantar tareas. El control conserva la atención habitual y queda fuera de la agenda.</p>
    {state === 'preview' && valid && <p role="status" className="w-full text-amber-200">{label} · {data.actions} tareas desde el {dayLabel}. Al confirmar se fija el reparto.</p>}
    {state === 'preview' && valid && custom && load && <LoadPreview rows={load} days={days} />}
    {state === 'preview' && valid && budget && <section aria-label="Presupuesto de la tanda" className="w-full space-y-1 rounded-xl bg-sky-950/40 p-3 text-sm">
      <h4 className="font-semibold">Presupuesto si se usan todas las ofertas</h4>
      <p>{menu ? 'Costo adicional para Muérdeme' : 'Aporte de VIVO'} · {usd(budget.companyCents)} de {usd(budget.limitCents)} disponibles</p>
      {!menu && <p>Valor de los cheques · {usd(budget.valueCents)} · Aporte de asesores por cheques · {usd(budget.advisorCents)}</p>}
      <p className="text-xs text-zinc-300">La empresa conservaría {usd(budget.limitCents-budget.companyCents)} disponibles. El sistema vuelve a validar el costo al publicar.</p>
    </section>}
    {error && <p role="alert" className="w-full text-red-300">{error}</p>}
    <button className={primary} type="button" disabled={!valid || busy} onClick={() => void schedule()}>
      {busy ? 'Comprobando…' : state === 'preview' ? 'Cerrar reparto y publicar' : 'Comprobar agenda'}
    </button>
  </fieldset>;
}

type Props = {
  effectiveness?: boolean;
  reviewGroups?: boolean;
  products: PlayBenefit[];
  renderDefinition: (initial: GroupDraft | undefined, busy: boolean, submit: (input: SavePlayDraftInput) => void) => ReactNode;
};

export default function GroupDesigner({products, renderDefinition, reviewGroups, effectiveness}: Props) {
  const [review, setReview] = useState<{id:string; data:ReviewSummary;release?:ReleaseWindow;blocked?:string}>();
  const [draft, setDraft] = useState<GroupDraft>();
  const [list, setList] = useState<GroupHeader[]>();
  const [brand, setBrand] = useState<Brand>('vivo');
  const [step, change] = useState<'filters'|'people'|'groups'>('filters');
  const [excluded, setExcluded] = useState<number[]>([]);
  const [search, query] = useState('');
  const [page, move] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const removed = new Set(excluded);
  const all = draft?.audience ?? [];
  const audience = all.filter(m => !removed.has(m.clientId));
  const filtered = all.filter(m => [m.clientName, m.advisorName, m.segment].join(' ').toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es')));
  const changed = draft && (draft.excluded.length !== removed.size || draft.excluded.some(id => !removed.has(id)));
  const revision = draft && {id:draft.id, version:draft.version};

  function go(next: typeof step) {
    change(next);
    fail('');
    notify('');
    query('');
    move(0);
    heading.current?.focus();
  }

  async function request(cmd: Parameters<typeof groupDraftAction>[0], next: typeof step) {
    if (pending.current) return false;
    pending.current = true;
    setReview(undefined);
    setBusy(true);
    fail('');
    notify('');
    try {
      const result = await groupDraftAction(cmd);
      if (!result.ok) { fail(result.message); heading.current?.focus(); return false; }
      if ('list' in result) { setList(result.list); return true; }
      if ('review' in result) {
        if (cmd.op !== 'review' || result.review.version !== cmd.revision.version) return false;
        setReview({id:cmd.revision.id,data:result.review,release:result.release,blocked:result.blocked});
        return true;
      }
      if (!('draft' in result)) return false;
      const record = result.draft;
      setList(undefined);
      setDraft(record);
      setExcluded(record.excluded);
      setBrand(record.definition.brand);
      if (cmd.op === 'save' && cmd.plan) notify('Distribución guardada · versión ' + record.version);
      else go(next);
      return true;
    } catch {
      fail('No llegó la confirmación. Abre los borradores y comprueba la versión antes de reintentar.');
      heading.current?.focus();
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function preview(input: SavePlayDraftInput) {
    if (draft?.plan && !window.confirm('Volver a probar conserva las exclusiones y deja la distribución anterior en el historial. ¿Continuar?')) return;
    void request({op:'preview', input, brand, revision}, 'people');
  }
  function advance(next: 'groups'|'people') {
    if (!changed || !revision) return go(next);
    if (draft?.plan && !window.confirm('Cambió la lista. Se conservará el reparto anterior en el historial y tendrás que revisarlo de nuevo. ¿Guardar exclusiones?')) return;
    void request({op:'save', revision, excluded, plan:null}, next);
  }
  async function save(plan: GroupPlan) {
    if (!revision || !await request({op:'save', revision, excluded, plan}, 'groups')) throw Error('No se confirmó el guardado. Comprueba la versión del borrador.');
  }
  return <main className="mx-auto min-h-screen w-full max-w-5xl space-y-4 bg-[#0B0B0D] p-3 text-sm text-zinc-100 sm:p-6">
    <header className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/app/admin/jugadas" prefetch={false} className="text-sm text-sky-200">← Jugadas</Link>
        <button type="button" disabled={busy} className={button} onClick={() => list ? setList(undefined) : void request({op:'list'}, step)}>
          {list ? 'Cerrar borradores' : 'Abrir borradores'}</button>
      </div>
      <h1 className="break-words text-xl font-semibold outline-none" ref={heading} tabIndex={-1}>{draft ? draft.definition.name + ' · v' + draft.version : 'Nueva jugada con grupos'}</h1>
      <p className="text-xs text-sky-200">Guardar un borrador privado no publica la Jugada ni crea tareas.</p>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      {notice && <p role="status" className="text-emerald-300">{notice}</p>}
      {list && <section className={card}>
        {!list.length && <p>No hay borradores guardados.</p>}
        {list.map(item => <div key={item.id} className="space-y-2">
          <button className={button + ' block w-full text-left'} disabled={busy}
          onClick={() => { if (window.confirm('¿Abrir esta versión y descartar cambios sin guardar?')) void request({op:'get',id:item.id}, 'people'); }}>
          {item.name} · v{item.version}</button>
          {effectiveness && <PlayEffectivenessPanel key={item.id+':'+item.version} target={{draft:item.id,version:item.version}} />}
          {reviewGroups && <button type="button" disabled={busy} className={button}
            onClick={() => void request({op:'review',revision:{id:item.id,version:item.version}},step)}>
            Revisar distribución guardada · v{item.version}</button>}
          {review?.id === item.id && review.data.version === item.version && <section aria-label="Revisión del borrador guardado" className={card}>
            <h3 role="status">{review.data.brand === 'vivo' ? 'VIVO' : 'Muérdeme'} · {review.data.total} participantes · {review.data.actions} tareas previstas</h3>
            <p className="text-xs text-amber-200">Revisión de la versión guardada. Los cambios pendientes quedan fuera.</p>
            {review.data.groups.map(g => <div key={g.name} className="break-words rounded-lg bg-zinc-950 p-3">
              <strong>{g.name} · {g.count}</strong>
              <p>{g.kind === 'control' ? 'Atención habitual · sin tarea' : g.kind === 'contact' ? 'Solo saludo' : 'Saludo y propuesta · una tarea'}</p>
              {g.example && <p className="whitespace-pre-line text-sm text-zinc-300">Ejemplo · {g.example}</p>}
            </div>)}
            {review.blocked && <p role="status" className="text-amber-200">{review.blocked}</p>}
            {review.release && <Release key={item.id + ':' + item.version} id={item.id} data={review.data} {...review.release} />}
          </section>}
        </div>)}
      </section>}
    </header>
    <div hidden={!!list} className="space-y-4">
    {step === 'filters' && <section className={card}>
      <label className="flex flex-wrap items-center gap-2">Marca del beneficio o mensaje
        <select disabled={busy || !!draft} value={brand} className={field} onChange={e => setBrand(e.target.value as Brand)}>
          <option value="vivo">VIVO Fritos</option><option value="muerdeme">Muérdeme</option>
        </select>
      </label>
      <p className="text-xs text-zinc-400">La selección usa el historial de VIVO Fritos. {brand === 'muerdeme' && 'Antes de publicar para Muérdeme se verifican la elegibilidad y las ofertas de la marca.'}</p>
      {renderDefinition(draft, busy, preview)}
      {draft && <button className={button} disabled={busy} onClick={() => go('people')}>Volver a la lista sin cambiar filtros</button>}
    </section>}
    {draft && step !== 'filters' && <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{step === 'people' ? '2. Revisar lista' : '3. Distribuir en grupos'} · {brand === 'vivo' ? 'VIVO' : 'Muérdeme'}</h2>
        <button className={button} disabled={busy} onClick={() => {
          if (step === 'groups' && !window.confirm('¿Volver a la lista y descartar cambios sin guardar?')) return;
          if (step === 'people' && changed && !window.confirm('¿Descartar los cambios pendientes en las exclusiones?')) return;
          setExcluded(draft.excluded);
          go(step === 'people' ? 'filters' : 'people');
        }}>{step === 'people' ? 'Editar filtros' : 'Revisar lista'}</button>
      </div>
      <p className="text-xs text-zinc-300">{draft.definition.startsOn} — {draft.definition.endsOn} · Cartera VIVO</p>
      <p aria-live="polite">{all.length} en el filtro · {all.length - audience.length} excluidos · <strong className="text-[#FFFF00]">{audience.length} para distribuir</strong></p>
      {step === 'people' && <>
        <input className={field + ' w-full'} type="search" aria-label="Buscar en la lista" placeholder="Buscar por nombre, asesor o segmento"
          value={search} onChange={e => {query(e.target.value);move(0);}} />
        <p className="text-xs text-zinc-400">Buscar solo cambia lo que ves. {changed ? 'Hay exclusiones sin guardar.' : draft.plan ? 'Ya hay una distribución guardada.' : ''}</p>
        <ul className="max-h-96 divide-y divide-zinc-800 overflow-y-auto" key={page + '/' + search}>
          {filtered.slice(page*25, page*25+25).map(m => <li key={m.clientId} className="flex items-center justify-between gap-2 py-1.5">
            <div className="min-w-0 break-words"><span className={removed.has(m.clientId) ? 'line-through text-zinc-500' : ''}>{m.clientName}</span>
              <p className="text-xs text-zinc-400">{m.advisorName} · {m.segment}</p></div>
            <button disabled={busy} className={button} onClick={() => setExcluded(removed.has(m.clientId) ? excluded.filter(id => id !== m.clientId) : [...excluded,m.clientId])}>
              {removed.has(m.clientId) ? 'Reintegrar' : 'Excluir'}</button>
          </li>)}
        </ul>
        {!filtered.length && <p>Sin resultados.</p>}
        {filtered.length > 25 && <div className="flex items-center gap-3">
          <button className={button} disabled={!page} onClick={() => move(page-1)}>Anterior</button>
          {page + 1} / {Math.ceil(filtered.length/25)}
          <button className={button} disabled={(page+1)*25 >= filtered.length} onClick={() => move(page+1)}>Siguiente</button>
        </div>}
        <div className="flex flex-wrap justify-end gap-2">
          {changed && <button className={button} disabled={busy} onClick={() => advance('people')}>Guardar exclusiones</button>}
          <button className={primary} disabled={busy || !audience.length} onClick={() => advance('groups')}>
            {changed ? 'Guardar y distribuir' : draft.plan ? 'Revisar grupos' : 'Distribuir en grupos'}</button>
        </div>
      </>}
    </section>}
    {draft && step === 'groups' && <PlayGroupPanel key={draft.id} audience={audience} initialPlan={draft.plan} brand={brand} reviewKind={reviewGroups?draft.definition.kind:undefined}
      products={products.filter(p => catalogMatches(brand,p.commercialBrand,p.inventoryGroup))} busy={busy} seed={draft.seed} onSave={save} />}
    </div>
  </main>;
}
