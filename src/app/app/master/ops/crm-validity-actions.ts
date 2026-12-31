'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminContext, requireMasterOrAdminContext } from '@/lib/auth';

export type CrmOrderValidity = {
  memberId: number; playName: string; playStatus: string; scheduledOn: string | null;
  endsOn: string | null; fingerprint: string; authorizedThrough: string | null;
  reason: string | null; approvedAt: string | null; approvedBy: string | null;
  eligible: boolean; exceptionValid: boolean; canAuthorize: boolean;
  authorizationRoleAllowed: boolean;
};

export type RecoveryView = {
  orderId: number;
  brand: 'vivo' | 'muerdeme';
  creditCents: number;
  status: 'pending' | 'authorized' | 'replaced' | 'review' | 'outside_window';
  fingerprint?: string;
};

async function recoveryAdmin(orderId: number) {
  if (process.env.VIVO_B6_RECOVERY !== '1' || process.env.NEXT_PUBLIC_VIVO_B6_RECOVERY !== '1'
    || !Number.isSafeInteger(orderId) || orderId < 1) return null;
  const ctx = await requireAdminContext().catch(() => null);
  if (!ctx) return null;
  const { data, error } = await ctx.supabase.from('profiles').select('is_active').eq('id', ctx.user.id).maybeSingle();
  return !error && data?.is_active === true ? ctx.supabase : null;
}

export async function loadCrmRecoveryAction(orderId: number): Promise<RecoveryView | null> {
  const db = await recoveryAdmin(orderId);
  if (!db) return null;
  const { data, error } = await db.rpc('crm_b6_recovery_read_v1', { p_order: orderId });
  if (error) throw new Error('No se pudo verificar la conciliación.');
  if (!data || data.orderId !== orderId || !['vivo','muerdeme'].includes(data.brand)
    || !Number.isSafeInteger(data.creditCents) || data.creditCents < 1
    || !['pending','authorized','replaced','review','outside_window'].includes(data.status)
    || (data.status === 'pending' && !/^[0-9a-f]{32}$/.test(data.fingerprint))) return null;
  return { orderId, brand: data.brand, creditCents: data.creditCents, status: data.status,
    ...(data.status === 'pending' ? { fingerprint: data.fingerprint } : {}) };
}

export async function authorizeCrmRecoveryAction(input: {
  orderId: number; requestId: string; fingerprint: string; localFailure: boolean; reason: string;
}) {
  const db = await recoveryAdmin(input?.orderId);
  if (!db || input.localFailure !== true || typeof input.reason !== 'string'
    || input.reason.trim().length < 10 || input.reason.trim().length > 1000
    || !/^[0-9a-f]{32}$/.test(input.fingerprint)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)) return false;
  const { data, error } = await db.rpc('crm_b6_recovery_decide_v1', {
    p_order: input.orderId, p_request_id: input.requestId, p_fingerprint: input.fingerprint,
    p_local_failure: input.localFailure, p_reason: input.reason.trim(),
  });
  if (error || data?.id !== input.requestId || data?.recorded !== true) return false;
  revalidatePath('/app/master/ops');
  revalidatePath('/app/master/dashboard');
  return true;
}

export async function loadCrmOrderValidityAction(orderId: number) {
  const { supabase } = await requireMasterOrAdminContext();
  if (!Number.isSafeInteger(orderId) || orderId <= 0) throw new Error('Orden inválida.');
  const { data, error } = await supabase.rpc('crm_read_order_validity_v1', { p_order_id: orderId });
  if (error) throw new Error(error.message);
  return (data ?? []) as CrmOrderValidity[];
}

export async function authorizeCrmOrderValidityAction(input: {
  requestId: string; orderId: number; memberId: number; fingerprint: string;
  authorizedThrough: string; reason: string;
}) {
  try {
    const { supabase } = await requireAdminContext();
    if (!Number.isSafeInteger(input.orderId) || input.orderId <= 0 ||
      !Number.isSafeInteger(input.memberId) || input.memberId <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.authorizedThrough) ||
      input.reason.trim().length < 10 || input.reason.trim().length > 1000) {
      return { ok: false as const, message: 'Indica una fecha válida y explica el motivo (10 a 1000 caracteres).' };
    }
    const { error } = await supabase.rpc('crm_authorize_order_validity_v1', {
      p_request_id: input.requestId, p_order_id: input.orderId, p_member_id: input.memberId,
      p_fingerprint: input.fingerprint, p_authorized_through: input.authorizedThrough,
      p_reason: input.reason.trim(),
    });
    if (error) throw new Error(error.message);
    for (const path of ['/app/master/ops','/app/master/plays/exceptions','/app/master/dashboard','/app/admin','/app/counter','/app/advisor/orders']) revalidatePath(path);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : 'No se pudo autorizar la excepción.' };
  }
}
