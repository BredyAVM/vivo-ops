'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { PreferenceInput, PreferenceVersion } from '@/lib/crm/contact-preference';
import { savePreference } from './preference-actions';

type Props = Omit<PreferenceVersion, 'owner'> & { excluded: boolean };
type Choice = Pick<PreferenceInput, 'brand' | 'channel'> & { command: 'withdraw' | 'exclude' | 'resume' };

export default function ContactPreference({client, assignmentUpdatedAt, lastChoice, excluded}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const retry = useRef<{ signature: string; request: string } | null>(null);

  function record(choice: Choice) {
    if (pending || inFlight.current) return;
    const signature = JSON.stringify(choice);
    // A lost response must not create a second decision on the next click.
    if (retry.current?.signature !== signature) {
      retry.current = { signature, request: crypto.randomUUID() };
    }
    const { request } = retry.current;
    inFlight.current = true;
    setFailed(false);
    setMessage('');
    startTransition(async () => {
      try {
        const receipt = await savePreference({
          client, assignmentUpdatedAt, lastChoice, request, purpose: 'campaign', reference: null, ...choice,
        }).catch(() => null);
        if (!receipt) {
          setFailed(true);
          setMessage('No se confirmó el cambio. Pausa las propuestas y actualiza la ficha antes de reintentar. Puedes seguir atendiendo.');
          return;
        }
        retry.current = null;
        setMessage(choice.command === 'withdraw' ? 'Baja de promociones registrada.'
          : choice.command === 'exclude' ? 'Cliente excluido de todas las Jugadas.'
          : 'Exclusión retirada. Se mantienen las decisiones del cliente.');
        router.refresh();
      } finally {
        inFlight.current = false;
      }
    });
  }

  function withdraw(form: HTMLFormElement) {
    const fields = new FormData(form);
    record({
      command: 'withdraw',
      brand: fields.get('brand') as Choice['brand'],
      channel: fields.get('channel') as Choice['channel'],
    });
  }

  return (
    <div className="space-y-2" aria-busy={pending}>
      <details className="rounded-xl border border-zinc-700 px-3">
        <summary className="min-h-11 cursor-pointer py-3 font-semibold">Cambiar preferencias</summary>
        <div className="pb-3">
          <h3 className="text-sm font-semibold">Valoración del asesor · Todas las Jugadas</h3>
          <p className="my-2 text-sm text-zinc-300">
            {excluded ? 'Al quitar esta valoración se podrán evaluar futuras Jugadas. Las decisiones del cliente se mantienen.'
              : 'Úsalo solo si los incentivos no funcionan para este cliente en ninguna de las dos marcas. Ser empresa no basta. Si es solo esta Jugada, solicita «No aplica» en ella.'}
          </p>
          <button type="button" disabled={pending}
            onClick={() => record({command: excluded ? 'resume' : 'exclude', brand: 'all', channel: 'all'})}
            className="min-h-11 rounded border border-zinc-500 px-3 py-2 text-sm disabled:opacity-60">
            {excluded ? 'Quitar exclusión de Jugadas' : 'Marcar «No responde a estímulos»'}
          </button>
        </div>
        <details className="border-t border-zinc-700 pb-3">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">El cliente pidió no recibir propuestas</summary>
        <p className="my-2 text-sm">Indica el alcance que pidió el cliente. La atención habitual y los beneficios ya ofrecidos se mantienen.</p>
        <form onSubmit={event => { event.preventDefault(); withdraw(event.currentTarget); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <label>Marca
                <select className="block min-h-11 w-full rounded bg-zinc-800 p-2" required name="brand" defaultValue="">
                  <option disabled value="">Seleccionar</option>
                  <option value="all">Ambas marcas</option>
                  <option value="vivo">VIVO Fritos</option>
                  <option value="muerdeme">Muérdeme</option>
                </select>
              </label>
              <label>Canal
                <select className="block min-h-11 w-full rounded bg-zinc-800 p-2" required name="channel" defaultValue="">
                  <option disabled value="">Seleccionar</option>
                  <option value="all">Todos los canales</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="call">Llamada</option>
                  <option value="instagram">Instagram</option>
                  <option value="in_person">En persona</option>
                </select>
              </label>
            </div>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input className="size-5 shrink-0" type="checkbox" required/> Confirmo el alcance que indicó el cliente.
            </label>
            <button type="submit" className="min-h-11 rounded bg-yellow-300 px-3 py-2 text-black disabled:opacity-60">
              Registrar baja de promociones
            </button>
            <p className="text-xs text-zinc-300">Para reanudar las promociones se necesita un nuevo permiso verificado.</p>
          </fieldset>
        </form>
        </details>
      </details>
      <p role="status" className="text-sm">{pending ? 'Verificando el cambio…' : message}</p>
      {!pending && failed && (
        <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => router.refresh()}>Actualizar ficha</button>
      )}
    </div>
  );
}
