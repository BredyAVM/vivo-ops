'use client';

import { useState, useTransition, type FormEvent } from 'react';
import type { MasterClientContact } from '@/lib/clients/contact-edit';
import { saveMasterClientContactAction } from './actions';

const field = 'mt-1 w-full rounded-xl border border-[#303040] bg-[#0B0B0D] px-3 py-2.5 text-sm text-[#F5F5F7] outline-none focus:border-[#FEEF00]';

export default function ClientContactEditor({ client, reloadHref }: { client: MasterClientContact; reloadHref: string }) {
  const [stored, setStored] = useState(client);
  const [name, setName] = useState(client.full_name);
  const [phone, setPhone] = useState(client.phone ?? '');
  const [notes, setNotes] = useState(client.notes ?? '');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    startTransition(async () => {
      try {
        const result = await saveMasterClientContactAction({ clientId: stored.id, fullName: name, phone, notes, expectedUpdatedAt: stored.updated_at });
        if (!result.ok) { setFailed(true); setMessage(result.message); return; }
        setStored(result.client); setName(result.client.full_name); setPhone(result.client.phone ?? ''); setNotes(result.client.notes ?? '');
        setFailed(false); setMessage('Datos del cliente guardados.');
      } catch {
        setFailed(true); setMessage('No se pudo comprobar el guardado. Recarga la ficha antes de reintentar.');
      }
    });
  }

  return <form onSubmit={save} className="space-y-4">
    <fieldset disabled={pending} className="space-y-4 disabled:opacity-70">
      <legend className="mb-3 text-base font-semibold">Datos de contacto</legend>
      <label className="block text-sm text-[#B7B7C2]">Nombre del cliente
        <input className={field} value={name} onChange={e => setName(e.target.value)} required maxLength={160} autoComplete="name" />
      </label>
      <label className="block text-sm text-[#B7B7C2]">Teléfono
        <input className={field} value={phone} onChange={e => setPhone(e.target.value)} type="tel" maxLength={80} autoComplete="tel" aria-describedby="client-phone-help" />
      </label>
      <p id="client-phone-help" className="text-xs text-[#8A8A96]">Acepta 0414…, +58… o un número internacional completo. No se permite usar el teléfono de otro cliente. Dejarlo vacío elimina el teléfono actual.</p>
      <label className="block text-sm text-[#B7B7C2]">Notas del cliente
        <textarea className={field + ' min-h-28 resize-y'} value={notes} onChange={e => setNotes(e.target.value)} maxLength={2000} />
      </label>
      <p className="text-xs leading-relaxed text-[#8A8A96]">La corrección se aplica a la ficha del cliente. No cambia asesor, clasificación, fondos, pedidos ni documentos ya emitidos.</p>
      <button type="submit" className="min-h-11 rounded-xl bg-[#FEEF00] px-4 py-2 text-sm font-semibold text-black disabled:opacity-60" disabled={pending}>{pending ? 'Guardando…' : 'Guardar datos'}</button>
    </fieldset>
    {message ? <p role={failed ? 'alert' : 'status'} className={'text-sm ' + (failed ? 'text-red-300' : 'text-emerald-300')}>{message}</p> : null}
    <a href={reloadHref} className="inline-flex min-h-11 items-center text-sm text-[#B7B7C2] underline">Recargar ficha y descartar cambios sin guardar</a>
  </form>;
}
