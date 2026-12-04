import 'server-only';
import { requireMasterOrAdminContext } from '@/lib/auth';
import { searchClientSummaries } from '@/lib/search/client-search';
import { normalizeRemoteSearchValue } from '@/lib/search/normalize-search';
import type { MasterClientContact } from '@/lib/clients/contact-edit';

export async function loadMasterClientDirectory(query: string, clientId: number | null) {
  const { supabase } = await requireMasterOrAdminContext();
  const q = normalizeRemoteSearchValue(query).slice(0, 120);
  if (clientId !== null && (!Number.isSafeInteger(clientId) || clientId <= 0)) throw new Error('Cliente inválido.');
  const [clients, result] = await Promise.all([
    q.length >= 2 ? searchClientSummaries(supabase, q, 20) : Promise.resolve([]),
    clientId === null ? Promise.resolve({ data: null, error: null }) : supabase.from('clients')
      .select('id,full_name,phone,notes,updated_at,client_type,is_active').eq('id', clientId).maybeSingle(),
  ]);
  if (result.error) throw new Error('No se pudo cargar la ficha del cliente.');
  const row = result.data;
  const client: MasterClientContact | null = row ? {
    id: Number(row.id), full_name: row.full_name ?? '', phone: row.phone ?? null,
    notes: row.notes ?? null, updated_at: row.updated_at ?? null,
    client_type: row.client_type ?? null, is_active: row.is_active ?? null,
  } : null;
  return { clients, client };
}
