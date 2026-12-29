'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import {
  isAnswer, labels, localTime, type Change, type Scope, type Snapshot,
} from '@/lib/first-contact/contract';
import { firstContact } from './actions';

type Props = { clientId: number; orderHref: string | null };
const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-[#424B60] px-3 py-2 text-sm font-medium text-[#F5F7FB] focus-visible:outline-2 focus-visible:outline-yellow-300 disabled:opacity-60';
const field = 'block mt-1 min-h-11 w-full min-w-0 rounded-xl border border-[#424B60] bg-[#10131B] px-2 text-base text-[#F5F7FB] [color-scheme:dark]';

function conversationLink(href: string, brand: Scope['brand'], reference: string) {
  // The play context in this commercial profile belongs to VIVO.
  const params = new URLSearchParams(href.split('?')[1]);
  if (brand === 'muerdeme') params.delete('playMember');
  params.set('contactBrand', brand);
  params.set('contactRef', reference);
  return '/app/advisor/new?' + params.toString();
}

export default function FirstContact({ clientId, orderHref }: Props) {
  const [scope, setScope] = useState<Scope | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [mode, setMode] = useState<Change['action'] | null>(null);
  const [retry, setRetry] = useState<Change | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const occurred = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const current = snapshot?.answer;

  function edit(action: Change['action'] | null) {
    setMode(action);
    setNote('');
    setRetry(null);
  }

  async function query(target: Scope, change: Change | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNote('');
    if (!change) {
      setScope(target);
      setSnapshot(null);
      edit(null);
    }
    const result = await firstContact(target, change).catch(() => null);
    inFlight.current = false;
    setBusy(false);
    if (!result) {
      setRetry(change);
      setNote(change
        ? 'No se pudo confirmar. Reintenta el mismo registro o consulta si ya quedó guardado.'
        : 'No se pudo consultar el contacto. Puedes seguir usando la ficha.');
      return;
    }
    setSnapshot(result);
    edit(!result.answer && !change ? 'create' : null);
    if (change) setNote(change.action === 'correct' ? 'Corrección guardada.' : 'Contacto guardado.');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !snapshot || !mode || retry || busy) return;
    const form = new FormData(event.currentTarget);
    const answer = {
      who: form.get('who'), channel: form.get('channel'), occurred: form.get('occurred'),
      origin: form.get('origin'), kind: form.get('kind'),
    };
    if (!isAnswer(answer) || !answer.occurred || answer.channel === 'unknown') {
      setNote('Revisa quién inició, el canal y la hora de Maracaibo. La fecha debe ser actual o anterior.');
      return;
    }
    const reason = String(form.get('reason') ?? '').trim();
    if (mode === 'correct' && !reason) {
      setNote('Explica el motivo de la corrección.');
      return;
    }
    return query(scope, {
      action: mode, answer, reason, reference: crypto.randomUUID(),
      version: snapshot.version, revision: snapshot.revision,
    });
  }

  const previous = mode === 'correct' ? current : null;
  return (
    <details className="rounded-2xl border border-[#303748] bg-[#171A24] px-3 text-sm text-[#DBE1EE]">
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-[#F5F7FB]">
        Primer contacto sin pedido · Opcional
      </summary>
      <div className="grid min-w-0 gap-3 pb-3">
        <p>Elige la marca de esta conversación.</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(labels.brand) as Scope['brand'][]).map(brand => (
            <button key={brand} type="button" disabled={busy || !!mode}
              className={button + ' aria-pressed:border-yellow-300 aria-pressed:text-yellow-300'}
              aria-pressed={scope?.brand === brand}
              onClick={() => query({ team: 'advisor', clientId, brand }, null)}>
              {labels.brand[brand]}
            </button>
          ))}
        </div>
        {current && (
          <div className="rounded-xl bg-[#10131B] p-3">
            <p className="mb-1 font-medium">{mode === 'create' ? 'Conversación anterior' : 'Última conversación registrada'}</p>
            <p>{labels.who[current.who]} · {labels.channel[current.channel]} · {current.occurred?.replace('T', ' ')} (Maracaibo)</p>
          </div>
        )}
        {snapshot && scope && !mode && !busy && (
          <>
            {current && snapshot.canLink && snapshot.pending && !snapshot.linked && orderHref && (
              <Link className={button} prefetch={false} href={conversationLink(orderHref, scope.brand, snapshot.pending)}>
                Crear pedido con esta conversación
              </Link>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} onClick={() => edit('create')}>Otra conversación</button>
              {current && snapshot.canCorrect && (
                <button type="button" className={button} onClick={() => edit('correct')}>Corregir registro</button>
              )}
            </div>
          </>
        )}
        {scope && snapshot && mode && (
          <form key={mode} method="post" onSubmit={submit} autoComplete="off">
            <fieldset className="grid min-w-0 gap-3" disabled={busy || !!retry}>
              <legend className="mb-1 font-semibold text-white">¿Quién inició el contacto?</legend>
              <p>Cuenta quién habló o escribió primero esta vez, aunque solo haya saludado.</p>
              <div className="grid grid-cols-2 gap-2">
                {(['client', 'advisor'] as const).map(who => (
                  <label key={who} className={button + ' cursor-pointer gap-2 has-checked:border-yellow-300 has-checked:text-yellow-300'}>
                    <input className="h-4 w-4 accent-yellow-300" type="radio" required name="who" value={who} />
                    {labels.who[who]}
                  </label>
                ))}
              </div>
              <label>Canal
                <select required name="channel" className={field} defaultValue={previous?.channel ?? ''}>
                  <option value="" disabled>Selecciona el canal</option>
                  {Object.entries(labels.channel).filter(([key]) => key !== 'unknown').map(([key, name]) => (
                    <option key={key} value={key}>{name}</option>
                  ))}
                </select>
              </label>
              <label className="min-w-0">Fecha y hora de Maracaibo
                <input ref={occurred} type="datetime-local" required name="occurred" className={field} defaultValue={previous?.occurred ?? ''} />
              </label>
              <button type="button" className={button} onClick={() => {
                if (occurred.current) occurred.current.value = localTime(Date.now());
              }}>Usar hora actual</button>
              <details>
                <summary className="min-h-11 cursor-pointer py-3">Origen y tipo de contacto</summary>
                {(['origin', 'kind'] as const).map(key => (
                  <label key={key} className="mb-2 block">{key === 'origin' ? 'Origen' : 'Tipo de contacto'}
                    <select className={field} name={key} defaultValue={previous?.[key] ?? 'unknown'}>
                      {Object.entries(labels[key]).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  </label>
                ))}
              </details>
              {mode === 'correct' && (
                <label>Motivo de la corrección
                  <input name="reason" required maxLength={160} className={field} placeholder="Sin datos personales" />
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button className="min-h-11 flex-1 rounded-xl bg-yellow-300 px-3 font-semibold text-black" type="submit">
                  {mode === 'correct' ? 'Guardar corrección' : 'Guardar contacto'}
                </button>
                <button type="button" className={button} onClick={() => edit(null)}>Cancelar</button>
              </div>
            </fieldset>
          </form>
        )}
        <p role="status" className="empty:hidden">{busy ? 'Verificando…' : note}</p>
        {retry && scope && (
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={button} onClick={() => query(scope, retry)}>Reintentar registro</button>
            <button type="button" disabled={busy} className={button} onClick={() => query(scope, null)}>Volver a consultar</button>
          </div>
        )}
      </div>
    </details>
  );
}
