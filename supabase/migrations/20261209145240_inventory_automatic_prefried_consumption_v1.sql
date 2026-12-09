begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Reuse active single-input production recipes. No new tables/columns or
-- product-name heuristics; ambiguous/mixed recipes never substitute.
create function app_private.inventory_auto_prefried_pairs_v1()
returns table(raw_id bigint,prefried_id bigint,ratio numeric)
language sql stable security invoker set search_path='' as $fn$
 with candidates as (
 select c.input_inventory_item_id raw_id,r.output_inventory_item_id prefried_id,
   c.quantity_units/r.output_quantity_units ratio
 from public.inventory_recipes r
 join public.inventory_recipe_components c on c.recipe_id=r.id
 join public.inventory_items raw on raw.id=c.input_inventory_item_id
 join public.inventory_items pre on pre.id=r.output_inventory_item_id
 where r.is_active and r.recipe_kind='production' and r.output_quantity_units>0 and c.quantity_units>0
   and raw.inventory_group='raw' and pre.inventory_group='prefried'
   and pre.is_active and pre.merged_into_item_id is null and pre.tracking_mode<>'not_tracked'
   and app_private.inventory_item_is_initialized_v1(pre.id)
   and (select count(*) from public.inventory_recipe_components c2 where c2.recipe_id=r.id)=1
 )
 select min(raw_id),min(prefried_id),min(ratio) from candidates group by raw_id having count(*)=1;
$fn$;

-- The immutable ledger is the authority, NOT user-editable order extra_fields
-- or timeline payloads. A versioned marker stores the original conversion.
create function app_private.inventory_auto_prefried_used_v1(p_order_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $fn$
 select coalesce(jsonb_agg(jsonb_build_object(
   'movement_id',m.id,'raw_inventory_item_id',parts[1]::bigint,
   'prefried_inventory_item_id',m.inventory_item_id,'prefried_name',i.name,
   'ratio',parts[2]::numeric,'prefried_quantity_units',parts[3]::numeric,
   'raw_quantity_units',parts[4]::numeric,'consumed_at',m.created_at
 )order by m.id),'[]'::jsonb)
 from public.inventory_movements m
 join public.inventory_items i on i.id=m.inventory_item_id
 cross join lateral regexp_match(m.notes,
   '^\[auto_prefried_v1 raw=([0-9]+) ratio=([0-9]+[.]?[0-9]*) qty=([0-9]+[.]?[0-9]*) units=([0-9]+[.]?[0-9]*)\]') x(parts)
 where m.order_id=p_order_id and m.movement_type='sale_out'
   and m.reason_code in('order_prepared','order_delivery')
   and parts[2]::numeric>0 and parts[3]::numeric>0 and parts[3]::numeric<=-m.quantity_units
   and parts[4]::numeric>0 and abs(parts[4]::numeric-parts[2]::numeric*parts[3]::numeric)<0.000000001
   and not exists(select 1 from public.inventory_movements r where r.reversal_of_movement_id=m.id);
$fn$;

create or replace function app_private.inventory_order_unconsumed_resolution_v1(p_order_id bigint,p_resolution jsonb)
returns jsonb language sql stable security invoker set search_path='' as $fn$
 with used as(select value from jsonb_array_elements(app_private.inventory_auto_prefried_used_v1(p_order_id))),
 pending as (
 select l.value line,(l.value->>'inventory_item_id')::bigint item_id,
 greatest((l.value->>'quantity_units')::numeric
   -coalesce((select -sum(m.quantity_units) from public.inventory_movements m
     where m.order_id=p_order_id and m.inventory_item_id=(l.value->>'inventory_item_id')::bigint
       and m.movement_type='sale_out' and not exists(select 1 from public.inventory_movements r where r.reversal_of_movement_id=m.id)),0)
   -coalesce((select sum((value->>'raw_quantity_units')::numeric)from used where (value->>'raw_inventory_item_id')::bigint=(l.value->>'inventory_item_id')::bigint),0)
   +coalesce((select sum((value->>'prefried_quantity_units')::numeric)from used where (value->>'prefried_inventory_item_id')::bigint=(l.value->>'inventory_item_id')::bigint),0),0) remaining
 from jsonb_array_elements(p_resolution->'lines')l(value)
 )
 select jsonb_set(p_resolution,'{lines}',coalesce((select jsonb_agg(line||jsonb_build_object('quantity_units',remaining)order by item_id)
 from pending where remaining>0),'[]'::jsonb));
$fn$;

create function app_private.inventory_auto_prefried_plan_v1(p_order_id bigint,p_resolution jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare
 v_lines jsonb:=p_resolution->'lines'; v_subs jsonb:='[]'; v_line jsonb; v_pair record;
 v_remaining_all jsonb; v_original jsonb; v_required numeric; v_eligible numeric; v_already numeric;
 v_raw_stock numeric; v_pre_stock numeric; v_other numeric; v_direct numeric; v_take numeric;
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
   select coalesce(sum(quantity_units),0) into v_other from public.inventory_planned_flows
     where inventory_item_id=v_pair.prefried_id and flow_type='order_commitment' and status='active'
       and order_id is distinct from p_order_id;
   select coalesce(sum((value->>'quantity_units')::numeric),0) into v_direct
     from jsonb_array_elements(v_remaining_all->'lines') where (value->>'inventory_item_id')::bigint=v_pair.prefried_id;
   -- Whole food units only; services can be fractional (e.g. 12 / 25 = .48).
   v_take:=least(greatest(v_required-greatest(v_raw_stock,0),0),v_eligible,
     floor(greatest(v_pre_stock-v_other-v_direct,0)*v_pair.ratio));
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
     'raw_quantity_units',v_take,'prefried_quantity_units',v_pref_qty,'ratio',v_pair.ratio));
 end loop;
 select coalesce(jsonb_agg(value order by (value->>'inventory_item_id')::bigint),'[]'::jsonb)into v_lines
   from jsonb_array_elements(v_lines)where (value->>'quantity_units')::numeric>0;
 return p_resolution||jsonb_build_object('lines',v_lines,'automatic_prefried',v_subs);
