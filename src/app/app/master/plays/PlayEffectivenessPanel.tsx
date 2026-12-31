'use client';

import {useRef, useState} from 'react';
import {compareGroups, horizons, type Effectiveness, type EffectivenessTarget} from '@/lib/crm/play-effectiveness';
import {readEffectiveness} from './effectiveness-action';

const kind = {control:'Atención habitual',contact:'Solo contacto',benefit:'Con incentivo'};
const date = (value:string) => value.split('-').reverse().join('/');
const number = (value:number) => value.toLocaleString('es-VE',{minimumFractionDigits:1,maximumFractionDigits:1});
const button = 'rounded-xl min-h-11 border border-zinc-700 px-3 text-sm font-medium disabled:opacity-60';

export function Comparison({data,days}:{data:Effectiveness;days:number}) {
  const rows=compareGroups(data,days);
  const mature=rows[0].window.mature;
  const future=data.asOf<data.start;
  const completeOn=new Date(Date.parse(data.start)+days*86400000).toISOString().slice(0,10);
  const control=rows.filter(r=>r.kind==='control' && r.assigned>0);
  const comparable=control.length===1 && rows.some(r=>r.kind!=='control' && r.assigned>0);
  return <div className="space-y-3 text-sm">
    <p>{data.brand==='vivo'?'VIVO Fritos':'Muérdeme'} · Inicio {date(data.start)} · Consulta {date(data.asOf)}</p>
    <p className={mature?'text-emerald-300':'text-amber-200'}>
      {mature ? 'Ventana completa de '+days+' días.' :
        (future?'La tanda aún no comienza.':'Datos parciales.')+' La ventana se completa el '+date(completeOn)+'.'}
    </p>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map(g=><section key={g.id} className="min-w-0 rounded-xl border border-zinc-700 bg-[#0D0D11] p-3">
        <h4 className="break-words font-semibold text-white">{g.label}</h4>
        <p className="text-xs text-zinc-300">{kind[g.kind]} · {g.assigned} asignados</p>
        <p className="my-2 text-2xl font-semibold tabular-nums">{g.rate===null?'—':number(g.rate)+' %'}
          <span className="ml-2 text-sm font-normal text-zinc-300">compraron</span></p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
          <dt>Compradores</dt><dd>{g.window.buyers??'—'}</dd>
          <dt>Con dos o más pedidos</dt><dd>{g.window.repeatBuyers??'—'}</dd>
          <dt>Pedidos pagados y entregados</dt><dd>{g.window.orders??'—'}</dd>
          <dt>Pedidos por asignado</dt><dd>{g.assigned && g.window.orders!==null
            ? (g.window.orders/g.assigned).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—'}</dd>
          <dt>Personas con gestión confirmada</dt><dd>{g.window.managed??'—'}</dd>
          <dt>Personas con canje</dt><dd>{g.window.redeemed??'—'}</dd>
        </dl>
        {g.delta!==null && <p className="mt-2 text-xs text-sky-200">
          {g.delta>0?'+':''}{number(g.delta)} puntos porcentuales frente a atención habitual
        </p>}
      </section>)}
    </div>
    <p className="text-xs leading-5 text-zinc-300">
      Se cuenta a todos los asignados al cierre, incluso si compraron sin responder. El guion indica un dato no disponible.
      {!comparable?' Sin un grupo de control comparable se muestran solo resultados observados.':
        !mature?' Las diferencias se mostrarán cuando se complete la ventana.':' La diferencia observada por sí sola no demuestra el efecto de la Jugada.'}
      {comparable && !rows.some(g=>g.kind==='contact' && g.assigned) && ' Sin un grupo de solo contacto, el saludo y el incentivo se evalúan juntos.'}
    </p>
  </div>;
}

export default function PlayEffectivenessPanel({target}:{target:EffectivenessTarget}) {
  const [days,select]=useState<number>(30);
  const [report,setReport]=useState<Effectiveness>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  async function load(){
    if (pending.current) return;
    pending.current=true;
    setBusy(true); setError(''); setReport(undefined);
    try {
      const result=await readEffectiveness(target);
      if(result.ok) setReport(result.report);
      else setError(result.message);
    } catch {
      setError('No llegó la comparación. Vuelve a consultar.');
    } finally {pending.current=false;setBusy(false);}
  }
  return <section className="my-3 space-y-3 rounded-2xl border border-zinc-700 p-3 text-white" aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Efectividad por grupo</h3>
      <button type="button" disabled={busy} className={button+' text-yellow-200'} onClick={load}>
        {busy?'Consultando…':report?'Actualizar resultados':'Comparar la tanda'}</button>
    </div>
    {error && <p role="status" className="text-sm text-amber-200">{error}</p>}
    {report && <>
      <div role="group" aria-label="Ventana de evaluación" className="flex flex-wrap gap-2">
        {horizons.map(d=><button type="button" key={d} aria-pressed={days===d} onClick={()=>select(d)}
          className={button+(d===days?' bg-[#FFFF00] text-black':'')}>{d} días</button>)}
      </div>
      <Comparison data={report} days={days}/>
    </>}
  </section>;
}
