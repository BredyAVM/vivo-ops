-- Reservations are not movements. Only the existing sale engine writes sale_out.
create or replace function app_private.inventory_auto_prefried_plan_v1(p_order_id bigint,p_resolution jsonb)
returns jsonb language plpgsql stable set search_path='' as $plan$

declare
 v_options jsonb:='[]'; v_split jsonb; v_version bigint; v_available numeric; v_held numeric;
 v_lines jsonb:=p_resolution->'lines'; v_subs jsonb:='[]'; v_line jsonb; v_pair record;
 v_remaining_all jsonb; v_original jsonb; v_required numeric; v_eligible numeric; v_already numeric;
 v_raw_stock numeric; v_pre_stock numeric; v_free numeric; v_direct numeric; v_take numeric;
 v_pref_qty numeric; v_pref_line jsonb; v_name text;
begin
 v_original:=app_private.inventory_resolve_order_sale_v1(p_order_id);
 v_remaining_all:=app_private.inventory_order_unconsumed_resolution_v1(p_order_id,v_original);
 for v_line in select value from jsonb_array_elements(p_resolution->'lines') order by (value->>'inventory_item_id')::bigint loop
   select * into v_pair from app_private.inventory_auto_prefried_pairs_v1()
     where raw_id=(v_line->>'inventory_item_id')::bigint;
   if not found then continue; end if;
   v_required:=(v_line->>'quantity_units')::numeric;
   -- Only cooked/kitchen sources may switch. Wholesale raw sales remain raw.
   with recursive sources(value) as (
     select coalesce(v_line->'sources','[]'::jsonb)
     union all select child.value from sources s cross join lateral
       jsonb_array_elements(case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end)child(value)
   )
   select coalesce(sum((s.value->>'quantity_units')::numeric),0) into v_eligible
   from sources s where jsonb_typeof(s.value)='object' and exists(
     select 1 from public.product_inventory_links l where l.product_id=(s.value->>'leaf_product_id')::bigint
       and l.inventory_item_id=v_pair.raw_id and l.configuration_version=1 and l.deduction_stage='kitchen');
   select greatest(coalesce((select (value->>'quantity_units')::numeric from jsonb_array_elements(v_original->'lines')
     where (value->>'inventory_item_id')::bigint=v_pair.raw_id),0)-v_required,0) into v_already;
   v_eligible:=greatest(v_eligible-v_already,0);
   select current_stock_units into v_raw_stock from public.inventory_items where id=v_pair.raw_id;
   select current_stock_units,name into v_pre_stock,v_name from public.inventory_items where id=v_pair.prefried_id;
   -- Same 10-day, draft + active commitment calculation as the stock screen.
   -- Use WITHOUT incoming: expected receipts/production are not physical stock.
   -- Exclude this order here; its unconsumed direct prefried demand is held below.
   select coalesce((app_private.inventory_item_capacity_base_v1(
     v_pair.prefried_id,now(),p_order_id)->>'available_without_incoming')::numeric,0)
     into v_free;
   select coalesce(sum((value->>'quantity_units')::numeric),0) into v_direct
     from jsonb_array_elements(v_remaining_all->'lines') where (value->>'inventory_item_id')::bigint=v_pair.prefried_id;
   -- Whole food units only; services can be fractional (e.g. 12 / 25 = .48).
   -- A different ticket already being cooked has first claim on its raw units.
   select coalesce(sum(f.quantity_units),0) into v_held
   from public.inventory_planned_flows f
   where f.inventory_item_id=v_pair.raw_id and f.order_id<>p_order_id
     and f.flow_type='order_commitment' and f.status in ('active','draft')
     and f.capture_details ? 'kitchen_split';
   v_raw_stock:=v_raw_stock-v_held;
   v_take:=least(greatest(v_required-greatest(v_raw_stock,0),0),v_eligible,
     floor(greatest(least(v_pre_stock,v_free)-v_direct,0)*v_pair.ratio));
   -- A pickup can skip ready. The lifecycle trigger may have just fulfilled
   -- its reservations in this transaction before the sale trigger runs.
   select f.id,f.capture_details->'kitchen_split' into v_version,v_split
   from public.inventory_planned_flows f
   where f.order_id=p_order_id and f.flow_type='order_commitment'
     and f.inventory_item_id in (v_pair.raw_id,v_pair.prefried_id)
     and (f.status in ('active','draft') or
         (f.status='fulfilled' and f.resolved_at=now() and exists(
            select 1 from public.orders o where o.id=p_order_id and o.status in ('delivered','out_for_delivery'))))
   order by f.id desc limit 1;
   v_available:=floor(greatest(least(v_pre_stock,v_free)-v_direct,0)*v_pair.ratio);
   if v_split @> jsonb_build_object('raw_id',v_pair.raw_id,'prefried_id',v_pair.prefried_id,
      'required',v_required,'eligible',v_eligible,'ratio',v_pair.ratio)
      and (v_split->>'units')::numeric between 0 and v_eligible then
     v_take:=(v_split->>'units')::numeric;
   else
     v_split:=null;
   end if;
   if v_eligible>0 and v_pair.ratio in (20,25) then
     v_options:=v_options||jsonb_build_array(jsonb_build_object(
       'raw_id',v_pair.raw_id,'prefried_id',v_pair.prefried_id,'name',v_name,
       'required',v_required,'eligible',v_eligible,'ratio',v_pair.ratio,'direct',v_direct,
       'units',v_take,'version',coalesce(v_version,0),'free',v_available,
       'mode',coalesce(v_split->>'mode','estimate')));
   end if;
   if v_take<=0 then continue; end if;
   v_pref_qty:=v_take/v_pair.ratio;
   select coalesce(jsonb_agg(case when (value->>'inventory_item_id')::bigint=v_pair.raw_id
     then value||jsonb_build_object('quantity_units',v_required-v_take) else value end),'[]'::jsonb)
     into v_lines from jsonb_array_elements(v_lines);
   select value into v_pref_line from jsonb_array_elements(v_lines) where (value->>'inventory_item_id')::bigint=v_pair.prefried_id;
   v_pref_line:=coalesce(v_pref_line,jsonb_build_object('inventory_item_id',v_pair.prefried_id,'inventory_item_name',v_name,'quantity_units',0,'sources','[]'::jsonb));
   v_pref_line:=v_pref_line||jsonb_build_object('quantity_units',(v_pref_line->>'quantity_units')::numeric+v_pref_qty,
     'auto_raw_id',v_pair.raw_id,'auto_ratio',v_pair.ratio,'auto_prefried_qty',v_pref_qty,'auto_raw_qty',v_take);
   select coalesce(jsonb_agg(value),'[]'::jsonb) into v_lines from jsonb_array_elements(v_lines)where (value->>'inventory_item_id')::bigint<>v_pair.prefried_id;
   v_lines:=v_lines||jsonb_build_array(v_pref_line);
   v_subs:=v_subs||jsonb_build_array(jsonb_build_object('raw_inventory_item_id',v_pair.raw_id,
     'prefried_inventory_item_id',v_pair.prefried_id,'prefried_name',v_name,
     'raw_quantity_units',v_take,'prefried_quantity_units',v_pref_qty,'ratio',v_pair.ratio,'kitchen_assigned',v_split is not null));
 end loop;
 select coalesce(jsonb_agg(value order by (value->>'inventory_item_id')::bigint),'[]'::jsonb)into v_lines
   from jsonb_array_elements(v_lines)where (value->>'quantity_units')::numeric>0;
 return p_resolution||jsonb_build_object('lines',v_lines,'automatic_prefried',v_subs,'kitchen_options',v_options);
