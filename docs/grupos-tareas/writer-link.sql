-- Local B6 integration candidate. No live grants or enablement. Preserve both
-- existing function signatures, owners, invoker mode and ordinary branches.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_finish_created_v1(oid_in bigint,request_id uuid)
returns void language plpgsql volatile security definer set search_path='' as $finish$
declare
 o public.orders%rowtype; next_price jsonb; actual record;
begin
 select * into strict o from public.orders
 where id=oid_in and created_by_user_id=auth.uid() and request_id is not null
   and source::text='advisor' and status::text='created'
   and ((advisor_creation_idempotency_key=request_id and attributed_advisor_id=auth.uid()
     and not extra_fields ? 'b6_delegated_advisor' and public.has_role('advisor'))
    or (advisor_creation_idempotency_key is null and public.is_master_or_admin()
        and attributed_advisor_id=(extra_fields->>'b6_delegated_advisor')::uuid
        and exists(select from public.profiles pr join public.user_roles ur on ur.user_id=pr.id
          where pr.id=orders.attributed_advisor_id and pr.is_active and ur.role='advisor')
        and exists(select from app_private.order_first_contact_v1 fc
          where fc.order_id=orders.id and fc.actor_id=auth.uid() and fc.advisor_id=orders.attributed_advisor_id
            and fc.team='master' and fc.source='automatic' and fc.initiator='client')))
   and extra_fields ? 'b6_request' and extra_fields#>'{pricing,b6_credit}' is null
   -- INSERT runs in a subtransaction for order number collision retries.
   -- Only an uncommitted row of this session can be visible here.
   and pg_xact_status(xmin::text::xid8)='in progress'
 for update;
 next_price:=app_private.crm_b6_writer_credit_v1(o.id,o.extra_fields,o.total_usd,o.total_bs_snapshot);
 update public.orders set
     total_usd=(next_price->>'total_usd')::numeric,
     total_bs_snapshot=(next_price->>'total_bs')::numeric,
     advisor_creation_idempotency_key=request_id,
     extra_fields=jsonb_set(o.extra_fields-'b6_request'-'b6_delegated_advisor','{pricing}',next_price)
   where id=o.id returning total_usd,total_bs_snapshot,extra_fields into strict actual;
 if actual.total_usd is distinct from (next_price->>'total_usd')::numeric
   or actual.total_bs_snapshot is distinct from (next_price->>'total_bs')::numeric
   or actual.extra_fields->'pricing' is distinct from next_price
 then raise exception 'No se confirmó el total del beneficio.' using errcode='P6510';end if;
exception when no_data_found or too_many_rows then
 raise exception 'Revisa el pedido antes de aplicar el beneficio.' using errcode='P6511';
end $finish$;
revoke all on function app_private.crm_b6_finish_created_v1(bigint,uuid) from public,anon,authenticated,service_role;

-- Keep the public creator SECURITY INVOKER. Narrow the private transition to
-- the creation event in its transaction. Remove the transient marker before
-- storage. No schema usage or private execution granted to the advisor.
create function app_private.crm_b6_finish_event_v1() returns trigger
language plpgsql security definer set search_path='' as $event$
begin
 if new.actor_user_id is distinct from auth.uid() or new.payload->'b6_finalize' is distinct from 'true'::jsonb
    or new.payload->>'source' is distinct from 'advisor'
 then raise exception 'No se pudo validar la orden.' using errcode='42501';end if;
 perform app_private.crm_b6_finish_created_v1(new.order_id,(new.payload->>'advisor_creation_idempotency_key')::uuid);
 new.payload:=new.payload-'b6_finalize';
 return new;
end $event$;
revoke all on function app_private.crm_b6_finish_event_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_finish_event before insert on public.order_timeline_events
 for each row when (new.event_type='order_created' and new.payload ? 'b6_finalize')
 execute function app_private.crm_b6_finish_event_v1();

