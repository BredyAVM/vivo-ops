'use server';

import { getAuthContext } from '@/lib/auth';
import {
  isChange, isScope, isSnapshot, type Change, type Scope, type Snapshot,
} from '@/lib/first-contact/contract';

export async function firstContact(scope: Scope, change: Change | null): Promise<Snapshot | null> {
  if (process.env.VIVO_FIRST_CONTACT !== '1' || !isScope(scope) || scope.team !== 'advisor'
    || (change !== null && (!isChange(change) || change.answer?.channel === 'unknown'))) return null;
  try {
    const ctx = await getAuthContext();
    if (!ctx?.roles.includes('advisor')) return null;
    // The RPC checks current ownership again, including on reads and retries.
    const { data, error } = await ctx.supabase.rpc('crm_first_contact_v1', {
      p_scope: scope, p_change: change,
    });
    return !error && isSnapshot(data) ? data : null;
  } catch {
    return null;
  }
}
