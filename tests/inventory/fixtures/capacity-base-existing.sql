-- Audited production definition, captured 2026-12-09. No behavior changes.
CREATE OR REPLACE FUNCTION app_private.inventory_item_capacity_base_v1(p_inventory_item_id bigint, p_target_at timestamp with time zone, p_exclude_order_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_item record;
  v_target_at timestamptz;
  v_horizon_end timestamptz := now() + interval '10 days';
  v_available numeric;
  v_available_without_incoming numeric;
  v_minimum_at timestamptz;
  v_incoming_through_target numeric;
  v_committed_through_target numeric;
begin
  if p_target_at is null then
    raise exception 'La fecha objetivo es obligatoria.' using errcode = '22023';
  end if;

  select item.id, item.name, item.current_stock_units
  into v_item
  from public.inventory_items item
  where item.id = p_inventory_item_id;

  if not found then
    raise exception 'Ãtem de inventario % no encontrado.', p_inventory_item_id
      using errcode = '22023';
  end if;

  v_target_at := greatest(p_target_at, now());

  if v_target_at > v_horizon_end then
    return jsonb_build_object(
      'status', 'outside_horizon',
      'inventory_item_id', v_item.id,
      'inventory_item_name', v_item.name,
      'target_at', v_target_at,
      'horizon_ends_at', v_horizon_end,
      'on_hand_units', v_item.current_stock_units,
      'available_without_affecting_commitments', null
    );
  end if;

  if not app_private.inventory_item_is_initialized_v1(v_item.id) then
    return jsonb_build_object(
      'status', 'requires_opening',
      'inventory_item_id', v_item.id,
      'inventory_item_name', v_item.name,
      'target_at', v_target_at,
      'horizon_ends_at', v_horizon_end,
      'on_hand_units', v_item.current_stock_units,
      'available_without_affecting_commitments', null
    );
  end if;

  with relevant_flows as (
    select
      flow.effective_at,
      case
        when flow.flow_type in ('order_commitment', 'event_dispatch') then -flow.quantity_units
        else flow.quantity_units
      end as delta_with_incoming,
      case
        when flow.flow_type in ('order_commitment', 'event_dispatch') then -flow.quantity_units
        else 0::numeric
      end as delta_without_incoming,
      case
        when flow.flow_type in ('expected_receipt', 'planned_production')
        then flow.quantity_units
        else 0::numeric
      end as incoming_units,
      case
        when flow.flow_type = 'order_commitment' then flow.quantity_units
        else 0::numeric
      end as commitment_units
    from public.inventory_planned_flows flow
    where flow.inventory_item_id = v_item.id
      and flow.effective_at is not null
      and flow.effective_at <= v_horizon_end
      and (p_exclude_order_id is null or flow.order_id is distinct from p_exclude_order_id)
      and (
        (
          flow.flow_type = 'order_commitment'
          and flow.status in ('draft', 'active')
        )
        or (
          flow.flow_type in ('expected_receipt', 'planned_production', 'event_dispatch')
          and flow.status = 'active'
        )
      )
  ),
  events as (
    select
      flow.effective_at,
      sum(flow.delta_with_incoming) as delta_with_incoming,
      sum(flow.delta_without_incoming) as delta_without_incoming
    from relevant_flows flow
    group by flow.effective_at
  ),
  checkpoints as (
    select v_target_at as checkpoint_at
    union
    select event.effective_at
    from events event
    where event.effective_at > v_target_at
  ),
  balances as (
    select
      checkpoint.checkpoint_at,
      v_item.current_stock_units + coalesce((
        select sum(event.delta_with_incoming)
        from events event
        where event.effective_at <= checkpoint.checkpoint_at
      ), 0) as balance_with_incoming,
      v_item.current_stock_units + coalesce((
        select sum(event.delta_without_incoming)
        from events event
        where event.effective_at <= checkpoint.checkpoint_at
      ), 0) as balance_without_incoming
    from checkpoints checkpoint
  )
  select
    greatest(min(balance.balance_with_incoming), 0),
    greatest(min(balance.balance_without_incoming), 0),
    (array_agg(balance.checkpoint_at order by balance.balance_with_incoming, balance.checkpoint_at))[1],
    coalesce((
      select sum(flow.incoming_units)
      from relevant_flows flow
      where flow.effective_at <= v_target_at
    ), 0),
    coalesce((
      select sum(flow.commitment_units)
      from relevant_flows flow
      where flow.effective_at <= v_target_at
    ), 0)
  into
    v_available,
    v_available_without_incoming,
    v_minimum_at,
    v_incoming_through_target,
    v_committed_through_target
  from balances balance;

  return jsonb_build_object(
    'status', 'evaluated',
    'inventory_item_id', v_item.id,
    'inventory_item_name', v_item.name,
    'target_at', v_target_at,
    'horizon_ends_at', v_horizon_end,
    'on_hand_units', v_item.current_stock_units,
    'available_without_affecting_commitments', v_available,
    'available_without_incoming', v_available_without_incoming,
    'minimum_projected_at', v_minimum_at,
    'incoming_through_target', v_incoming_through_target,
    'committed_through_target', v_committed_through_target
  );
end;
$function$;
