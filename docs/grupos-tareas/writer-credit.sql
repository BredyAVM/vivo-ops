-- Development only. No public offer endpoint or permission. The native
-- transaction supplies the certified basket, never a discount or an arm.
begin;
create function app_private.crm_b6_writer_credit_v1(p_order bigint,p_extra jsonb,p_usd numeric,p_bs numeric)
returns jsonb language plpgsql volatile security invoker set search_path='' as $writer$
declare
  req jsonb:=(p_extra->'b6_request')-'expected'; pricing jsonb:=p_extra->'pricing';
  expected jsonb:=p_extra#>'{b6_request,expected}';
  mid bigint; cert uuid; bottle bigint; credit jsonb; receipt jsonb;
  usd numeric; bs numeric; pct numeric; rate numeric; old_header record;
  offer jsonb; target text; cents bigint; local_cents bigint;
begin
  if jsonb_typeof(req) is distinct from 'object' or jsonb_typeof(req->'memberId') is distinct from 'number'
     or (req->>'memberId')!~'^[1-9][0-9]{0,17}$' or jsonb_typeof(pricing) is distinct from 'object'
     or p_usd is null or p_bs is null or p_usd<>round(p_usd,2) or p_bs<>round(p_bs,2)
     or coalesce((pricing->>'invoice_tax_pct')::numeric,0)<>0
     or coalesce((p_extra#>>'{payment,client_fund_used_usd}')::numeric,0)<>0
  then raise exception 'Revisa la orden y las condiciones del beneficio.' using errcode='P6501';end if;
  mid:=(req->>'memberId')::bigint;
  rate:=(pricing->>'fx_rate')::numeric;
  pct:=coalesce((pricing->>'discount_pct')::numeric,0);
  select o.total_usd,o.total_bs_snapshot,o.extra_fields into strict old_header
    from public.orders o where o.id=p_order and o.status::text in ('created','queued','confirmed')
      and o.source::text in ('advisor','master') and exists(
        select from public.crm_play_members m join public.profiles pr on pr.id=auth.uid() and pr.is_active
        join public.user_roles ur on ur.user_id=pr.id
        where m.id=mid and m.client_id=o.client_id and m.advisor_id_snapshot=o.attributed_advisor_id
         and (ur.role in ('master','admin') or (ur.role='advisor' and o.source::text='advisor' and pr.id=o.attributed_advisor_id)));
  if rate is null or rate<=0 or rate::text in ('NaN','Infinity') or pct not between 0 and 100
    or (pct<>0 and not coalesce((pricing->>'discount_enabled')::boolean,false))
    or (old_header.extra_fields#>>'{pricing,fx_rate}')::numeric is distinct from rate
    or coalesce((old_header.extra_fields#>>'{pricing,discount_pct}')::numeric,0)<>pct
    or coalesce((old_header.extra_fields#>>'{pricing,invoice_tax_pct}')::numeric,0)<>0
    or (pricing ? 'b6_credit' and (pricing->'b6_credit' is distinct from old_header.extra_fields#>'{pricing,b6_credit}'
       or not exists(select from app_private.crm_b6_reservation_v1 where member_id=mid and order_id=p_order)))
  then raise exception 'Cambió la tasa, el crédito o el precio vigente.' using errcode='P6502';end if;
  if req ? 'entryId' then
    if req-array['memberId','entryId','variantKey']::text[]<>'{}'::jsonb
      or jsonb_typeof(req->'variantKey') is distinct from 'string'
      or jsonb_typeof(req->'entryId') is distinct from 'string' then raise no_data_found;end if;
    select c.id into strict cert from app_private.muerdeme_inventory_certificates c
      join public.order_items i on (i.order_id,i.id)=(c.order_id,c.order_item_id)
      where c.order_id=p_order and c.snapshot->>'status'='ready'
        and c.quote#>>'{selection,entryId}'=req->>'entryId'
        and c.quote#>>'{selection,variantKey}'=req->>'variantKey';
    select g#>>'{menuOffer,arm}' into strict target from public.crm_play_members m
      join app_private.crm_b6_play_v1 x on x.play_id=m.play_id and x.brand='muerdeme' and x.kind='benefit'
      join app_private.crm_b6_batch_v1 b on b.draft=x.draft
      join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
      join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=x.group_key
      where m.id=mid;
    if target='B' then
      -- Identical bottles have interchangeable physical stock. The earliest
      -- individual bottle bears the benefit. Any other quantity remains paid.
      select min(i.id) into bottle from public.order_items i join public.products p on p.id=i.product_id
        where i.order_id=p_order and i.product_id=222 and p.sku='COKE355ML' and i.qty=1
        and i.crm_play_member_id is null and i.reward_grant_id is null;
      if bottle is null then raise no_data_found;end if;
    elsif target is distinct from 'A' then raise no_data_found;end if;
  elsif req - 'memberId'<>'{}'::jsonb then raise no_data_found;end if;
  credit:=app_private.crm_b6_reserve_order_v1(p_order,mid,cert,bottle);
  if credit->>'state' is distinct from 'reserved' or credit->'writable' is distinct from 'false'::jsonb
     or credit->>'brand' is distinct from (case when cert is null then 'vivo' else 'muerdeme' end)
     or (credit->>'revision')::int is null or (credit->>'revision')::int<=0 then raise no_data_found;end if;
  select sum(i.line_total_usd),sum(i.line_total_bs_snapshot) into usd,bs
    from public.order_items i where i.order_id=p_order
    having bool_and(i.line_total_usd is not null and i.line_total_bs_snapshot is not null
      and i.line_total_usd>=0 and i.line_total_bs_snapshot>=0);
  cents:=(credit->>'creditCents')::bigint;
  local_cents:=(credit->>'creditBsCents')::bigint;
  if expected is not null and expected is distinct from jsonb_build_object('usd',cents,'bs',local_cents)
  then raise exception 'Cambió el importe del beneficio. Actualiza la orden antes de guardarla.' using errcode='P6505';end if;
  if usd-round(usd*pct/100,2) is distinct from p_usd or bs-round(bs*pct/100,2) is distinct from p_bs
    or (credit->>'baseCents')::bigint is distinct from 100*p_usd
    or (credit->>'baseBsCents')::bigint is distinct from 100*p_bs
    or cents is null or cents<=0 or cents>=100*p_usd or local_cents is null or local_cents<=0 or local_cents>=100*p_bs
    or local_cents<>round(rate*cents) or (credit->>'totalCents')::bigint is distinct from 100*p_usd-cents
  then raise exception 'El total no concilia con el beneficio.' using errcode='P6503';end if;
  receipt:=jsonb_build_object('memberId',mid,'revision',credit->'revision','brand',credit->'brand',
    'creditCents',cents,'creditBsCents',local_cents,'baseCents',(100*p_usd)::bigint,'totalCents',(100*p_usd)::bigint-cents);
  offer:=jsonb_build_object('b6_credit',receipt,'subtotal_usd',usd,'subtotal_bs',bs,
    'discount_amount_usd',usd-p_usd,'discount_amount_bs',bs-p_bs,
    'subtotal_after_discount_usd',p_usd-cents/100.0,'subtotal_after_discount_bs',p_bs-local_cents/100.0,
    'total_usd',p_usd-cents/100.0,'total_bs',p_bs-local_cents/100.0);
  return pricing||offer;
exception when no_data_found or too_many_rows then
  raise exception 'No se pudo verificar el beneficio en este pedido.' using errcode='P6504';
end $writer$;
revoke all on function app_private.crm_b6_writer_credit_v1(bigint,jsonb,numeric,numeric)
  from public,anon,authenticated,service_role;
commit;
