'use server';

import { revalidatePath } from 'next/cache';
import { requireMasterOrAdminContext } from '@/lib/auth';
import { normalizeClientContact, clientContactFailure, type MasterClientContact } from '@/lib/clients/contact-edit';

export async function saveMasterClientContactAction(input: {
  clientId: number; fullName: string; phone: string; notes: string; expectedUpdatedAt: string | null;
}) {
  try {
    const { supabase } = await requireMasterOrAdminContext();
    if (!Number.isSafeInteger(input.clientId) || input.clientId <= 0) throw new Error('El cliente no es válido.');
    const contact = normalizeClientContact(input);
    const { data, error } = await supabase.rpc('master_update_client_contact_v1', {
      p_client_id: input.clientId, p_full_name: contact.fullName, p_phone: contact.phone,
      p_notes: contact.notes, p_expected_updated_at: input.expectedUpdatedAt,
    });
    if (error) {
      if (error.code === '23505') throw new Error('El teléfono ya pertenece a otro cliente. Revisa la ficha existente antes de guardar.');
      throw error;
    }
    if (!data || Number(data.id) !== input.clientId) throw new Error('No se pudo verificar el cliente guardado. Recarga la ficha.');
    // The transaction has committed; refresh failures must not suggest retrying the write.
    try {
      for (const path of ['/app/master/ops/clients', '/app/master/ops', '/app/admin/clientes/' + input.clientId,
        '/app/advisor/clients', '/app/advisor/clients/' + input.clientId]) revalidatePath(path);
    } catch (error) { console.warn('Client contact saved; refresh failed', error); }
    return { ok: true as const, client: data as MasterClientContact };
  } catch (error) {
    console.warn('Master client contact update failed', error);
    return clientContactFailure(error);
  }
}
