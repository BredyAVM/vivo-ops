'use client';

import AgendaResponse, { type Work } from './AgendaResponse';
import Link from 'next/link';
import { checkedOutreach, unavailable } from '@/lib/crm/preference-outreach';
import { verifyOutreach } from '../clients/[id]/preference-actions';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { withAdvisorReturnTo } from '@/lib/advisor-navigation';
import { afterGreeting, DEFAULT_GREETING, firstName, renderPlayMessage } from '@/lib/crm/play-message';
import { outreachState, type OutreachState } from '@/lib/crm/outreach';
import { workflowPresentation } from '@/lib/crm/play-member-presentation';
import ClientNoApplyRequest from '../clients/[id]/ClientNoApplyRequest';
import { recordClientPlayFollowUpAction, type PlayFollowUpAction } from '../clients/[id]/actions';

export type OutreachRow = OutreachState & {
  work?: Work;
  restricted: boolean;
  id: number; clientId: number; name: string; phone: string | null;
  due: boolean; purchases: number; days: number | null; benefit: string;
};
type Props = {
  grouped?: boolean;
  contactOnly?: boolean;
  checkPreferences: boolean;
  focusMember?: number; rows: OutreachRow[]; initialView: string; href: string;
  greeting: string | null; proposal: string | null; advisor: string; validity: string;
  daily: boolean; endsAt: string | null;
};

const button = 'min-h-9 rounded-xl border border-[#343B49] px-2.5 py-2 text-[11px] font-semibold text-[#DADEEA] disabled:opacity-50';
const textButton = 'min-h-8 py-1 text-[11px] text-[#B9C2D3] underline underline-offset-2';
const cols = 'grid grid-cols-[minmax(0,1fr)_68px_78px_12px] items-center gap-1 px-2 sm:grid-cols-[minmax(0,1fr)_110px_110px_16px]';
const normalize = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