end;

$plan$;
revoke all on function app_private.inventory_auto_prefried_plan_v1(bigint,jsonb) from public,anon,authenticated;

-- Reduce only the substitution part of a mixed reservation at ready. Direct
-- services in this same order are still due at dispatch. Keep the ledger marker.
do $patch$
declare
  src text:=pg_get_functiondef('public.inventory_commit_order_sale_v1(uuid,bigint,text)'::regprocedure);
  needle text:=$old$from jsonb_array_elements(v_demand_resolution->'lines')) used$old$;
begin
  if strpos(src,needle)=0 then raise exception 'Unexpected preparation reservation contract'; end if;
  src:=replace(src,needle,$new$from jsonb_array_elements(v_demand_resolution->'lines')
      union all
      select (value->>'prefried_inventory_item_id')::bigint,(value->>'prefried_quantity_units')::numeric
      from jsonb_array_elements(v_resolution->'automatic_prefried')
      where (value->>'kitchen_assigned')::boolean) used$new$);
  src:=replace(src,'Sustitución automática:', 'Sustitución en cocina:');
  src:=replace(src,'Se utilizaron prefritos por falta de crudos','Se utilizaron prefritos en cocina');
  execute src;
end;
$patch$;

-- Internal only. Caller holds the order lock. New flow ids double as optimistic
-- versions: two cooks cannot unknowingly overwrite one another's report.
create or replace function app_private.inventory_kitchen_split_v1(
  p_order_id bigint,p_actor uuid,p_raw_id bigint,p_units integer,p_version bigint,p_shortage boolean
) returns jsonb language plpgsql set search_path='' as $split$
declare
  resolution jsonb; options jsonb; opt jsonb; chosen jsonb;
  raw_id_ bigint; pre_id_ bigint; units_ numeric; qty_ numeric; issue text;
