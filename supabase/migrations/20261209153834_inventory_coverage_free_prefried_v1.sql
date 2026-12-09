-- Read-only coverage: existing free prefried stock can cover cooked raw demand.
-- No stock, reservations, consumption, order guards, tables or columns change.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function app_private.inventory_item_coverage_plan_v1(
  p_inventory_item_id bigint, p_horizon_days integer default 10
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $function$
declare
  v_now timestamptz := now();
  v_end timestamptz;
  v_stock numeric; v_balance numeric;
  v_pair record; v_event record; v_demand jsonb; v_resolution jsonb; v_line jsonb;
  v_pre_stock numeric := 0; v_pre_held numeric := 0; v_pre_free numeric := 0;
  v_pre_remaining numeric := 0; v_pre_used numeric := 0; v_pre_name text;
  v_eligible numeric; v_line_eligible numeric; v_take numeric;
  v_demand_total numeric := 0; v_incoming_total numeric := 0;
  v_peak numeric := 0; v_deficit numeric; v_additional numeric;
  v_gaps jsonb := '[]'; v_overdue integer; v_unconfirmed integer; v_undated numeric;
  v_depends_incoming boolean := false;
begin
  if p_horizon_days is null or p_horizon_days not between 1 and 31 then
    raise exception 'El horizonte debe estar entre 1 y 31 días.' using errcode='22023';
  end if;
  v_end := v_now + make_interval(days => p_horizon_days);
  select current_stock_units into v_stock from public.inventory_items where id=p_inventory_item_id;
  if not found then raise exception 'Ítem de inventario no encontrado.' using errcode='22023'; end if;
  if not app_private.inventory_item_is_initialized_v1(p_inventory_item_id) then
    return jsonb_build_object('status','requires_opening','generated_at',v_now,'horizon_ends_at',v_end);
  end if;
  v_balance := v_stock;

  -- Reuse the same recipe-derived mapping as automatic consumption. Never share
  -- one prefried pool between multiple raw items/ambiguous production recipes.
  with pairs as materialized (select * from app_private.inventory_auto_prefried_pairs_v1())
  select p.* into v_pair from pairs p where p.raw_id=p_inventory_item_id
    and (select count(*) from pairs other where other.prefried_id=p.prefried_id)=1;
  if found then
    select current_stock_units,name into v_pre_stock,v_pre_name
      from public.inventory_items where id=v_pair.prefried_id;
    -- Protect direct prefried orders (draft AND active), including same-order
    -- demand, event holds and undated demand. No anticipated prefried production
    -- is credited as physical stock. Preserve at least the canonical 10-day hold.
    select coalesce(sum(greatest(quantity_units,0)),0) into v_pre_held
    from public.inventory_planned_flows
    where inventory_item_id=v_pair.prefried_id
      and (effective_at<=greatest(v_end,v_now+interval '10 days') or effective_at is null)
      and ((flow_type='order_commitment' and status in ('draft','active'))
        or (flow_type='event_dispatch' and status='active'));
    v_pre_free := greatest(v_pre_stock-v_pre_held,0);
    v_pre_remaining := floor(v_pre_free*v_pair.ratio);
  end if;

  select count(*) filter(where flow_type in ('expected_receipt','planned_production') and effective_at<v_now),
    count(*) filter(where flow_type in ('expected_receipt','planned_production') and (effective_at is null or coalesce(quantity_units,0)<=0)),
    coalesce(sum(greatest(quantity_units,0)) filter(where flow_type in ('order_commitment','event_dispatch') and effective_at is null),0)
  into v_overdue,v_unconfirmed,v_undated
  from public.inventory_planned_flows
  where inventory_item_id=p_inventory_item_id and (effective_at<=v_end or effective_at is null)
    and ((flow_type='order_commitment' and status in ('draft','active'))
      or (flow_type in ('expected_receipt','planned_production','event_dispatch') and status='active'));

  for v_event in
    with relevant as (
      select *,flow_type in ('order_commitment','event_dispatch') as is_demand
      from public.inventory_planned_flows where inventory_item_id=p_inventory_item_id
        and effective_at<=v_end and quantity_units>0
        and ((flow_type='order_commitment' and status in ('draft','active'))
          or (flow_type in ('expected_receipt','planned_production','event_dispatch') and status='active'))
    ), events as (
      select greatest(effective_at,v_now) due_at,
        sum(case when is_demand then quantity_units else 0 end) demand,
        sum(case when not is_demand then quantity_units else 0 end) incoming,
        jsonb_agg(jsonb_build_object('order_id',order_id,'quantity_units',quantity_units))
          filter(where flow_type='order_commitment' and order_id is not null) orders
      from relevant where is_demand or effective_at>=v_now
      group by greatest(effective_at,v_now)
    ), checkpoints as (select v_now due_at union select due_at from events)
    select c.due_at,coalesce(e.demand,0) demand,coalesce(e.incoming,0) incoming,coalesce(e.orders,'[]') orders
    from checkpoints c left join events e using(due_at) order by c.due_at
  loop
    v_balance := v_balance+v_event.incoming;
    v_eligible := 0;
    -- Resolve only dates that actually need fallback; use canonical order sources,
    -- not names or category assumptions. Raw wholesale/event holds cannot switch.
    if v_pre_remaining>0 and v_event.demand>greatest(v_balance,0) then
      for v_demand in select value from jsonb_array_elements(v_event.orders) loop
        v_resolution := app_private.inventory_resolve_order_sale_v1((v_demand->>'order_id')::bigint);
        select value into v_line from jsonb_array_elements(v_resolution->'lines')
          where (value->>'inventory_item_id')::bigint=p_inventory_item_id;
        with recursive sources(value) as (
          select coalesce(v_line->'sources','[]'::jsonb)
          union all select child.value from sources s cross join lateral
            jsonb_array_elements(case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end) child(value)
        )
        select coalesce(sum((s.value->>'quantity_units')::numeric),0) into v_line_eligible
        from sources s where jsonb_typeof(s.value)='object' and exists(
          select 1 from public.product_inventory_links l
          where l.product_id=(s.value->>'leaf_product_id')::bigint
            and l.inventory_item_id=p_inventory_item_id and l.configuration_version=1 and l.deduction_stage='kitchen');
        -- The pending flow already excludes consumption. Remove already-covered
        -- units from source eligibility too, conservatively (same rule as fallback).
        v_eligible := v_eligible+least((v_demand->>'quantity_units')::numeric,
          greatest(v_line_eligible-greatest(coalesce((v_line->>'quantity_units')::numeric,0)
            -(v_demand->>'quantity_units')::numeric,0),0));
      end loop;
    end if;
    v_take := least(greatest(v_event.demand-greatest(v_balance,0),0),v_eligible,v_pre_remaining);
    v_pre_remaining := v_pre_remaining-v_take;
    v_pre_used := v_pre_used+v_take;
    v_balance := v_balance-v_event.demand+v_take;
    v_demand_total := v_demand_total+v_event.demand;
    v_incoming_total := v_incoming_total+v_event.incoming;
    v_depends_incoming := v_depends_incoming or (v_demand_total>v_stock+v_pre_used);
    v_deficit := greatest(-v_balance,0);
    v_additional := greatest(v_deficit-v_peak,0);
    if v_additional>0 then
      v_gaps := v_gaps||jsonb_build_array(jsonb_build_object(
        'needed_at',v_event.due_at,'additional_units',v_additional,'cumulative_required_units',v_deficit,
        'demand_through_date',v_demand_total,'incoming_through_date',v_incoming_total,
        'prefried_through_date',v_pre_used,'projected_balance',v_balance));
    end if;
    v_peak := greatest(v_peak,v_deficit);
  end loop;
  return jsonb_build_object(
    'status',case when v_peak>0 then 'needs_coverage' when v_undated>0 then 'needs_review'
      when v_depends_incoming then 'covered_with_incoming' else 'covered' end,
    'generated_at',v_now,'horizon_ends_at',v_end,'on_hand_units',v_stock,
    'required_units',v_peak,'first_need_at',v_gaps->0->'needed_at','first_need_units',v_gaps->0->'additional_units',
    'demand_units',v_demand_total,'incoming_units',v_incoming_total,
    'overdue_incoming_count',v_overdue,'unconfirmed_incoming_count',v_unconfirmed,'undated_demand_units',v_undated,
    'prefried_support',case when v_pair.prefried_id is not null then jsonb_build_object(
      'inventory_item_id',v_pair.prefried_id,'name',v_pre_name,'ratio',v_pair.ratio,
      'on_hand_services',v_pre_stock,'committed_services',v_pre_held,'free_services',v_pre_free,
      'available_units',floor(v_pre_free*v_pair.ratio),'allocated_units',v_pre_used) else null end,
    'gaps',v_gaps);
end;
$function$;
revoke all on function app_private.inventory_item_coverage_plan_v1(bigint,integer) from public,anon,authenticated,service_role;
comment on function app_private.inventory_item_coverage_plan_v1(bigint,integer) is
  'Read-only dated coverage: raw stock, timely raw supply, and recipe-mapped physical free prefried stock for cooked demand only. Prefried allocated once in time order; direct commitments protected. Does not reserve, deduct, or block orders.';
commit;