end;
$fn$;

revoke all on function app_private.inventory_auto_prefried_pairs_v1() from public,anon,authenticated,service_role;
revoke all on function app_private.inventory_auto_prefried_plan_v1(bigint,jsonb) from public,anon,authenticated,service_role;
revoke all on function app_private.inventory_auto_prefried_used_v1(bigint) from public,anon,authenticated,service_role;
grant execute on function app_private.inventory_auto_prefried_used_v1(bigint) to authenticated;

CREATE OR REPLACE FUNCTION public.inventory_commit_order_sale_v1(p_operation_id uuid, p_order_id bigint, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_trigger_context boolean := pg_catalog.pg_trigger_depth() > 0;
  v_is_master_or_admin boolean := false;
  v_is_counter boolean := false;
  v_status text;
  v_source text;
  v_fulfillment text;
  v_last_modified_by uuid;
  v_order_actor uuid;
  v_resolution jsonb;
  v_demand_resolution jsonb;
  v_event_id bigint;
  v_summary text;
  v_item_ids bigint[];
  v_locked_item_ids bigint[];
  v_line record;
  v_existing_operation uuid;
  v_closed_commitments integer := 0;
  v_is_preparation boolean := false;
begin
  if v_actor is null and not v_trigger_context then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  if v_actor is not null then
    select
      exists (
        select 1 from public.user_roles role_row
        where role_row.user_id = v_actor
          and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
      ),
      exists (
        select 1 from public.user_roles role_row
        where role_row.user_id = v_actor
          and role_row.role = 'counter'::public.user_role
      )
    into v_is_master_or_admin, v_is_counter;
  end if;

  if not v_trigger_context and not v_is_master_or_admin and not v_is_counter then
    raise exception 'Solo administración, Master o el mostrador autorizado pueden confirmar una venta.'
      using errcode = '42501';
  end if;

  if p_operation_id is null or p_order_id is null then
    raise exception 'operation_id y order_id son obligatorios.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inventory_order_sale:' || p_order_id::text, 0)
  );


  select
    order_row.status::text,
    order_row.source::text,
    order_row.fulfillment::text,
    order_row.last_modified_by,
    coalesce(
      order_row.last_modified_by,
      order_row.sent_to_kitchen_by,
      order_row.created_by_user_id
    )
  into v_status, v_source, v_fulfillment, v_last_modified_by, v_order_actor
  from public.orders order_row
  where order_row.id = p_order_id
  for update;

  if not found then
    raise exception 'La orden % no existe.', p_order_id using errcode = '22023';
  end if;

  if v_trigger_context then
    v_actor := coalesce(v_actor, v_order_actor);
  elsif not v_is_master_or_admin and (
    v_source <> 'walk_in'
    or v_fulfillment <> 'pickup'
    or v_last_modified_by is distinct from v_actor
  ) then
    raise exception 'Mostrador solo puede cerrar el consumo de su retiro walk-in.' using errcode = '42501';
  end if;

  v_is_preparation := v_status = 'ready';
  if not v_is_preparation and v_fulfillment = 'delivery'
    and v_status not in ('out_for_delivery', 'delivered')
  then
    raise exception 'El delivery solo puede consumirse al salir en camino; estado actual: %.', v_status
      using errcode = '22023';
  elsif not v_is_preparation and v_fulfillment <> 'delivery' and v_status <> 'delivered' then
    raise exception 'El retiro solo puede consumirse cuando el cliente lo recibe; estado actual: %.', v_status
      using errcode = '22023';
  end if;

  if not v_is_preparation then
  if exists (
    select 1 from public.inventory_movements movement
    where movement.operation_id = p_operation_id
  ) then
    if exists (
      select 1
      from public.inventory_movements movement
      where movement.operation_id = p_operation_id
        and (
          movement.movement_type <> 'sale_out'
          or movement.order_id is distinct from p_order_id
        )
    ) then
      raise exception 'La clave idempotente ya pertenece a otra operación.' using errcode = '23505';
    end if;

    return app_private.inventory_operation_result_v1(p_operation_id)
      || pg_catalog.jsonb_build_object('status', 'replayed', 'order_id', p_order_id);
  end if;
  end if;

  if exists (
    select 1
    from public.inventory_movements movement
    where movement.order_id = p_order_id
      and movement.movement_type = 'sale_out'
      and movement.operation_id is null
  ) then
    raise exception 'La orden ya tiene un descuento legado; se bloqueó un descuento canónico duplicado.';
  end if;

  select movement.operation_id
  into v_existing_operation
  from public.inventory_movements movement
  where movement.order_id = p_order_id
    and movement.movement_type = 'sale_out'
    and movement.operation_id is not null
    and movement.reason_code is distinct from 'order_prepared'
    and exists (
      select 1
      from public.inventory_movements original
      where original.operation_id = movement.operation_id
        and not exists (
          select 1
          from public.inventory_movements reversal
          where reversal.reversal_of_movement_id = original.id
        )
    )
  order by movement.created_at desc, movement.id desc
  limit 1;

  if v_existing_operation is not null then
    if v_is_preparation then
      return app_private.inventory_operation_result_v1(v_existing_operation) || jsonb_build_object('status','replayed','order_id',p_order_id);
    end if;
    raise exception 'La orden ya fue descontada por la operación canónica %.', v_existing_operation;
  end if;

  v_resolution := app_private.inventory_order_unconsumed_resolution_v1(
    p_order_id, app_private.inventory_resolve_order_sale_v1(p_order_id));
  if v_is_preparation then
    -- Group, not name or kind: Porkys are finished_stock but belong to raw.
    v_resolution := jsonb_set(v_resolution,'{lines}',(
      select coalesce(jsonb_agg(line.value order by item.id),'[]'::jsonb)
      from jsonb_array_elements(v_resolution->'lines') line(value)
      join public.inventory_items item on item.id=(line.value->>'inventory_item_id')::bigint
      where item.inventory_group='raw'));
    -- Every new positive remainder is a separate auditable operation. Repeating
    -- ready with no remainder writes nothing, including after a stock count.
    p_operation_id := md5('vivo.inventory.order.prepared.v1:'||p_order_id::text||':'||
      coalesce((select max(id)::text from public.inventory_movements where order_id=p_order_id),'0')||':'||
      (v_resolution->'lines')::text)::uuid;
  end if;

  select pg_catalog.array_agg(
    (line.value ->> 'inventory_item_id')::bigint
    order by (line.value ->> 'inventory_item_id')::bigint
  )
  into v_item_ids
  from pg_catalog.jsonb_array_elements(v_resolution -> 'lines') line(value);

  -- The commitment and the physical stock move in the same transaction. If a
  -- later validation fails, this close is rolled back with every sale movement.
  if not v_is_preparation then
    v_closed_commitments := app_private.inventory_close_order_commitments_v1(p_order_id,'fulfilled',v_actor);
  end if;

  if coalesce(pg_catalog.cardinality(v_item_ids), 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'status', 'no_inventory_effect',
      'order_id', p_order_id,
      'operation_id', p_operation_id,
      'physical_exit_status', v_status,
      'closed_commitments', v_closed_commitments,
      'resolution', v_resolution
    );
  end if;

  select array_agg(distinct id order by id) into v_locked_item_ids from (
    select unnest(v_item_ids) id
    union select prefried_id from app_private.inventory_auto_prefried_pairs_v1() where raw_id=any(v_item_ids)
  ) candidates;
  perform 1
  from public.inventory_items inventory_item
  where inventory_item.id = any(v_locked_item_ids)
  order by inventory_item.id
  for update;

  if (
    select count(*) from public.inventory_items inventory_item
    where inventory_item.id = any(v_item_ids)
  ) <> pg_catalog.cardinality(v_item_ids) then
    raise exception 'La resolución contiene ítems de inventario inexistentes.';
  end if;

  if exists (
    select 1
    from public.inventory_items inventory_item
    where inventory_item.id = any(v_item_ids)
      and (
        not inventory_item.is_active
        or inventory_item.tracking_mode = 'not_tracked'
        or inventory_item.merged_into_item_id is not null
      )
  ) then
    raise exception 'La resolución contiene un ítem de inventario no operativo.';
  end if;

  if exists (
    select 1
    from pg_catalog.unnest(v_item_ids) item_id
    where not app_private.inventory_item_is_initialized_v1(item_id)
  ) then
    raise exception 'Todos los ítems consumidos requieren un conteo de apertura.';
  end if;

  v_demand_resolution := v_resolution;
  -- Re-evaluate physical fallback only AFTER locking both sides in ID order.
  v_resolution := app_private.inventory_auto_prefried_plan_v1(p_order_id,v_resolution);
  if exists(select 1 from jsonb_array_elements(v_resolution->'lines') l
    where (l->>'inventory_item_id')::bigint<>all(v_locked_item_ids)) then
    raise exception 'La receta cambió durante el consumo; se requiere reintento de conciliación.';
  end if;

  -- A shortage is deliberately recorded as negative stock. Dispatch remains
  -- valid and the existing control alerts expose the discrepancy.
  for v_line in
    select
      (line.value ->> 'inventory_item_id')::bigint as inventory_item_id,
      (line.value ->> 'quantity_units')::numeric as quantity_units,
      line.value as detail
    from pg_catalog.jsonb_array_elements(v_resolution -> 'lines') line(value)
    order by (line.value ->> 'inventory_item_id')::bigint
  loop
    perform app_private.inventory_apply_delta_v1(
      p_operation_id,
      v_line.inventory_item_id,
      'sale_out',
      -v_line.quantity_units,
      case when v_is_preparation then 'order_prepared' else 'order_delivery' end,
      case when v_line.detail ? 'auto_raw_id' then
        format('[auto_prefried_v1 raw=%s ratio=%s qty=%s units=%s] Sustitución automática: %s UND de crudo cubiertas con %s servicios prefritos. Orden %s.',
          v_line.detail->>'auto_raw_id',v_line.detail->>'auto_ratio',v_line.detail->>'auto_prefried_qty',
          v_line.detail->>'auto_raw_qty',v_line.detail->>'auto_raw_qty',
          v_line.detail->>'auto_prefried_qty',p_order_id)
      else '[sale_v1] ' || coalesce(
        nullif(pg_catalog.btrim(p_notes), ''),
        pg_catalog.format('Consumo canónico al salir del local: orden %s.', p_order_id)
      ) end,
      p_order_id,
      null,
      v_actor,
      null
    );
  end loop;

  if v_is_preparation then
    -- Only the consumed raw reservation is fulfilled; beverages/sauces remain.
    update public.inventory_planned_flows flow set
      status=case when flow.quantity_units<=used.qty then 'fulfilled' else flow.status end,
      quantity_units=case when flow.quantity_units<=used.qty then flow.quantity_units else flow.quantity_units-used.qty end,
      resolved_by_user_id=case when flow.quantity_units<=used.qty then v_actor else flow.resolved_by_user_id end,
      resolved_at=case when flow.quantity_units<=used.qty then now() else flow.resolved_at end,
      updated_at=now()
    from (select (value->>'inventory_item_id')::bigint id,(value->>'quantity_units')::numeric qty
      from jsonb_array_elements(v_demand_resolution->'lines')) used
    where flow.order_id=p_order_id and flow.flow_type='order_commitment'
      and flow.status in('active','draft') and flow.inventory_item_id=used.id;
  end if;
  if jsonb_array_length(v_resolution->'automatic_prefried')>0 then
    -- Follow-up, not a new approval requirement. Canonical evidence is the ledger.
    begin
      select string_agg(format('%s: %s UND (%s servicios).',value->>'prefried_name',
        value->>'raw_quantity_units',round((value->>'prefried_quantity_units')::numeric,4)), ' ')
      into v_summary from jsonb_array_elements(v_resolution->'automatic_prefried');
      insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,severity,actor_user_id,payload)
      select id,order_number,'inventory_automatic_prefried_consumed','inventory',
        'Se utilizaron prefritos por falta de crudos',v_summary,'warning',v_actor,
        jsonb_build_object('source','inventory_engine','non_blocking',true,'operation_id',p_operation_id,
          'substitutions',v_resolution->'automatic_prefried')
      from public.orders where id=p_order_id returning id into v_event_id;
      insert into public.order_timeline_event_recipients(event_id,target_role,target_user_id,requires_action)
      values(v_event_id,'master',null,false),(v_event_id,'admin',null,false);
    exception when others then
      raise warning 'No se pudo emitir seguimiento de prefritos: %',sqlerrm;
    end;
  end if;
  return app_private.inventory_operation_result_v1(p_operation_id)
    || pg_catalog.jsonb_build_object(
      'status', 'applied',
      'order_id', p_order_id,
      'physical_exit_status', v_status,
      'closed_commitments', v_closed_commitments,
      'resolution', v_resolution
    );