begin
  resolution:=app_private.inventory_order_unconsumed_resolution_v1(
    p_order_id,app_private.inventory_resolve_order_sale_v1(p_order_id));
  perform 1 from public.inventory_items i where i.id in (
    select unnest(array[p.raw_id,p.prefried_id]) from app_private.inventory_auto_prefried_pairs_v1() p
    where p.raw_id in (select (value->>'inventory_item_id')::bigint from jsonb_array_elements(resolution->'lines'))
  ) order by i.id for update;
  options:=app_private.inventory_auto_prefried_plan_v1(p_order_id,resolution)->'kitchen_options';
  for opt in select value from jsonb_array_elements(options) loop
    raw_id_:=(opt->>'raw_id')::bigint;
    pre_id_:=(opt->>'prefried_id')::bigint;
    if p_raw_id is null then
      if opt->>'mode'<>'estimate' then continue; end if;
      units_:=(opt->>'units')::numeric;
    else
      if p_raw_id<>raw_id_ then continue; end if;
      if p_version is distinct from (opt->>'version')::bigint then
        raise exception using errcode='P4001',message='Revisa el reparto actualizado.';
      end if;
      if p_units is null or p_units<0 or p_units>(opt->>'eligible')::numeric then
        raise exception using errcode='P4002',message='Cantidad de prefritos no válida.';
      end if;
      units_:=p_units;
    end if;
    chosen:=(opt-'version'-'free')||jsonb_build_object('units',units_,
      'mode',case when p_raw_id is null then 'planned' else 'reported' end,
      'shortage',coalesce(p_shortage,false),'at',clock_timestamp(),'by',p_actor);
    qty_:=(opt->>'direct')::numeric+units_/(opt->>'ratio')::numeric;
    update public.inventory_planned_flows set status='cancelled',resolved_at=now(),
      resolved_by_user_id=p_actor,updated_at=now()
    where order_id=p_order_id and flow_type='order_commitment' and status in ('draft','active')
      and inventory_item_id in (raw_id_,pre_id_);
    insert into public.inventory_planned_flows(inventory_item_id,flow_type,quantity_units,
      effective_at,status,order_id,notes,created_by_user_id,capture_details)
    select item,'order_commitment',amount,now(),'active',p_order_id,'canonical_order_commitment_v1',
      p_actor,jsonb_build_object('kitchen_split',chosen)
    from (values(raw_id_,(opt->>'required')::numeric-units_),(pre_id_,qty_)) as parts(item,amount)
    where amount>0 order by item;
    -- A substitution is never evidence of a loss. Only a separate loss/count
    -- can reconcile a discrepancy. Notification failures must not undo the split.
    if p_shortage or units_>(opt->>'free')::numeric then
      issue:=format('%s: %s UND crudas y %s UND prefritas. %s%sNo se registró ninguna pérdida.',
        opt->>'name',(opt->>'eligible')::numeric-units_,units_,
        case when p_shortage then 'Cocina reporta diferencia de crudos. ' else '' end,
        case when units_>(opt->>'free')::numeric then 'El uso supera los prefritos libres. ' else '' end);
      begin
        perform app_private.inventory_record_order_issue_v1(p_order_id,'inventory_kitchen_difference',
          'kitchen_split_'||raw_id_,'Revisar existencias de cocina',issue,'warning',p_actor,chosen);
      exception when others then
        raise warning 'No se pudo avisar de la diferencia: %',sqlerrm;
      end;
    end if;
  end loop;
  if p_raw_id is not null and chosen is null then
    raise exception using errcode='P4001',message='El producto ya no está disponible para preparación.';
  end if;
  if p_raw_id is null then return options; end if;
  return app_private.inventory_auto_prefried_plan_v1(p_order_id,resolution)->'kitchen_options';