-- Keep the receipt invariant when an older client edits an open promise or
-- the app is rolled back. Check the final header after item pricing settles.
create function app_private.crm_b6_protect_receipt_v1() returns trigger
language plpgsql security definer set search_path='' as $guard$
begin
 if not exists(select from public.orders o join app_private.crm_b6_reservation_v1 r on r.order_id=o.id
     where o.id=new.id and not (o.extra_fields ?| array['b6_request','b6_delegated_advisor'])
       and app_private.crm_b6_receipt_matches_v1(r)) then
    raise exception 'Actualiza la orden. El beneficio y su comprobante deben conservarse.' using errcode='P6516';
 end if;
 return null;
end $guard$;
revoke all on function app_private.crm_b6_protect_receipt_v1() from public,anon,authenticated,service_role;
create constraint trigger crm_b6_credit_on_create after insert on public.orders
 deferrable initially deferred for each row
 when (new.extra_fields ?| array['b6_request','b6_delegated_advisor'] or new.extra_fields#>'{pricing,b6_credit}' is not null)
 execute function app_private.crm_b6_protect_receipt_v1();
create constraint trigger crm_b6_credit_on_edit after update on public.orders
 deferrable initially deferred for each row
 when (old.extra_fields#>'{pricing,b6_credit}' is not null or new.extra_fields#>'{pricing,b6_credit}' is not null
       or new.extra_fields ?| array['b6_request','b6_delegated_advisor'])
 execute function app_private.crm_b6_protect_receipt_v1();

do $link$
declare
 create_id regprocedure:='public.advisor_create_order_atomic_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint)'::regprocedure;
 edit_id regprocedure:='app_private.update_order_core_atomic_v1(bigint,timestamptz,jsonb,jsonb)'::regprocedure;
 src text:=replace(pg_get_functiondef(create_id),chr(13),'');
 upd text:=replace(pg_get_functiondef(edit_id),chr(13),'');
 new_marker text:='  v_schedule := case';
 event_marker text:=$anchor$      'advisor_creation_idempotency_key', p_request_id
    ),$anchor$;
 confirm_marker text:='  select order_row.total_usd, order_row.total_bs_snapshot';
 actor_marker text:=$anchor$  if v_uid is null or not public.has_role('advisor') then$anchor$;
 advisor_marker text:=$anchor$        'advisor',
        v_uid,
        p_fulfillment,$anchor$;
 request_marker text:=$anchor$        p_request_id,
        v_request_hash$anchor$;
 edit_marker text:='  v_tax_usd := pg_catalog.round(v_after_discount_usd * v_tax_pct / 100, 2);';
