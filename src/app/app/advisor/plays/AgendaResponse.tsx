'use client';

import { useState } from 'react';

export type Work = {
  brand?: 'vivo' | 'muerdeme';
  groupMessage?: string;
  offerLabel?: string;
  version: number;
  contactOnly: boolean;
  initialDone: boolean;
  allowFollow: boolean;
  day: string | null;
  suggested: string | null;
  response: string | null;
  closed: boolean;
};

const options = [
  ['silent', 'Sin respuesta'],
  ['interested', 'Le interesa'],
  ['later', 'Me avisa después'],
  ['date', 'Fecha prevista'],
  ['declined', 'No le interesa'],
  ['unavailable', 'No podrá aprovecharlo'],
] as const;
const button = 'min-h-11 rounded-xl border border-[#414859] px-3 py-2 text-xs disabled:opacity-50';

export default function AgendaResponse({work, busy, save}: {
  work: Work;
  busy: boolean;
  save: (response: string, day?: string) => void;
}) {
  const [choice, setChoice] = useState(work.response ?? '');
  const [day, setDay] = useState(work.day ?? '');
  if (work.contactOnly || work.closed) {
    return <p role="status" className="rounded-xl bg-emerald-950 p-3 text-emerald-200">
      {work.contactOnly ? 'Contacto realizado.' : 'Gestión inicial realizada.'} Sin seguimiento pendiente.
    </p>;
  }
  const end = choice === 'declined' || choice === 'unavailable';
  const withDate = !end && day !== '';
  return <section className="space-y-2 rounded-xl border border-[#414859] p-3">
    <p role="status" className="text-emerald-200">Gestión inicial realizada</p>
    {!work.allowFollow && <p>Esta Jugada no genera tareas de seguimiento.</p>}
    {work.day && <p className="text-yellow-200">Seguimiento previsto · {work.day.split('-').reverse().join('/')}</p>}
    <label className="block">Respuesta a la propuesta
      <select className={button + ' mt-1 w-full bg-[#12151D]'} value={choice} disabled={busy}
        onChange={e => setChoice(e.target.value)}>
        <option value="">Selecciona si corresponde</option>
        {options.filter(([id]) => work.allowFollow || id !== 'date').map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {choice && !end && work.allowFollow && <>
      <label className="block">Día de seguimiento{choice === 'date' ? '' : ' (opcional)'}
        <input type="date" disabled={busy} className={button + ' mt-1 w-full bg-[#12151D]'}
          value={day} onChange={e => setDay(e.target.value)} />
      </label>
      {choice === 'silent' && work.suggested && !day &&
        <button type="button" className={button} onClick={() => setDay(work.suggested ?? '')}>
          Usar día sugerido · {work.suggested.split('-').reverse().join('/')}
        </button>}
      {!day && work.day && <p>Al guardar sin fecha se retira el seguimiento pendiente.</p>}
    </>}
    {end && <p>Se cerrará el seguimiento solo para esta Jugada.</p>}
    {choice && <button className={button + ' w-full bg-yellow-300 font-semibold text-black'} type="button"
      disabled={busy || (choice === 'date' && !day) || (choice === work.response && (day || null) === work.day)}
      onClick={() => save(choice, withDate ? day : undefined)}>
      {!work.allowFollow ? 'Guardar respuesta' : end ? 'Cerrar seguimiento' : withDate ? (work.day ? 'Actualizar seguimiento' : 'Programar seguimiento') : 'Guardar sin programar'}
    </button>}
    {work.day && <button type="button" className={button + ' w-full text-emerald-200'} disabled={busy}
      onClick={() => save('done')}>Ya hice el seguimiento</button>}
  </section>;
}