export default function PlayContactList({ grouped, contactOnly, checkPreferences, focusMember, rows, initialView, href, greeting, proposal, advisor, validity, daily, endsAt }: Props) {
  const router = useRouter();
  const [view, setView] = useState(contactOnly && ['propose','launched','reserved','converted','follow_up'].includes(initialView) ? 'all' : initialView);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<number | null>(() => rows.find(row => row.id === focusMember)?.id ?? null);
  const [drafts, setDrafts] = useState<Record<string,string>>({});
  const [tokens, setTokens] = useState<Record<number,string | null>>({});
  const [notice, setNotice] = useState<{ id: number; message: string; error: boolean } | null>(null);
  const [pending, start] = useTransition();
  const busy = useRef(false);
  useEffect(() => {
    if (focusMember) document.getElementById('contact-' + focusMember)?.scrollIntoView({ block: 'center' });
  }, [focusMember]);
  // Orders may have changed in another tab or at the counter while the list was hidden.
  useEffect(() => {
    let checked = Date.now();
    function refresh() {
      if (document.visibilityState !== 'visible' || busy.current || Date.now() - checked < 30000) return;
      checked = Date.now();
      router.refresh();
    }
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [router]);
  const [denied, setDenied] = useState<number[]>([]);
  const list = rows.map(row => {
    const state = outreachState(row);
    if (row.work?.contactOnly || row.work?.initialDone) state.propose = false;
    if (row.work?.initialDone) state.pending = false;
    if (row.work?.closed && !state.blocked && !row.work.initialDone) return {
      ...row, ...state, restricted: true, pending: false, propose: false, due: false, outcome: 'Retirada'
    };
    if (!row.restricted && !denied.includes(row.id)) return { ...row, ...state };
    if (state.blocked) return { ...row, ...state, due: false };
    return { ...row, ...state, due: false, restricted: true, pending: false, propose: false,
      step: state.contacted ? state.step : 'En pausa', outcome: 'En pausa' };
  });
  type Entry = typeof list[number];
  const filters: Array<[string,string,(row: Entry) => boolean]> = [
    ['all','Todos',r => !r.removed],
    ['pending','Por saludar',r => r.pending],
    ['propose','Por proponer',r => r.propose],
    ['launched','Lanzadas',r => !r.removed && r.launched],
    ['reserved','Reservas',r => r.reserved],
    ['converted','Aplicadas',r => r.redeemed],
    ['contacted','Saludados',r => !r.removed && r.contacted],
    ['responded','Respondieron',r => !r.removed && r.answered],
    ['follow_up','Seguimientos',r => !r.blocked && !r.restricted && (r.work ? !!r.work.day : r.due || r.workflow_status === 'follow_up_scheduled')],
    ['no_apply','No aplica',r => r.request === 'pending' || (r.removed && r.request === 'approved')],
  ];
  const visibleFilters = contactOnly ? filters.filter(([key]) => ['all','pending','contacted','responded','no_apply'].includes(key)) : filters;
  const matches = visibleFilters.find(([key]) => key === view)?.[2] ?? visibleFilters[0][2];
  const query = normalize(search);
  const filtered = list.filter(r => (!r.removed || view === 'no_apply') &&
    (!query || normalize(r.name + ' ' + r.clientId).includes(query)));
  // Keep the active accordion visible even when a saved action moves it out of its filter.
  const visible = filtered.filter(r => matches(r) || r.id === open);
  const [ids, setIds] = useState<number[]>([]);
  function select(id: number) {
    if (id === open) { setOpen(null); return; }
    setIds(filtered.map(r => r.id));
    setOpen(id);
    requestAnimationFrame(() => document.getElementById('contact-' + id)?.scrollIntoView({ block: 'nearest' }));
  }

  async function record(row: Entry, action: PlayFollowUpAction, body?: string, reason?: string, response?: string, day?: string) {
    if (busy.current || pending || row.blocked) return;
    if (grouped && (!checkPreferences || !row.work?.groupMessage || row.restricted)) return;
    if (row.restricted && (body !== undefined || ['contact','launched','later','follow_up'].includes(action))) return;
    const fail = (message: string) => setNotice({ id: row.id, message, error: true });
    if (endsAt && Date.parse(endsAt) <= Date.now()) { fail('La jugada terminó. Actualiza la lista.'); router.refresh(); return; }
    if (body !== undefined) {
      if (!row.phone || !body.trim()) return fail('Revisa el teléfono y el mensaje.');
      const url = 'https://wa.me/' + row.phone + '?text=' + encodeURIComponent(body.trim());
      if (checkPreferences) {
        busy.current = true;
        const issue = await checkedOutreach(async () => await verifyOutreach(row.clientId, row.id, row.work?.version, action === 'contact' ? 'contact' : 'launched')
          && (!endsAt || Date.parse(endsAt) > Date.now()), url);
        busy.current = false;
        if (issue) {
          if (issue === unavailable) {
            setDenied(ids => [...ids, row.id]);
            router.refresh();
          }
          return fail(issue);
        }
      } else try {
        const tab = window.open('about:blank', '_blank');
        if (!tab || tab.closed) return fail('El navegador bloqueó WhatsApp. Permite las ventanas emergentes y vuelve a intentar.');
        tab.opener = null;
        tab.location.replace(url);
      } catch { return fail('No se pudo abrir WhatsApp. No se registró el paso.'); }
      try { void navigator.clipboard?.writeText(body.trim()).catch(() => {}); } catch { /* The prefilled link also works without clipboard access. */ }
      if (row.work) {
        setNotice({ id: row.id, message: action === 'contact'
        ? 'Saludo pendiente. Si lo enviaste, pulsa «Ya saludé».'
        : 'Propuesta pendiente. Si la enviaste, pulsa «Ya la lancé».', error: false });
        return;
      }
    }
    busy.current = true;
    setNotice(null);
    start(async () => {
      try {
        const result = await recordClientPlayFollowUpAction({
          playMemberId: row.id, action, channel: body === undefined ? 'other' : 'whatsapp', workVersion: row.work?.version, response, day,
          note: action === 'undo_outreach' ? tokens[row.id] : reason ?? null,
        });
        if (!result.ok) { if (row.work) router.refresh(); return fail(result.message); }
        setTokens(t => ({ ...t, [row.id]: result.undoToken }));
        setNotice({ id: row.id, message: result.message, error: false });
      } catch {
        fail('No pudimos verificar el registro. Actualiza antes de volver a escribirle.');
      } finally { busy.current = false; }
    });
  }

  function detail(r: Entry) {
    const first = !r.contacted;
    const key = r.id + (first ? '-hello' : '-proposal') + (grouped ? '-' + r.work?.version : '');
    const template = grouped && (contactOnly || !first)
      ? r.work?.groupMessage ?? ''
      : first ? greeting || DEFAULT_GREETING : afterGreeting(proposal || '');
    const suggested = renderPlayMessage(template, {
      advisorName: grouped && advisor !== 'tu asesor' ? firstName(advisor) : advisor,
      clientName: firstName(r.name), validityLabel: validity, benefitLabel: r.benefit,
    });
    const body = drafts[key] ?? suggested;
    const action = first ? 'contact' : 'launched';
    const stage = view === 'pending' || (view !== 'propose' && !r.launched) ? 'pending' : 'propose';
    const i = ids.indexOf(r.id);
    const candidates = new Set(filtered.filter(other => other[stage] && other.id !== r.id &&
      (view === 'all' || matches(other))).map(other => other.id));
    const next = [...ids.slice(i + 1), ...ids.slice(0, i)].find(id => candidates.has(id));
    const canRequest = !r.removed && !r.reserved && !r.redeemed && r.request !== 'pending';
    const detailHref = withAdvisorReturnTo('/app/advisor/clients/' + r.clientId + '?playMember=' + r.id, href);
    const review = canRequest && <ClientNoApplyRequest memberId={r.id} canRequest removed={false} request={null}
      separatePreferences={checkPreferences} preferenceHref={detailHref + '#preferencias-jugadas'} />;
    const orderHref = withAdvisorReturnTo('/app/advisor/new?client=' + r.clientId + '&playMember=' + r.id, href);
    return <div className="space-y-2 border-t border-[#303645] px-3 py-2 text-xs text-slate-300">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Link href={detailHref} prefetch={false} className={textButton}>Ficha · {r.purchases} cierres{r.days == null ? '' : ' · ' + r.days + ' d sin comprar'}</Link>
        {next != null && <button type="button" className="min-h-8 text-[11px] font-semibold text-[#F7DA66]" onClick={() => select(next)}>
          {stage === 'pending' ? 'Siguiente saludo' : 'Siguiente propuesta'} →</button>}
      </div>
      {checkPreferences && review}
      {notice?.id === r.id && <p role="status" className={notice.error ? 'text-red-300' : 'text-emerald-300'}>{notice.message}</p>}
      {tokens[r.id] && !r.blocked && <button className={textButton} disabled={pending} onClick={() => record(r,'undo_outreach')}>Deshacer último registro · 10 min</button>}
      {r.blocked ? <p className="rounded-xl bg-white/5 p-3 leading-5">
        {r.work && r.reserved ? 'Beneficio reservado. La tarea queda en pausa.'
          : r.work && r.redeemed ? 'Beneficio entregado. Se retiran los pendientes al actualizar Tareas.'
          : r.reserved ? 'Beneficio reservado. El seguimiento puede completarse automáticamente con la reserva. La entrega confirma el canje.'
          : r.redeemed ? 'Beneficio entregado. Seguimiento completado.'
          : r.request === 'pending' ? 'No aplica en revisión. Sigue contando hasta que se apruebe.'
          : 'Seguimiento cerrado para este cliente.'}</p> : <>
        {r.restricted && <p className="rounded-xl bg-white/5 p-3 leading-5">Sin contacto de Jugadas. La atención habitual sigue disponible desde la ficha.</p>}
        {!r.restricted && !r.launched && !r.work?.initialDone && !(r.work?.contactOnly && r.contacted) && <>
          <div className="flex items-center justify-between">
            <b>{r.work?.contactOnly ? 'Solo contacto' : first ? '1 · Saludo' : r.work ? 'Saludo registrado · falta presentar' : '2 · Propuesta'}</b>
            {body !== suggested && <button className={textButton} onClick={() => setDrafts(d => ({ ...d, [key]: suggested }))}>Restaurar texto</button>}
          </div>
          <textarea key={key} className="block w-full resize-y rounded-xl border border-emerald-800 bg-[#102720] p-3 text-base text-emerald-50"
            aria-label={'Mensaje para ' + r.name} rows={first ? 2 : 6} maxLength={6500} value={body}
            placeholder={first ? 'Escribe el saludo para este cliente' : 'Escribe la propuesta para este cliente'} onChange={e => { const value = e.target.value; setDrafts(d => ({ ...d, [key]: value })); }} />
          <div className="flex flex-wrap gap-2">
            <button disabled={pending || !r.phone || !body.trim()} onClick={() => record(r,action,body)}
              className="min-h-11 flex-1 rounded-xl bg-[#81E5B4] px-2 text-xs font-bold text-[#0D3020] disabled:opacity-50">Copiar y abrir WhatsApp ↗</button>
            <button className={button + " min-h-11 border-yellow-400 text-yellow-200"} disabled={pending} onClick={() => record(r,action)}>{first ? 'Ya saludé' : 'Ya la lancé'}</button>
          </div>
          <p className="text-[10px] text-slate-400">{!r.phone ? 'Sin teléfono válido. Puedes registrar tu gestión manualmente.'
            : !r.work ? (first ? 'Abrir WhatsApp registra el saludo. Envía el mensaje en el chat.' : 'Puedes lanzarla ahora o esperar respuesta.')
            : first ? 'Confirma el saludo solo después de enviarlo.' : 'Confirma la propuesta solo después de enviarla.'}</p>
        </>}
        {r.work && !r.restricted && !r.work.closed && r.contacted && !r.work.response && (
          <button className={button} disabled={pending || r.answered} onClick={() => record(r,'responded')}>
            {r.answered ? '\u2713 ' : ''}Respondió al saludo
          </button>
        )}
        {r.work?.initialDone && !r.restricted && (
          <AgendaResponse key={'answer-'+r.id+'-'+r.work.version} work={r.work} busy={pending}
            save={(response, day) => record(r, 'follow_up', undefined, undefined, response, day)} />
        )}
        {r.work && !r.restricted && !r.work.closed && r.contacted && !r.work.response && (
          <details key={'correction-'+r.id+'-'+r.work.version} className="rounded-xl border border-[#30303B] p-3">
            <summary className="cursor-pointer font-semibold">Corregir último paso</summary>
            <form className="mt-2 grid gap-2" onSubmit={e => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
              if (reason.length >= 3) record(r, r.launched ? 'clear_launch' : r.answered ? 'clear_response' : 'clear_contact', undefined, reason);
            }}>
              <p>{!r.launched && r.answered ? 'Desmarcar la respuesta al saludo.' : r.launched ? 'Desmarcar la propuesta.' : 'Desmarcar el saludo.'} {(!r.answered || r.launched) && 'La gestión volverá a pendientes.'}</p>
              <input aria-label="Motivo de corrección" name="reason" required minLength={3} maxLength={160}
                className="rounded-lg bg-[#111118] p-2" placeholder="Motivo sin datos del cliente" />
              <button className={button} disabled={pending}>Confirmar corrección</button>
            </form>
          </details>
        )}
        {!grouped && !r.work && r.contacted && <div className="flex flex-wrap items-center gap-1.5">
          <button className={button} disabled={pending || r.answered} onClick={() => record(r,'responded')}>{r.answered ? '✓ ' : ''}Respondió al saludo</button>
          {r.launched && ([['accepted','Le interesa'],['later','Más tarde'],['not_interested','No le interesa']] as const).filter(([value]) => !r.restricted || value !== 'later').map(([value,label]) =>
            <button key={value} disabled={pending || r.reaction === label} className={button + ' aria-pressed:border-emerald-500 aria-pressed:text-emerald-200'}
              aria-pressed={r.reaction === label} onClick={() => record(r,value)}>{label}</button>)}
        </div>}
      </>}
      {!grouped && !r.work && r.due && <p className="text-amber-200">Seguimiento pendiente · revisa la ficha</p>}
      <div className="flex items-center gap-3">
        {r.orderId && <Link prefetch={false} className={textButton} href={withAdvisorReturnTo('/app/advisor/orders/' + r.orderId, href)}>
          {r.reserved || r.redeemed ? 'Ver pedido' : 'Ver compra sin canje'}</Link>}
        {!contactOnly && !r.work?.contactOnly && !r.removed && !r.reserved && r.request !== 'pending' && (r.benefit_status === 'available' || daily) &&
          <Link href={orderHref} prefetch={false} className={button + ' inline-flex items-center text-yellow-200'}>Crear pedido</Link>}
      </div>
      {!grouped && !r.work && !r.blocked && r.contacted && <details className="rounded-xl border border-[#30303B] p-3">
        <summary className="cursor-pointer font-semibold">Corregir seguimiento</summary>
        <form className="mt-2 grid gap-2" onSubmit={e => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          record(r, String(values.get('step')) as PlayFollowUpAction, undefined, String(values.get('reason')).trim());
        }}>
          <p>Desmarca solo lo que no ocurrió. El motivo quedará en la ficha.</p>
          <select key={String(r.launched) + String(r.answered)} name="step" aria-label="Paso a corregir" className="rounded-lg bg-[#111118] p-2">
            {r.launched && <option value="clear_launch">No se lanzó la propuesta</option>}
            {r.answered && <option value="clear_response">No respondió al saludo</option>}
            {!r.launched && !r.answered && <option value="clear_contact">No se saludó</option>}
          </select>
          <input name="reason" placeholder="Motivo de la corrección" aria-label="Motivo" required minLength={3} maxLength={500} className="rounded-lg bg-[#111118] p-2" />
          <button className={button} disabled={pending} type="submit">Desmarcar y registrar motivo</button>
        </form>
      </details>}
      {!checkPreferences && review}
    </div>;
  }

  return <section className="space-y-2">
    <div className="flex items-center justify-between px-1 text-[11px] text-slate-300">
      <span>{list.filter(r => r.contacted && !r.removed).length} de {list.filter(r => !r.removed).length} saludados</span>
      <button className={textButton} onClick={() => { if (denied.length) window.location.reload(); else router.refresh(); }}>Actualizar lista ↻</button>
    </div>
    <nav className="flex flex-wrap gap-1" aria-label="Filtrar contactos">
      {visibleFilters.map(([key,label,test]) => <button key={key} aria-pressed={key === view}
        className="min-h-8 rounded-xl border border-[#333947] px-2 text-[11px] text-slate-300 aria-pressed:border-yellow-400 aria-pressed:bg-[#2B2708] aria-pressed:text-yellow-200"
        onClick={() => { setView(key); setOpen(null); }}>{label} {list.filter(test).length}</button>)}
    </nav>
    <input type="search" aria-label="Buscar por nombre o número de cliente" placeholder="Buscar cliente"
      className="w-full rounded-xl border border-[#333947] bg-[#0D1017] px-3 py-2 text-base text-white"
      value={search} onChange={e => { setSearch(e.target.value); setOpen(null); }} />
    <div className={cols + ' text-[10px] uppercase tracking-wide text-slate-400'}><span>Nombre</span><span>Mi gestión</span><span>Cliente</span></div>
    {!visible.length && <p className="p-4 text-center text-xs text-slate-400">Sin clientes en esta vista.</p>}
    {visible.map(r => {
      const presentation = workflowPresentation(r.workflow_status,r.due,r.benefit_status,r.contacted_at,r.responded_at,r.play_launched_at,r.request);
      return <div key={r.id} id={'contact-' + r.id} className={'scroll-my-20 overflow-hidden rounded-xl border border-l-4 border-[#232632] bg-[#12151D] ' + presentation.row}>
        <button aria-expanded={open === r.id} onClick={() => select(r.id)}
          className={cols + ' min-h-11 w-full text-left text-[10px] aria-expanded:bg-[#28271A]'}>
          <span className="truncate text-xs font-semibold text-white">{r.name}</span>
          <span className={r.launched ? 'text-emerald-300' : r.contacted ? 'text-yellow-200' : 'text-slate-400'}>{r.step}</span>
          <span className={'truncate rounded-lg border px-1 py-1 text-center ' + presentation.chip}>{r.outcome}</span>
          <span className="text-base text-slate-400">{open === r.id ? '−' : '+'}</span>
        </button>
        {open === r.id && detail(r)}
      </div>;
    })}
  </section>;
}
