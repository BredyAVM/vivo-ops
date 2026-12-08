CREATE OR REPLACE FUNCTION public.inventory_submit_draft_opening_v1(p_operation_id uuid, p_inventory_item_id bigint, p_counted_quantity_units numeric, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_item public.inventory_items%rowtype;
  v_count_id bigint;
  v_movement jsonb;
  v_movement_id bigint;
  v_existing_count_id bigint;
  v_now timestamptz := now();
begin
  if v_actor is null then
    raise exception 'Autenticacion requerida.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.user_roles role_row
    where role_row.user_id = v_actor and role_row.role = 'admin'::public.user_role
  ) then
    raise exception 'Solo administracion puede presentar la apertura incremental de un borrador.'
      using errcode = '42501';
  end if;
  if p_operation_id is null or p_inventory_item_id is null then
    raise exception 'operation_id e inventory_item_id son obligatorios.' using errcode = '22023';
  end if;
  if p_counted_quantity_units is null or p_counted_quantity_units < 0 then
    raise exception 'La existencia inicial debe ser mayor o igual a cero.' using errcode = '22023';
  end if;
  if p_notes is not null and char_length(btrim(p_notes)) > 1000 then
    raise exception 'La nota admite hasta 1.000 caracteres.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );

  if exists (
    select 1 from public.inventory_movements movement
    where movement.operation_id = p_operation_id
  ) then
    select count_line.inventory_count_id
    into v_existing_count_id
    from public.inventory_count_lines count_line
    join public.inventory_movements movement on movement.id = count_line.movement_id
    where movement.operation_id = p_operation_id
      and movement.reason_code = 'opening_balance'
    limit 1;

    if v_existing_count_id is null then
      raise exception 'La clave idempotente ya pertenece a otra operacion.' using errcode = '23505';
    end if;

    return app_private.inventory_operation_result_v1(p_operation_id)
      || jsonb_build_object(
        'status', 'replayed',
        'inventory_count_id', v_existing_count_id,
        'inventory_item_id', p_inventory_item_id
      );
  end if;

  select item.*
  into v_item
  from public.inventory_items item
  where item.id = p_inventory_item_id
  for update;

  if not found then
    raise exception 'Item de inventario no encontrado.' using errcode = 'P0002';
  end if;
  if not app_private.inventory_item_is_staged_draft_v1(v_item.id) then
    raise exception 'El item no es un borrador fisico elegible para apertura incremental.'
      using errcode = '22023';
  end if;
  if v_item.tracking_mode = 'not_tracked' then
    raise exception 'Un item no controlado no requiere apertura fisica.' using errcode = '22023';
  end if;
  if app_private.inventory_item_is_initialized_v1(v_item.id) then
    raise exception 'El item ya tiene una apertura canonica vigente.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from public.inventory_movements movement
    where movement.inventory_item_id = v_item.id
      and movement.operation_id is not null
      and not exists (
        select 1
        from public.inventory_movements reversal
        where reversal.reversal_of_movement_id = movement.id
      )
  ) then
    raise exception 'El item conserva una operacion canonica vigente y no puede abrirse de nuevo.'
      using errcode = '22023';
  end if;

  insert into public.inventory_counts (
    count_kind,
    status,
    responsible_role,
    requested_by_user_id,
    created_by_user_id,
    submitted_at,
    notes
  )
  values (
    'opening',
    'submitted',
    'admin'::public.user_role,
    v_actor,
    v_actor,
    v_now,
    nullif(btrim(p_notes), '')
  )
  returning id into v_count_id;

  v_movement := app_private.inventory_apply_delta_v1(
    p_operation_id,
    v_item.id,
    'stock_count',
    p_counted_quantity_units - v_item.current_stock_units,
    'opening_balance',
    coalesce(nullif(btrim(p_notes), ''), 'Apertura incremental de borrador'),
    null,
    null,
    v_actor,
    null
  );
  v_movement_id := (v_movement ->> 'movement_id')::bigint;

  insert into public.inventory_count_lines (
    inventory_count_id,
    inventory_item_id,
    expected_quantity_units,
    counted_quantity_units,
    line_status,
    note,
    movement_id,
    counted_by_user_id,
    counted_at
  )
  values (
    v_count_id,
    v_item.id,
    v_item.current_stock_units,
    p_counted_quantity_units,
    'submitted',
    nullif(btrim(p_notes), ''),
    v_movement_id,
    v_actor,
    v_now
  );

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count_id,
      'inventory_item_id', v_item.id,
      'count_kind', 'opening'
    );
end;
$function$;

CREATE OR REPLACE FUNCTION app_private.inventory_guard_unresolved_child_acceptance_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.status = 'accepted'
    and old.status is distinct from 'accepted'
    and exists (
      select 1
      from public.inventory_counts child
      where child.parent_count_id = new.id
        and child.status in ('open', 'submitted', 'recount_requested')
    )
  then
    raise exception 'Primero debe resolverse el reconteo vinculado antes de aceptar el conteo padre.'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app_private.inventory_item_is_initialized_v1(p_inventory_item_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.inventory_movements opening
    where opening.inventory_item_id = p_inventory_item_id
      and opening.operation_id is not null
      and opening.reason_code = 'opening_balance'
      and not exists (
        select 1
        from public.inventory_movements reversal
        where reversal.reversal_of_movement_id = opening.id
      )
  );
$function$;

CREATE OR REPLACE FUNCTION app_private.inventory_apply_delta_v1(p_operation_id uuid, p_inventory_item_id bigint, p_movement_type text, p_delta_units numeric, p_reason_code text, p_notes text, p_order_id bigint, p_inventory_lot_id bigint, p_actor_user_id uuid, p_reversal_of_movement_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_before numeric;
  v_after numeric;
  v_movement_id bigint;
begin
  if p_operation_id is null then
    raise exception 'operation_id es obligatorio.' using errcode = '22023';
  end if;

  if p_actor_user_id is null then
    raise exception 'actor_user_id es obligatorio.' using errcode = '22023';
  end if;

  if p_delta_units is null then
    raise exception 'El delta de inventario es obligatorio.' using errcode = '22023';
  end if;

  select item.current_stock_units
  into v_before
  from public.inventory_items item
  where item.id = p_inventory_item_id
  for update;

  if not found then
    raise exception 'Ítem de inventario % no encontrado.', p_inventory_item_id;
  end if;

  v_after := v_before + p_delta_units;
  perform pg_catalog.set_config('app.inventory_engine_write', 'on', true);

  insert into public.inventory_movements (
    inventory_item_id,
    movement_type,
    quantity_units,
    reason_code,
    notes,
    order_id,
    created_by_user_id,
    operation_id,
    reversal_of_movement_id,
    inventory_lot_id
  )
  values (
    p_inventory_item_id,
    p_movement_type,
    p_delta_units,
    nullif(btrim(p_reason_code), ''),
    nullif(btrim(p_notes), ''),
    p_order_id,
    p_actor_user_id,
    p_operation_id,
    p_reversal_of_movement_id,
    p_inventory_lot_id
  )
  returning id into v_movement_id;

  update public.inventory_items
  set current_stock_units = v_after
  where id = p_inventory_item_id;

  perform pg_catalog.set_config('app.inventory_engine_write', 'off', true);

  return jsonb_build_object(
    'movement_id', v_movement_id,
    'inventory_item_id', p_inventory_item_id,
    'before_units', v_before,
    'delta_units', p_delta_units,
    'after_units', v_after
  );
end;
$function$;
