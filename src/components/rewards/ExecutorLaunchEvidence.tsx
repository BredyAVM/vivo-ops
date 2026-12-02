import type { ExecutorEvidence } from '@/lib/rewards/evaluation-model';
const date = (value?: string | null) => value ? new Intl.DateTimeFormat('es-VE', {
  timeZone: 'America/Caracas', dateStyle: 'short', timeStyle: 'short',
}).format(new Date(value)) : 'Sin registro';

export default function ExecutorLaunchEvidence({ evidence: e }: { evidence: ExecutorEvidence }) {
  if (e.launch_accredited === undefined) return null;
  return <div className="mt-2 space-y-1">
    <p>Propuesta: {e.launch_accredited ? e.direct_proposal ? 'registro directo' : 'inferida por beneficio confirmado' : 'sin acreditación; un contacto no acredita lanzamiento'}.</p>
    <p>Disponible: {date(e.launch_available_at)} · Límite de oportunidad: {date(e.launch_deadline_at)}.</p>
    <p>Lanzamiento directo: {date(e.first_direct_launch_at)} · Reserva de beneficio confirmado: {date(e.first_confirmed_reservation_at)}.</p>
    <p>{e.excluded ? 'Participación excluida del cálculo.' : e.launch_timely ? 'Suma oportunidad: hay evidencia dentro del plazo.' : e.launch_timing_unknown ? 'Fecha de propuesta no acreditada: no suma oportunidad; no demuestra que se enviara tarde.' : e.launch_accredited ? 'No hay evidencia de propuesta dentro del plazo: no suma oportunidad.' : 'Sin propuesta acreditada: no suma lanzamiento ni oportunidad.'}</p>
  </div>;
}
