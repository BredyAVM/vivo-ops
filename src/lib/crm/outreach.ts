export type OutreachState = {
  workflow_status: string;
  benefit_status: string;
  contacted_at: string | null;
  responded_at: string | null;
  play_launched_at: string | null;
  next_follow_up_at: string | null;
  request: 'pending' | 'approved' | 'rejected' | null;
  orderId: number | null;
};

// A saved reservation records all three steps. Only delivery counts as an application.
export function outreachState(m: OutreachState) {
  const reserved = m.benefit_status === 'reserved';
  const redeemed = m.benefit_status === 'redeemed';
  const orderEvidence = reserved || redeemed;
  const contacted = orderEvidence || Boolean(m.contacted_at);
  const answered = orderEvidence || Boolean(m.responded_at);
  const launched = orderEvidence || Boolean(m.play_launched_at);
  const removed = m.workflow_status === 'removed';
  const blocked = removed || m.request === 'pending' || m.benefit_status !== 'available'
    || ['closed','not_applicable','converted'].includes(m.workflow_status);
  const reaction = m.workflow_status === 'accepted' ? 'Le interesa'
    : m.workflow_status === 'not_interested' ? 'No le interesa'
    : m.workflow_status === 'follow_up_scheduled' ? (m.next_follow_up_at ? 'Seguimiento' : 'Más tarde')
    : m.workflow_status === 'unreachable' ? 'Sin respuesta' : null;
  const outcome = redeemed ? 'Aplicada' : reserved ? 'Reservada' : removed ? 'Retirado'
    : m.request === 'pending' ? 'En revisión' : m.orderId ? 'Sin canje'
    : m.workflow_status === 'closed' ? 'Cerrado' : reaction || (answered ? 'Respondió' : '—');
  return { reserved, redeemed, contacted, answered, launched, removed, blocked, reaction, outcome,
    step: launched ? 'Lanzada' : contacted ? 'Saludado' : 'Pendiente',
    pending: !blocked && !contacted && !launched,
    propose: !blocked && contacted && !launched };
}