begin
 if (select prosecdef from pg_proc where oid=create_id) or not (select prosecdef from pg_proc where oid=edit_id)
   or (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=create_id)<>'71d146289c48745a161b62ec31f92ffa'
   or (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=edit_id)<>'9eae870c2d411100fb587b96858c63ce'
   or strpos(src,'crm_b6_')>0 or strpos(upd,'crm_b6_')>0
   or array_length(string_to_array(src,new_marker),1)<>2
   or array_length(string_to_array(src,event_marker),1)<>2
   or array_length(string_to_array(src,confirm_marker),1)<>2
   or array_length(string_to_array(src,actor_marker),1)<>2
   or array_length(string_to_array(src,advisor_marker),1)<>2
   or array_length(string_to_array(src,request_marker),1)<>2
   or array_length(string_to_array(upd,edit_marker),1)<>2
   or position('insert into public.order_items' in src)=0
   or position('insert into public.order_items' in src)>position(new_marker in src)
   or position(new_marker in src)>position('select order_row.total_usd' in src)
   or position('v_after_discount_bs := pg_catalog.round(v_subtotal_bs - v_discount_bs, 2);' in upd)=0
   or position(edit_marker in upd)>position('v_previous_fund :=' in upd)
 then raise exception 'Revisar versión de los escritores existentes.' using errcode='P6512';end if;
 -- A Master must select an advisor, never impersonate one. Keep auth.uid()
 -- as creator, timeline actor, request lock and replay owner. Let the existing
 -- B2 automatic trigger run during insert, then seal the request key inside
 -- the same transaction. No draft conversion or walk-in via this path.
 src:=replace(src,actor_marker,$delegation$
  if p_extra_fields ? 'b6_delegated_advisor' then
    if v_uid is null or public.is_master_or_admin() is not true
       or p_draft_id is not null or p_extra_fields ?| array['counter','event_budget','event_extension']
       or p_extra_fields#>'{ui,quote_only}' is distinct from 'false'::jsonb
       or jsonb_typeof(p_extra_fields->'b6_request') is distinct from 'object'
       or jsonb_typeof(p_extra_fields->'b6_delegated_advisor') is distinct from 'string'
    then raise exception 'Revisa el asesor y la modalidad de la orden.' using errcode='42501';end if;
  elsif v_uid is null or not public.has_role('advisor') then$delegation$);
 src:=replace(src,advisor_marker,$advisor$        'advisor',
        case when p_extra_fields ? 'b6_delegated_advisor' then (p_extra_fields->>'b6_delegated_advisor')::uuid else v_uid end,
        p_fulfillment,$advisor$);
 src:=replace(src,request_marker,$key$        case when p_extra_fields ? 'b6_delegated_advisor' then null else p_request_id end,
        v_request_hash$key$);
 src:=replace(src,event_marker,$event$      'advisor_creation_idempotency_key', p_request_id
    ) || case when p_extra_fields ? 'b6_request' then '{"b6_finalize":true}'::jsonb else '{}'::jsonb end,$event$);
 src:=replace(src,confirm_marker,$check$
  if p_extra_fields ? 'b6_request' and not exists(
    select from public.orders o where o.id=v_order_id and o.advisor_creation_idempotency_key=p_request_id
      and not (o.extra_fields ? 'b6_request')
      and o.extra_fields#>'{pricing,b6_credit,memberId}'=p_extra_fields#>'{b6_request,memberId}'
      and to_jsonb(o.total_usd*100)=o.extra_fields#>'{pricing,b6_credit,totalCents}')
  then raise exception 'No se guardó el recibo del beneficio.' using errcode='P6515';end if;
$check$||confirm_marker);
 execute replace(src,new_marker,$create$
  if p_extra_fields#>'{pricing,b6_credit}' is not null then
    raise exception 'El comprobante se genera al guardar.' using errcode='P6513';
  end if;
$create$||new_marker);
 -- The Master audit must use the same net receipt as the updated order.
 if array_length(string_to_array(upd,$result$'last_modified_at', v_now
  );$result$),1)<>2 then raise exception 'Revisar respuesta del editor.' using errcode='P6512';end if;
 upd:=replace(upd,$result$'last_modified_at', v_now
  );$result$,$result$'last_modified_at', v_now
  ) || case when v_pricing ? 'b6_credit' then jsonb_build_object('b6_pricing',v_pricing) else '{}'::jsonb end;$result$);
 execute replace(upd,edit_marker,$edit$
  if v_extra ? 'b6_request' or v_order.extra_fields#>'{pricing,b6_credit}' is not null
     or v_extra#>'{pricing,b6_credit}' is not null then
    if not (v_extra ? 'b6_request') or v_new_client_id is distinct from v_order.client_id
      or v_new_source is distinct from v_order.source::text
      or v_new_advisor_id is distinct from v_order.attributed_advisor_id
      or v_new_status is distinct from v_order.status::text
      or v_extra->'schedule' is distinct from v_order.extra_fields->'schedule'
      or (v_order.extra_fields#>'{pricing,b6_credit}' is not null and
        v_order.extra_fields#>'{pricing,b6_credit,memberId}' is distinct from v_extra#>'{b6_request,memberId}')
    then raise exception 'Actualiza la orden antes de editar el beneficio.' using errcode='P6514';end if;
    v_pricing:=app_private.crm_b6_writer_credit_v1(p_order_id,v_extra,v_after_discount_usd,v_after_discount_bs);
    v_after_discount_usd:=(v_pricing->>'total_usd')::numeric;
    v_after_discount_bs:=(v_pricing->>'total_bs')::numeric;
    v_extra:=v_extra-'b6_request';
  end if;
$edit$||edit_marker);
end $link$;
commit;
