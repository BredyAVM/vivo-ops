import AdvisorOrderComposer, { type ClientRow } from './AdvisorOrderComposer';
import { getAuthContext } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { readEventBudgetPayload } from '@/lib/events/event-budget';
import { loadAdvisorCrmOrderContext } from '@/lib/crm/advisor-order-context';
import type { AdvisorCrmOrderContext } from '@/lib/crm/advisor-order-context-types';
import { savedDraftCrmMemberId } from '@/lib/crm/order-benefit-preservation';

type SearchParams = Promise<{
  fromOrder?: string;
  duplicateFrom?: string;
  draftId?: string;
  client?: string;
  playMember?: string;
  contactRef?: string;
  contactBrand?: string;
}>;

export default async function AdvisorNewOrderPage({
  searchParams,
}: {
  searchParams?: SearchParams;
}) {
  const params = (await searchParams) ?? {};
  const fromOrder = Number(params.fromOrder || 0);
  const duplicateFrom = Number(params.duplicateFrom || 0);
  const draftId = Number(params.draftId || 0);
  const requestedClientId = Number(params.client || 0);
  const requestedPlayMemberId = Number(params.playMember || 0);
  let initialDraft = null;
  let initialClient: ClientRow | null = null;
  let initialCrmContext: AdvisorCrmOrderContext | null = null;

  if (Number.isFinite(draftId) && draftId > 0 && !fromOrder && !duplicateFrom) {
    const ctx = await getAuthContext();
    if (ctx) {
      const { data } = await ctx.supabase
        .from('advisor_order_drafts')
        .select(
          'id, status, title, client_id, client_snapshot, new_client_snapshot, payload, quote_text, total_usd, total_bs, fx_rate, quoted_at, updated_at'
        )
        .eq('id', draftId)
        .eq('advisor_user_id', ctx.user.id)
        .in('status', ['draft', 'quoted'])
        .maybeSingle();

      if (data && readEventBudgetPayload(data.payload)) {
        redirect(`/app/advisor/drafts/${draftId}`);
      }
      initialDraft = data;
      if (data?.client_id) {
        try {
          const memberId = savedDraftCrmMemberId(data.payload?.items);
          if (memberId) initialCrmContext = await loadAdvisorCrmOrderContext({
            supabase: ctx.supabase, advisorUserId: ctx.user.id,
            clientId: Number(data.client_id), playMemberId: memberId,
          });
        } catch (error) {
          // The editor retains the saved gift and blocks submitting it without
          // a verified membership. Never recover by substituting a paid product.
          console.warn('No se pudo recuperar la jugada del borrador.', error instanceof Error ? error.message : error);
        }
      }
    }
  }

  if (
    Number.isFinite(requestedClientId) && requestedClientId > 0
    && !fromOrder && !duplicateFrom && !initialDraft
  ) {
    const ctx = await getAuthContext();
    if (ctx) {
      try {
        initialCrmContext = await loadAdvisorCrmOrderContext({
          supabase: ctx.supabase,
          advisorUserId: ctx.user.id,
          clientId: requestedClientId,
          playMemberId: Number.isFinite(requestedPlayMemberId) && requestedPlayMemberId > 0
            ? requestedPlayMemberId
            : null,
        });
      } catch (error) {
        console.warn(
          'No se pudo precargar la jugada del cliente.',
          error instanceof Error ? error.message : error,
        );
      }
      if (initialCrmContext) initialClient = initialCrmContext.client as ClientRow;

      if (!initialClient) {
        const { data: client } = await ctx.supabase
          .from('clients')
          .select(`
            id, full_name, phone, client_type, fund_balance_usd, recent_addresses,
            billing_company_name, billing_tax_id, billing_address, billing_phone,
            delivery_note_name, delivery_note_document_id, delivery_note_address, delivery_note_phone
          `)
          .eq('id', requestedClientId)
          .maybeSingle();
        if (client) initialClient = client as ClientRow;
      }
    }
  }

  const existingOrderId = Number.isFinite(fromOrder) && fromOrder > 0 ? fromOrder : null;
  const session = process.env.VIVO_FIRST_CONTACT === '1' && existingOrderId === null
    ? await getAuthContext() : null;
  const firstContactRequired = !!session?.roles.includes('advisor')
    && (await session.supabase.rpc('advisor_contact_enabled_v1')).data === true;
  const { contactRef, contactBrand } = params;
  const firstContactLink = firstContactRequired && !duplicateFrom && !draftId
    && initialClient && Number(initialClient.id) === requestedClientId
    && typeof contactRef === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(contactRef)
    && (contactBrand === 'vivo' || contactBrand === 'muerdeme')
    ? { reference: contactRef, brand: contactBrand } as const
    : null;

  return (
    <AdvisorOrderComposer
      key={firstContactRequired ? JSON.stringify([initialClient?.id, draftId, duplicateFrom, firstContactLink]) : undefined}
      firstContactRequired={firstContactRequired}
      initialFirstContactLink={firstContactLink}
      existingOrderId={existingOrderId}
      templateOrderId={Number.isFinite(duplicateFrom) && duplicateFrom > 0 ? duplicateFrom : null}
      initialDraft={initialDraft}
      initialClient={initialClient}
      initialCrmContext={initialCrmContext}
    />
  );
}
