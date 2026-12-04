import { normalizePhoneDetailed } from '../phone/normalize-phone';

export type MasterClientContact = {
  id: number;
  full_name: string;
  phone: string | null;
  notes: string | null;
  updated_at: string | null;
  client_type: string | null;
  is_active: boolean | null;
};

export function normalizeClientContact(input: { fullName: string; phone: string; notes: string }) {
  const fullName = String(input.fullName ?? '').trim();
  const rawPhone = String(input.phone ?? '').trim();
  const notes = String(input.notes ?? '').trim();
  if (!fullName || fullName.length > 160) throw new Error('El nombre del cliente debe tener entre 1 y 160 caracteres.');
  if (rawPhone.length > 80) throw new Error('El teléfono es demasiado largo.');
  const phone = normalizePhoneDetailed(rawPhone);
  if (rawPhone && !phone.isValid) throw new Error('El teléfono no es válido. Usa el número completo, con código de país si es internacional.');
  if (notes.length > 2000) throw new Error('Las notas del cliente admiten hasta 2000 caracteres.');
  return { fullName, phone: phone.e164, notes: notes || null };
}

export function clientContactFailure(error: unknown) {
  const message = error instanceof Error ? error.message : error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  if (/No autenticado|No autorizado/.test(message)) return { ok: false as const, message: 'Tu sesión no permite editar clientes. Inicia sesión como Máster o Administración.' };
  const business = /^(El (cliente|nombre|teléfono) |Las notas |La ficha del cliente |No se pudo (guardar|verificar) el cliente)/.test(message);
  const technical = /SQL|postgres|constraint|schema|stack|Server Components|Minified React/i.test(message);
  return { ok: false as const, message: business && !technical ? message : 'No se pudieron guardar los datos del cliente. Recarga la ficha antes de reintentar.' };
}