end;
$split$;
revoke all on function app_private.inventory_kitchen_split_v1(bigint,uuid,bigint,integer,bigint,boolean) from public,anon,authenticated;

create or replace function app_private.inventory_kitchen_start_v1()
returns trigger language plpgsql security definer set search_path='' as $start$
declare actor uuid:=coalesce(auth.uid(),new.last_modified_by,new.sent_to_kitchen_by,new.created_by_user_id);
begin
  if not coalesce(new.needs_reapproval,false) and not coalesce(new.queued_needs_reapproval,false) then
    perform app_private.inventory_kitchen_split_v1(new.id,actor,null,null,null,false);
  end if;
  return new;
exception when others then
  raise warning 'Reparto en cocina pendiente para %: %',new.id,sqlerrm;
  begin
    perform app_private.inventory_record_order_issue_v1(new.id,'inventory_kitchen_split_issue',
      'kitchen_start','Revisar uso de prefritos','No se fijó el reparto al iniciar. Cocina puede indicarlo antes de marcar lista.',
      'warning',actor,jsonb_build_object('non_blocking',true));
  exception when others then raise warning 'No se pudo avisar a Máster: %',sqlerrm;
  end;
  return new;
end;
$start$;
revoke all on function app_private.inventory_kitchen_start_v1() from public,anon,authenticated;
create trigger inventory_order_kitchen_start_v1 after update of status on public.orders
for each row when (new.status='in_kitchen' and old.status='confirmed')
execute function app_private.inventory_kitchen_start_v1();

create or replace function app_private.inventory_kitchen_prefried_v1(
  p_order_id bigint,p_raw_id bigint,p_units integer,p_version bigint,p_shortage boolean
) returns jsonb language plpgsql security definer set search_path='' as $rpc$
declare
  actor uuid:=auth.uid(); options jsonb; resolution jsonb;
begin
  if actor is null or not exists(select 1 from public.user_roles r
    join public.profiles profile on profile.id=r.user_id and profile.is_active where r.user_id=actor
    and r.role::text in ('kitchen','admin','master')) then
    raise exception using errcode='42501',message='Acceso restringido a Cocina, Máster y Administración.';
  end if;
  perform 1 from public.orders where id=p_order_id and status='in_kitchen'
    and not coalesce(needs_reapproval,false) and not coalesce(queued_needs_reapproval,false) for update;
  if not found then
    raise exception using errcode='P4003',message='El pedido no está en preparación.';
  end if;
  if p_raw_id is null then
    resolution:=app_private.inventory_order_unconsumed_resolution_v1(
      p_order_id,app_private.inventory_resolve_order_sale_v1(p_order_id));
    options:=app_private.inventory_auto_prefried_plan_v1(p_order_id,resolution)->'kitchen_options';
  else
    options:=app_private.inventory_kitchen_split_v1(p_order_id,actor,p_raw_id,p_units,p_version,p_shortage);
  end if;
  -- Do not expose balances or other tickets to the blind-count operator.
  return (select coalesce(jsonb_agg((value-'free'-'direct'-'required'-'prefried_id')||
    jsonb_build_object('over_free',(value->>'units')::numeric>(value->>'free')::numeric)),'[]'::jsonb)
    from jsonb_array_elements(options));
end;
$rpc$;
revoke all on function app_private.inventory_kitchen_prefried_v1(bigint,bigint,integer,bigint,boolean) from public,anon,authenticated;
grant execute on function app_private.inventory_kitchen_prefried_v1(bigint,bigint,integer,bigint,boolean) to authenticated;

create or replace function public.inventory_kitchen_prefried_v1(
  p_order_id bigint,p_raw_id bigint default null,p_units integer default null,
  p_version bigint default null,p_shortage boolean default false
) returns jsonb language sql security invoker set search_path='' as $wrapper$
  select app_private.inventory_kitchen_prefried_v1(p_order_id,p_raw_id,p_units,p_version,p_shortage)
$wrapper$;
revoke all on function public.inventory_kitchen_prefried_v1(bigint,bigint,integer,bigint,boolean) from public,anon,authenticated;
grant execute on function public.inventory_kitchen_prefried_v1(bigint,bigint,integer,bigint,boolean) to authenticated;
