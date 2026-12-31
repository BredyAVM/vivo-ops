'use server';

import { requireAuthContext } from '@/lib/auth';
import { b6PreviewArgs, orderPreviewEnabled, parseB6Preview } from './b6-order';
import type { B6Input, B6Preview } from './b6-order-contract';

export async function previewB6OrderAction(input: B6Input):Promise<B6Preview|null> {
  if (!orderPreviewEnabled()) return null;
  const {user,roles,supabase}=await requireAuthContext();
  const delegated=roles.includes('master')||roles.includes('admin');
  if (!delegated&&!roles.includes('advisor')) return null;
  const {data,error}=await supabase.rpc('crm_b6_order_preview_v1',b6PreviewArgs(input,user.id,delegated));
  if (error) throw new Error('No se pudo consultar el beneficio. Vuelve a revisar la orden.');
  return parseB6Preview(data);
}