end;
$function$;


CREATE OR REPLACE FUNCTION public.inventory_preview_order_commitment_v1(p_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_order record;
  v_resolution jsonb;
  v_calculated_at timestamptz := now();
  v_horizon_days integer := 10;
  v_horizon_end timestamptz := v_calculated_at + interval '10 days';
  v_effective_at timestamptz;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_capacity jsonb;
  v_inventory_item_id bigint;
  v_unit_name text;
  v_requested numeric;
  v_available numeric;
  v_without_incoming numeric;
  v_committed_horizon numeric;
  v_decision text := 'available';
begin
  if v_actor is null then
    raise exception 'AutenticaciÃ³n requerida.' using errcode = '42501';
  end if;

  select order_row.id, order_row.attributed_advisor_id
  into v_order
  from public.orders order_row
  where order_row.id = p_order_id;

  if not found then
    raise exception 'La orden % no existe.', p_order_id using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
  ) and not (
    v_order.attributed_advisor_id = v_actor
    and exists (
      select 1
      from public.user_roles role_row
      where role_row.user_id = v_actor
        and role_row.role = 'advisor'::public.user_role
    )
  ) then
    raise exception 'No tienes permiso para evaluar el compromiso de esta orden.'
      using errcode = '42501';
  end if;

  v_resolution := app_private.inventory_resolve_order_sale_v1(p_order_id);
  v_effective_at := app_private.inventory_order_effective_at_v1(p_order_id);

  for v_line in
    select line.value
    from jsonb_array_elements(v_resolution -> 'lines') line(value)
    order by (line.value ->> 'inventory_item_id')::bigint
  loop
    v_inventory_item_id := (v_line ->> 'inventory_item_id')::bigint;
    v_requested := (v_line ->> 'quantity_units')::numeric;
    v_capacity := app_private.inventory_item_capacity_v1(
      v_inventory_item_id,
      v_effective_at,
      p_order_id
    );
    v_available := nullif(v_capacity ->> 'available_without_affecting_commitments', '')::numeric;
    v_without_incoming := nullif(v_capacity ->> 'available_without_incoming', '')::numeric;

    select
      item.unit_name,
      coalesce(sum(flow.quantity_units), 0)
    into v_unit_name, v_committed_horizon
    from public.inventory_items item
    left join public.inventory_planned_flows flow
      on flow.inventory_item_id = item.id
     and flow.flow_type = 'order_commitment'
     and flow.status in ('draft', 'active')
     and flow.effective_at is not null
     and flow.effective_at <= v_horizon_end
     and flow.order_id is distinct from p_order_id
    where item.id = v_inventory_item_id
    group by item.unit_name;

    if v_capacity ->> 'status' = 'outside_horizon' then
      v_decision := case when v_decision = 'available' then 'outside_horizon' else v_decision end;
    elsif v_capacity ->> 'status' = 'requires_opening' then
      v_decision := 'requires_opening';
    elsif v_available < v_requested then
      v_decision := 'insufficient';
    elsif v_decision not in ('insufficient', 'requires_opening')
      and v_without_incoming < v_requested
    then
      v_decision := 'relies_on_incoming';
    end if;

    v_lines := v_lines || jsonb_build_array(
      v_line || v_capacity || jsonb_build_object(
        'unit_name', coalesce(v_unit_name, 'unidad'),
        'requested_quantity_units', v_requested,
        'shortage_quantity_units', case
          when v_available is null then null
          else greatest(v_requested - v_available, 0)
        end,
        'committed_through_horizon', coalesce(v_committed_horizon, 0),
        'relies_on_incoming', case
          when v_available is null or v_without_incoming is null then false
          else v_without_incoming < v_requested and v_available >= v_requested
        end
      )
    );
  end loop;

  if jsonb_array_length(v_lines) = 0 then
    v_decision := 'no_inventory_effect';
  end if;

  return jsonb_build_object(
    'status', 'previewed',
    'decision', v_decision,
    'order_id', p_order_id,
    'calculated_at', v_calculated_at,
    'effective_at', v_effective_at,
    'horizon_days', v_horizon_days,
    'horizon_ends_at', v_horizon_end,
    'lines', v_lines,
    'automatic_prefried_preview', app_private.inventory_auto_prefried_plan_v1(p_order_id,
      app_private.inventory_order_unconsumed_resolution_v1(p_order_id,v_resolution))->'automatic_prefried',
    'automatic_prefried_used', app_private.inventory_auto_prefried_used_v1(p_order_id)
  );
end;
$function$;

comment on function app_private.inventory_auto_prefried_plan_v1(bigint,jsonb) is 'Raw-first automatic physical substitution for kitchen sources; active recipes, remaining stock and prefried commitments. Read-only preview; caller locks all candidate items before consumption.';
commit;
