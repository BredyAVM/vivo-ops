'use server';

import { revalidatePath } from 'next/cache';
import { requireMasterOrAdminContext } from '@/lib/auth';
import { paymentActionFailure } from '@/lib/payments/action-result';
import { sendPushToAdvisorDevices } from '@/lib/push';

/** No service client: the tasting lifecycle must see the authenticated actor. */
export async function returnMasterOpsOrderToAdvisorAction(input: {
  orderId: number;
  reason: string;
  recalculatePricing?: boolean;
}) {
  let receipt: { orderId: number; replayed: boolean; advisorUserId?: string; payload?: Record<string, unknown> };
  try {
    const { supabase } = await requireMasterOrAdminContext();
    if (!Number.isSafeInteger(input.orderId) || input.orderId <= 0) {
      throw new Error('La orden no es válida.');
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 1200) {
      throw new Error('Indica un motivo de devolución de hasta 1200 caracteres.');
    }
    const { data, error } = await supabase.rpc('master_ops_return_to_advisor_v1', {
      p_order_id: input.orderId,
      p_reason: reason,
      p_recalculate_pricing: input.recalculatePricing === true,
    });
    if (error) throw error;
    if (!data || data.ok !== true || Number(data.orderId) !== input.orderId || typeof data.replayed !== 'boolean') {
      throw new Error('No se pudo comprobar la devolución. Actualiza la orden antes de reintentar.');
    }
    receipt = data;
  } catch (error) {
    console.warn('Master Ops return to advisor failed', error);
    return paymentActionFailure(error, 'No se pudo devolver el pedido al asesor. Actualiza la orden e inténtalo nuevamente.');
  }

  // The command already committed status, history and inbox recipients. A push
  // or refresh failure must not turn that success into an apparent rejection.
  if (!receipt.replayed && receipt.advisorUserId) {
    try {
      await sendPushToAdvisorDevices({
        advisorUserId: receipt.advisorUserId,
        orderId: receipt.orderId,
        eventType: 'order_returned_to_review',
        title: 'Pedido devuelto: corrección requerida',
        body: 'El pedido fue devuelto y requiere corrección.',
        payload: receipt.payload,
        tag: `advisor-order-${receipt.orderId}-order_returned_to_review`,
      });
    } catch (error) {
      console.warn('Master Ops return committed; advisor push failed', error);
    }
  }
  try {
    for (const path of ['/app/master/ops', '/app/admin/ordenes', '/app/advisor',
      '/app/advisor/orders', '/app/advisor/inbox', '/app/kitchen']) revalidatePath(path);
  } catch (error) {
    console.warn('Master Ops return committed; refresh failed', error);
  }
  return { ok: true as const, orderId: receipt.orderId, replayed: receipt.replayed };
}
