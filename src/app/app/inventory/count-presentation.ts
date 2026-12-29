export const inventoryCountKindLabels: Record<string, string> = {
  opening: 'Apertura física',
  shift_change: 'Conteo por turno',
  requested: 'Conteo solicitado',
  recount: 'Reconteo',
  periodic: 'Conteo periódico',
};

export function inventoryCountFolio(countId: number) {
  return `INV-${String(countId).padStart(4, '0')}`;
}

export type RecountAttribution = {
  source: 'system' | 'person' | 'unknown';
  requestedByName: string | null;
  performedByName: string | null;
  submitted: boolean;
  reason: string | null;
};

export function inventoryCountProfileName(value: unknown): string | null {
  const profile = Array.isArray(value) ? value[0] : value;
  if (!profile || typeof profile !== 'object' || !('full_name' in profile)) return null;
  return typeof profile.full_name === 'string' ? profile.full_name.trim() || null : null;
}

/** Existing automatic-recount RPCs persist these markers in notes. Their
 * requested_by_user_id is the triggering operator, NOT a manual requester.
 * Keep this read-only interpretation compatible with historical records. */
export function inventoryRecountAttribution(count: {
  count_kind: string;
  notes?: string | null;
  submitted_at?: string | null;
  requested_by?: unknown;
  submitted_by?: unknown;
}): RecountAttribution | null {
  if (count.count_kind !== 'recount') return null;
  const notes = count.notes?.trim() ?? '';
  const beverageAutomatic = notes.startsWith('Segunda verificación ciega automática de bebidas');
  const legacyAutomatic = notes.split('\n')[0] === 'Segunda verificación ciega automática de las diferencias del conteo padre.';
  const automatic = beverageAutomatic || legacyAutomatic;
  const requester = inventoryCountProfileName(count.requested_by);
  return {
    source: automatic ? 'system' : requester ? 'person' : 'unknown',
    requestedByName: automatic ? null : requester,
    performedByName: count.submitted_at ? inventoryCountProfileName(count.submitted_by) : null,
    submitted: Boolean(count.submitted_at),
    reason: beverageAutomatic ? 'Diferencia detectada en bebidas'
      : legacyAutomatic ? 'Diferencia detectada en el conteo inicial' : null,
  };
}

export function inventoryCountVisibleNotes(count: { count_kind: string; notes?: string | null }) {
  const visible = count.notes?.replace(
    /^\[void_pending_v1:(\d+)\] Anulación sin aplicar · ([\d :-]+) · [0-9a-f-]{36} · /gm,
    (_, id, date) => `Anulación sin aplicar · ${inventoryCountFolio(Number(id))} · ${date} · `,
  );
  if (inventoryRecountAttribution(count)?.source !== 'system') return visible ?? null;
  // The generated first line is already explained by the attribution badge.
  // Preserve any later operator/reviewer observations.
  return visible?.split('\n').slice(1).join('\n').trim() || null;
}

function formatBusinessDate(value: string) {
  const date = new Date(`${value}T12:00:00-04:00`);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat('es-VE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'America/Caracas',
  }).format(date);
}

function formatCreatedMoment(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'fecha no disponible';
  return new Intl.DateTimeFormat('es-VE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Caracas',
  }).format(date);
}

function formatCreatedTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'hora no disponible';
  return new Intl.DateTimeFormat('es-VE', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Caracas',
  }).format(date);
}

export function inventoryCountTitle(input: {
  countKind: string;
  createdAt: string;
  shiftBusinessDate?: string | null;
}) {
  const kind = inventoryCountKindLabels[input.countKind] ?? 'Conteo de inventario';
  if (input.countKind === 'shift_change' && input.shiftBusinessDate) {
    return `${kind} · ${formatBusinessDate(input.shiftBusinessDate)} · ${formatCreatedTime(input.createdAt)}`;
  }
  return `${kind} · ${formatCreatedMoment(input.createdAt)}`;
}
