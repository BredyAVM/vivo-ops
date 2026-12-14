'use server';

import { revalidatePath } from 'next/cache';
import { requireMasterOrAdminContext } from '@/lib/auth';

export type InvoiceCompany = { company: string; rif: string; address: string; phone: string };
export type InvoicePreview = {
  orderId: number; baseUsd: number; taxUsd: number; totalUsd: number;
  taxPct: number; pendingUsd: number; reportsUsd: number;
  companies: InvoiceCompany[]; version: string;
};

async function invoice(orderId: number, request: (InvoiceCompany & { version: string }) | null) {
  const { supabase } = await requireMasterOrAdminContext();
  if (!Number.isSafeInteger(orderId) || orderId <= 0) throw new Error('Selecciona una orden válida.');
  const { data, error } = await supabase.rpc('delivered_order_invoice_v1', {
    p_order_id: orderId, p_request: request,
  });
  if (error) throw new Error(['P0001','22023','40001','42501'].includes(error.code)
    ? error.message : 'No se pudo procesar la solicitud. Actualiza la orden y revisa los datos.');
  return data;
}

export async function previewDeliveredInvoice(orderId: number) {
  try {
    const data = await invoice(orderId, null);
    if (!data?.version || !Array.isArray(data.companies) || data.orderId !== orderId) throw new Error('Actualiza la orden.');
    return { ok: true as const, preview: data as InvoicePreview };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'No se pudo consultar la orden.' };
  }
}

export async function requestDeliveredInvoice(orderId: number, version: string, profile: InvoiceCompany) {
  try {
    if (!version || !profile) throw new Error('Vuelve a abrir la factura.');
    const { company, rif, address, phone } = profile;
    const data = await invoice(orderId, { version, company, rif, address, phone });
    if (data?.saved !== true) throw new Error('Revisa el estado de la factura antes de intentar de nuevo.');
    for (const path of ['/app/admin', '/app/master', '/app/advisor', '/app/commissions']) revalidatePath(path, 'layout');
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'No se pudo solicitar la factura.' };
  }
}
