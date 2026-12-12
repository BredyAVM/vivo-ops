-- Close the tasting allocation without erasing its history or changing existing orders.
do $$
begin
  if exists(select 1 from app_private.muerdeme_tasting_uses where status='reserved') then
    raise exception 'Hay degustaciones reservadas. Revisa los pedidos antes de cerrar.';
  end if;
end $$;

create or replace function app_private.muerdeme_tasting_balances_v1()
returns jsonb language sql stable security definer set search_path='' as $$
  select '[]'::jsonb
$$;
create or replace function public.muerdeme_order_quote_v1(p_selection jsonb,p_expected_revisions jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
begin
  if p_selection ? 'tastingAdvisorId' then
    raise exception 'La degustación de Muérdeme finalizó. Retira el obsequio antes de continuar.' using errcode='22023';
  end if;
  return public.muerdeme_order_quote_without_tasting_v1(p_selection,p_expected_revisions);
end $$;

-- Also reject stale certified configurations replayed from a draft.
do $$
declare body text:=pg_get_functiondef('app_private.muerdeme_tasting_item_v1()'::regprocedure);
  anchor text:='if owner is null and existing.order_item_id is null then return null; end if;';
begin
  if strpos(body,anchor)=0 then raise exception 'Revisar control de degustaciones'; end if;
  execute replace(body,anchor,anchor||$patch$
  if owner is not null and existing.order_item_id is null then
    raise exception 'La degustación de Muérdeme finalizó.' using errcode='22023';
  end if;$patch$);
end $$;

-- Original tariff and FX stay intact. This is VIVO funding, independent of CRM and wallets.
alter table public.order_items add column muerdeme_delivery_vivo_usd numeric(12,2)
  check (muerdeme_delivery_vivo_usd is null or
    (muerdeme_delivery_vivo_usd>0 and qty=1 and unit_price_usd_snapshot=0 and line_total_usd=0
     and unit_price_bs_snapshot=0 and line_total_bs_snapshot=0 and crm_play_member_id is null
     and reward_grant_id is null and admin_price_override_usd is null and override_unit_price_usd is null));

create function app_private.muerdeme_shipping_eligible_dec12(p_order bigint,p_fulfillment text,p_date text)
returns boolean language sql stable set search_path='' as $$
  select coalesce(p_fulfillment='delivery' and p_date in ('2026-12-12','2026-12-13')
    and exists (
      select 1 from public.order_items i
      join app_private.muerdeme_inventory_certificates c on c.order_item_id=i.id and c.order_id=i.order_id
      where i.order_id=p_order and i.line_total_usd>0 and i.qty>0 and c.snapshot->>'status'='ready'
        and not (c.quote->'selection' ? 'tastingAdvisorId')
        and exists(select 1 from jsonb_array_elements(c.snapshot->'kitchen') u
          where u->>'kind'='burger' and (u->>'quantity')::numeric>0)
    ),false)
$$;

-- Runs last, after the catalog guards. A marker cannot create an arbitrary price.
create function app_private.muerdeme_shipping_price_dec12()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.muerdeme_delivery_vivo_usd:=null;
    return new;
  end if;
  if new.muerdeme_delivery_vivo_usd is null and old.muerdeme_delivery_vivo_usd is null then return new; end if;
  if new.product_id is distinct from old.product_id or new.order_id is distinct from old.order_id
    or new.qty is distinct from 1 or new.pricing_origin_currency is distinct from 'USD'
    or new.pricing_origin_amount is distinct from old.pricing_origin_amount
    or new.pricing_fx_rate_snapshot is distinct from old.pricing_fx_rate_snapshot
    or not (coalesce(new.pricing_origin_amount,0)>0 and coalesce(new.pricing_fx_rate_snapshot,0)>0)
    or not exists(select 1 from public.products where id=new.product_id and sku in ('DEL_V2_1','DEL_V2_2')) then
    raise exception 'Retira y vuelve a agregar el delivery para cambiar la tarifa.' using errcode='22023';
  end if;
  if new.muerdeme_delivery_vivo_usd is not null then
    if old.muerdeme_delivery_vivo_usd is null and
      ((statement_timestamp() at time zone 'America/Caracas')::date not between date '2026-12-12' and date '2026-12-13'
        or old.line_total_usd is distinct from old.pricing_origin_amount
        or not exists(select 1 from public.orders where id=new.order_id and status::text in ('created','queued','confirmed','in_kitchen','ready'))) then
      raise exception 'El envío gratis de Muérdeme no está disponible para este pedido.' using errcode='22023';
    end if;
    new.muerdeme_delivery_vivo_usd:=old.pricing_origin_amount;
    new.unit_price_usd_snapshot:=0;
  else
    new.unit_price_usd_snapshot:=old.muerdeme_delivery_vivo_usd;
  end if;
  new.line_total_usd:=new.unit_price_usd_snapshot;
  new.unit_price_bs_snapshot:=round(new.unit_price_usd_snapshot*new.pricing_fx_rate_snapshot,2);
  new.line_total_bs_snapshot:=new.unit_price_bs_snapshot;
  return new;
end $$;
create trigger zzzzzzz_muerdeme_shipping_dec12 before insert or update on public.order_items
for each row execute function app_private.muerdeme_shipping_price_dec12();

create function app_private.muerdeme_shipping_sync_dec12(p_order bigint,p_fulfillment text,p_date text)
returns void language plpgsql set search_path='' as $$
declare fee public.order_items; eligible boolean;
begin
  select i.* into fee from public.order_items i join public.products p on p.id=i.product_id
    where i.order_id=p_order and p.sku in ('DEL_V2_1','DEL_V2_2');
  if not found then return; end if;
  if fee.muerdeme_delivery_vivo_usd is null and
    (statement_timestamp() at time zone 'America/Caracas')::date not between date '2026-12-12' and date '2026-12-13' then return; end if;
  eligible:=app_private.muerdeme_shipping_eligible_dec12(p_order,p_fulfillment,p_date);
  if eligible and (fee.crm_play_member_id is not null or fee.reward_grant_id is not null
     or fee.admin_price_override_usd is not null or fee.override_unit_price_usd is not null) then
    raise exception 'VIVO cubre este envío con Muérdeme. Quita el otro beneficio o ajuste del delivery y agrega la tarifa normal. Puedes conservar los demás obsequios.' using errcode='22023';
  end if;
  if eligible is distinct from (fee.muerdeme_delivery_vivo_usd is not null) then
    update public.order_items set muerdeme_delivery_vivo_usd=case when eligible then fee.pricing_origin_amount end where id=fee.id;
  end if;
end $$;

-- Both creators insert their whole cart in one statement. Wait for the menu certificates,
-- regardless of which item was added first. Atomic edits insert one line at a time.
create function app_private.muerdeme_shipping_insert_dec12()
returns trigger language plpgsql security definer set search_path='' as $$
declare cart record;
begin
  if (statement_timestamp() at time zone 'America/Caracas')::date between date '2026-12-12' and date '2026-12-13' then
    for cart in select o.id,o.fulfillment,o.extra_fields#>>'{schedule,date}' as scheduled
      from public.orders o where o.fulfillment='delivery' and o.id in (
        select i.order_id from added_lines i join public.products p on p.id=i.product_id
        group by i.order_id having bool_or(p.sku in ('DEL_V2_1','DEL_V2_2')) and bool_or(position('@muerdeme|' in i.notes)>0)
      )
    loop
      perform app_private.muerdeme_shipping_sync_dec12(cart.id,cart.fulfillment::text,cart.scheduled);
      if exists(select 1 from public.order_items where order_id=cart.id and muerdeme_delivery_vivo_usd is not null)
         and exists(select 1 from public.orders o where o.id=cart.id
           and abs((o.extra_fields#>>'{pricing,subtotal_usd}')::numeric -
             (select sum(line_total_usd) from public.order_items where order_id=cart.id))>0.02) then
        raise exception 'El precio del envío cambió por Muérdeme. Actualiza el pedido y revisa el total antes de guardar.' using errcode='22023';
      end if;
    end loop;
  end if;
  return null;
end $$;
create trigger muerdeme_shipping_insert_dec12 after insert on public.order_items
referencing new table as added_lines for each statement execute function app_private.muerdeme_shipping_insert_dec12();

-- Reconcile the final basket with the incoming date BEFORE tax, discounts and client funds.
do $$
declare body text:=replace(pg_get_functiondef('app_private.update_order_core_atomic_v1(bigint,timestamptz,jsonb,jsonb)'::regprocedure),chr(13),'');
  anchor text:=$line$  select
    count(*)::integer,
    pg_catalog.round(coalesce(sum(item.line_total_usd), 0), 2),$line$;
begin
  if array_length(string_to_array(body,anchor),1)<>2 then raise exception 'Revisar subtotal de edición'; end if;
  execute replace(body,anchor,$patch$  if v_new_fulfillment='delivery' or v_order.fulfillment::text='delivery' then
    perform app_private.muerdeme_shipping_sync_dec12(p_order_id,v_new_fulfillment,v_extra#>>'{schedule,date}');
  end if;
$patch$||anchor);
end $$;

-- Check final state even on direct writes, deletions or rescheduling.
create function app_private.muerdeme_shipping_check_dec12()
returns trigger language plpgsql security definer set search_path='' as $$
declare target bigint; header public.orders;
begin
  if tg_table_name='orders' then target:=new.id;
  else target:=case when tg_op='INSERT' then new.order_id else old.order_id end; end if;
  if exists(select 1 from public.order_items where order_id=target and muerdeme_delivery_vivo_usd is not null) then
    select * into header from public.orders where id=target for update;
    if header.status::text<>'cancelled' and not app_private.muerdeme_shipping_eligible_dec12(
      target,header.fulfillment::text,header.extra_fields#>>'{schedule,date}') then
      raise exception 'El delivery gratis requiere una hamburguesa comprada y entrega el 12 o 13 de diciembre.' using errcode='23514';
    end if;
  end if;
  return null;
end $$;
create constraint trigger muerdeme_shipping_check_lines_dec12 after insert or delete or update on public.order_items
deferrable initially deferred for each row execute function app_private.muerdeme_shipping_check_dec12();
create constraint trigger muerdeme_shipping_check_date_dec12 after update on public.orders
deferrable initially deferred for each row when (old.fulfillment is distinct from new.fulfillment
  or (old.extra_fields#>>'{schedule,date}') is distinct from (new.extra_fields#>>'{schedule,date}'))
execute function app_private.muerdeme_shipping_check_dec12();
revoke all on function app_private.muerdeme_shipping_eligible_dec12(bigint,text,text),
  app_private.muerdeme_shipping_price_dec12(),app_private.muerdeme_shipping_sync_dec12(bigint,text,text),
  app_private.muerdeme_shipping_insert_dec12(),app_private.muerdeme_shipping_check_dec12()
  from public,anon,authenticated,service_role;
