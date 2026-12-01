-- Versioned distance delivery. Catalog activation is a separate administrative data operation.
begin;
create or replace function app_private.delivery_quantity_guard_v2()
returns trigger language plpgsql security invoker set search_path='' as $$
declare v_sku text;
begin
  select sku into v_sku from public.products where id=new.product_id;
  if v_sku='DEL_V2_5' and (new.qty is null or new.qty<=11 or new.qty>999999) then
    raise exception 'Delivery 5 requiere una distancia mayor de 11 km.' using errcode='22023';
  elsif v_sku in ('DEL_V2_1','DEL_V2_2','DEL_V2_3','DEL_V2_4') and new.qty is distinct from 1::numeric then
    raise exception 'Selecciona un solo delivery por pedido.' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function app_private.delivery_quantity_guard_v2() from public,anon,authenticated;
create trigger zzzzzz_delivery_quantity_v2 before insert or update of product_id,qty on public.order_items
for each row execute function app_private.delivery_quantity_guard_v2();

create or replace function app_private.delivery_single_trip_guard_v2()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_order bigint;
begin
  if tg_table_name='orders' then v_order:=new.id;
  else v_order:=case when tg_op='DELETE' then old.order_id else new.order_id end; end if;
  perform 1 from public.orders where id=v_order for update;
  if exists(select 1 from public.order_items i join public.products p on p.id=i.product_id
      where i.order_id=v_order and p.sku ~ '^DEL_V2_[1-5]$')
    and exists(select 1 from public.orders where id=v_order and status<>'cancelled') then
    if auth.uid() is null then raise exception 'Inicia sesión para registrar este delivery.' using errcode='42501'; end if;
    if (select count(*) from public.order_items i join public.products p on p.id=i.product_id
        where i.order_id=v_order and app_private.crm_is_delivery_product_v1(p.name,p.sku))>1 then
      raise exception 'El pedido admite un solo delivery. Retira el anterior antes de cambiarlo.' using errcode='23514';
    end if;
    if exists(select 1 from public.orders where id=v_order and fulfillment<>'delivery') then
      raise exception 'Selecciona entrega por delivery para agregar el envío.' using errcode='23514';
    end if;
  end if;
  return null;
end $$;
revoke all on function app_private.delivery_single_trip_guard_v2() from public,anon,authenticated;
create constraint trigger delivery_single_trip_v2 after insert or update or delete on public.order_items
deferrable initially deferred for each row execute function app_private.delivery_single_trip_guard_v2();
create constraint trigger delivery_single_trip_order_v2 after update on public.orders
deferrable initially deferred for each row
when (old.fulfillment is distinct from new.fulfillment or old.status is distinct from new.status)
execute function app_private.delivery_single_trip_guard_v2();

-- Keep the existing authorization and historical rule. New zone 1 has the same eligibility.
do $patch$
declare d text;
begin
  d:=pg_get_functiondef('app_private.crm_assert_order_benefit_channel_v1(bigint)'::regprocedure);
  if position('p.sku=''DEL_Z1''' in d)=0 then raise exception 'CRM delivery eligibility changed; review before replacing.'; end if;
  execute replace(d,'p.sku=''DEL_Z1''','p.sku in (''DEL_Z1'',''DEL_V2_1'')');
  d:=pg_get_functiondef('public.assign_delivery_with_cost_v1(bigint,text,uuid,bigint,text,numeric,numeric)'::regprocedure);
  if position('''distance_km'',case when p_kind=''external'' then p_distance_km else null end,' in d)=0 then raise exception 'Delivery assignment changed; review before replacing.'; end if;
  execute replace(d,'''distance_km'',case when p_kind=''external'' then p_distance_km else null end,',
    '''distance_km'',case when p_kind=''external'' then p_distance_km else (select i.qty from public.order_items i join public.products p on p.id=i.product_id where i.order_id=p_order_id and p.sku=''DEL_V2_5'' limit 1) end,');
end $patch$;
-- A new free zone-1 CRM order uses the new rider tariff, while historical orders and stored costs keep theirs.
do $patch$
declare d text; old_from text; new_from text;
begin
 d:=pg_get_functiondef('public.delivery_service_cost_v1(bigint)'::regprocedure);
 old_from:='from public.order_items i join public.products p on p.id=i.product_id';
 if position(old_from in d)=0 then raise exception 'Internal delivery reader changed; review before replacing.'; end if;
 d:=replace(d,'p.internal_rider_pay_usd','effective.rate');
 new_from:=old_from || ' cross join lateral (select case
   when p.sku=''DEL_Z1'' and i.crm_play_member_id is not null then coalesce(
     (select v.internal_rider_pay_usd from public.products v where v.sku=''DEL_V2_1'' and v.is_active
       and v.extra_fields#>>''{delivery_tariff_v2,activated_at}'' is not null
       and o.created_at >= (v.extra_fields#>>''{delivery_tariff_v2,activated_at}'')::timestamptz),
     p.internal_rider_pay_usd)
   else p.internal_rider_pay_usd end as rate) effective';
 d:=replace(d,old_from,new_from);
 execute d;
end $patch$;
commit;
