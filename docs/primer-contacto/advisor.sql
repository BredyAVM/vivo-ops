-- Wrap the existing invoker, preserving order RLS, draft conversion and request keys.
-- The request context is transaction-local. Never put it in the header, items or timeline.
create function public.advisor_create_order_contact_v1(
  p_request_id uuid, p_client_id bigint, p_fulfillment public.fulfillment_type,
  p_total_usd numeric, p_total_bs_snapshot numeric, p_delivery_address text,
  p_receiver_name text, p_receiver_phone text, p_notes text, p_extra_fields jsonb,
  p_items jsonb, p_draft_id bigint, p_initiator text, p_contact_ref uuid, p_contact_brand text
) returns jsonb language plpgsql security invoker set search_path='' as $cmd$
declare
  result jsonb;
begin
  if coalesce(p_initiator,'') not in ('client','advisor')
    or (p_contact_ref is null)<>(p_contact_brand is null)
    or (p_contact_brand is not null and p_contact_brand not in ('vivo','muerdeme')) then
    raise exception 'Revisa quién inició el contacto.' using errcode='22023';
  end if;
  perform set_config('vivo.first_contact', jsonb_build_object(
   'request',p_request_id,'who',p_initiator,'ref',p_contact_ref,'brand',p_contact_brand)::text,true);
  result:=public.advisor_create_order_atomic_v1(
    p_request_id,p_client_id,p_fulfillment,p_total_usd,p_total_bs_snapshot,p_delivery_address,
    p_receiver_name,p_receiver_phone,p_notes,p_extra_fields,p_items,p_draft_id);
  perform set_config('vivo.first_contact','',true);
  -- Replays never insert a header. The original response is immutable.
  return result;
end $cmd$;
revoke all on function public.advisor_create_order_contact_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.advisor_create_order_contact_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint,text,uuid,text) to authenticated;

create function app_private.capture_advisor_contact_v1() returns trigger
language plpgsql security definer set search_path='' as $capture$
declare
  actor uuid:=auth.uid();
  ctx jsonb:=nullif(current_setting('vivo.first_contact',true),'')::jsonb;
  ref uuid:= (ctx->>'ref')::uuid;
  brand text:=ctx->>'brand';
  snapshot jsonb;
begin
  perform 1 from app_private.contact_switch_v1 where enabled for share;
  if not found then
    if ctx is not null then raise exception 'El formulario cambió. Actualiza la página antes de guardar.'; end if;
    return new;
  end if;
  if actor is null or new.created_by_user_id is distinct from actor
    or new.attributed_advisor_id is distinct from actor or new.source::text is distinct from 'advisor'
    or not exists(select 1 from public.profiles p join public.user_roles r on p.id=r.user_id
      where p.id=actor and p.is_active and r.role::text='advisor') then
    raise exception 'Sesión de asesor inválida.' using errcode='42501';
  end if;
  if ctx->>'request' is distinct from new.advisor_creation_idempotency_key::text
    or coalesce(ctx->>'who','') not in ('client','advisor') then
    raise exception 'Actualiza la página y selecciona quién inició el contacto.' using errcode='22023';
  end if;
  if ref is not null then
    if not pg_try_advisory_xact_lock(290627,hashtext(new.client_id::text||':'||brand)) then
      raise exception 'Se está actualizando la conversación. Intenta nuevamente.';
    end if;
    snapshot:=app_private.first_contact_v1(jsonb_build_object(
      'team','advisor','brand',brand,'clientId',new.client_id),null);
    if snapshot->>'pending' is distinct from ref::text
       or snapshot#>>'{answer,who}' is distinct from ctx->>'who' then
      raise exception 'Revisa el contacto de la ficha o desvincula esta conversación.';
    end if;
  end if;
  insert into app_private.order_first_contact_v1
   (order_id,client_id,actor_id,advisor_id,team,source,initiator,contact_ref,contact_brand)
   values(new.id,new.client_id,actor,actor,'advisor','declared',ctx->>'who',ref,brand);
  return new;
end $capture$;
revoke all on function app_private.capture_advisor_contact_v1() from public,anon,authenticated,service_role;
create trigger capture_advisor_contact_v1 after insert on public.orders
 for each row when (new.advisor_creation_idempotency_key is not null)
 execute function app_private.capture_advisor_contact_v1();

-- The writer inserts items after the header. Only explicit links require a
-- matching product. A mixed order still has one initiator.
create function app_private.validate_contact_brand_v1() returns trigger
language plpgsql security definer set search_path='' as $brand$
begin
 if not exists (
    select 1 from public.order_items i join public.products p on p.id=i.product_id
    where i.order_id=new.order_id and i.qty>0 and p.type::text in ('product','combo','promo','gambit')
      and coalesce(p.inventory_group::text,'')<>'beverages' and coalesce(p.sku,'')<>'COKE355ML'
      and coalesce(p.name,'') not ilike '%delivery%' and coalesce(p.sku,'')!~*'(^|_)DEL(IV)?(_|$)'
      and coalesce(p.extra_fields->>'commercial_brand','vivo')=new.contact_brand
      and not exists(select 1 from app_private.commercial_product_brands b
        where b.product_id=p.id and b.brand_code<>new.contact_brand)
 ) then raise exception 'La marca del contacto no coincide. Revisa la ficha o desvincula esta conversación.';
 end if;
 return new;
end $brand$;
revoke all on function app_private.validate_contact_brand_v1() from public,anon,authenticated,service_role;
create constraint trigger check_contact_brand_v1 after insert on app_private.order_first_contact_v1
 deferrable initially deferred for each row when (new.contact_ref is not null)
 execute function app_private.validate_contact_brand_v1();
