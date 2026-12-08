CREATE OR REPLACE FUNCTION app_private.inventory_capture_count_submitter_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if old.status = 'open'
    and new.status = 'submitted'
    and new.submitted_by_user_id is null
  then
    new.submitted_by_user_id := auth.uid();
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_submit_count_v1(p_operation_id uuid, p_count_kind text, p_lines jsonb, p_notes text DEFAULT NULL::text, p_parent_count_id bigint DEFAULT NULL::bigint, p_existing_count_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_is_kitchen boolean;
  v_responsible_role public.user_role;
  v_count_id bigint;
  v_existing_operation_count_id bigint;
  v_item_ids bigint[];
  v_line_count integer;
  v_distinct_count integer;
  v_line record;
  v_item record;
  v_expected numeric;
  v_delta numeric;
  v_movement jsonb;
  v_movement_id bigint;
  v_now timestamptz := now();
begin
  if v_actor is null then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  select
    exists (
      select 1 from public.user_roles ur where ur.user_id = v_actor and ur.role = 'admin'
    ),
    exists (
      select 1 from public.user_roles ur where ur.user_id = v_actor and ur.role = 'kitchen'
    )
  into v_is_admin, v_is_kitchen;

  if not v_is_admin and not v_is_kitchen then
    raise exception 'Solo cocina o administración pueden presentar conteos.' using errcode = '42501';
  end if;

  if p_operation_id is null then
    raise exception 'operation_id es obligatorio.' using errcode = '22023';
  end if;

  if p_count_kind not in ('opening', 'shift_change', 'requested', 'recount', 'periodic') then
    raise exception 'Tipo de conteo inválido.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) > 200
  then
    raise exception 'El conteo debe contener entre 1 y 200 líneas.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );

  if exists (
    select 1 from public.inventory_movements m where m.operation_id = p_operation_id
  ) then
    select line.inventory_count_id
    into v_existing_operation_count_id
    from public.inventory_count_lines line
    join public.inventory_movements movement on movement.id = line.movement_id
    where movement.operation_id = p_operation_id
    limit 1;

    if v_existing_operation_count_id is null then
      raise exception 'La clave idempotente ya pertenece a otra operación.' using errcode = '23505';
    end if;

    return app_private.inventory_operation_result_v1(p_operation_id)
      || jsonb_build_object(
        'status', 'replayed',
        'inventory_count_id', v_existing_operation_count_id
      );
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_lines) element
    where jsonb_typeof(element) <> 'object'
      or nullif(element ->> 'inventory_item_id', '') is null
      or nullif(element ->> 'counted_quantity_units', '') is null
  ) then
    raise exception 'Cada línea requiere inventory_item_id y counted_quantity_units.' using errcode = '22023';
  end if;

  select
    count(*),
    count(distinct (element ->> 'inventory_item_id')::bigint),
    array_agg(distinct (element ->> 'inventory_item_id')::bigint order by (element ->> 'inventory_item_id')::bigint)
  into v_line_count, v_distinct_count, v_item_ids
  from jsonb_array_elements(p_lines) element;

  if v_line_count <> v_distinct_count then
    raise exception 'Un ítem no puede repetirse dentro del mismo conteo.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lines) element
    where (element ->> 'counted_quantity_units')::numeric < 0
  ) then
    raise exception 'Las cantidades contadas no pueden ser negativas.' using errcode = '22023';
  end if;

  perform 1
  from public.inventory_items item
  where item.id = any(v_item_ids)
  order by item.id
  for update;

  if (
    select count(*) from public.inventory_items item where item.id = any(v_item_ids)
  ) <> cardinality(v_item_ids) then
    raise exception 'El conteo contiene ítems inexistentes.';
  end if;

  if exists (
    select 1
    from public.inventory_items item
    where item.id = any(v_item_ids)
      and (
        not item.is_active
        or item.tracking_mode = 'not_tracked'
        or item.merged_into_item_id is not null
      )
  ) then
    raise exception 'El conteo contiene un ítem no operativo.';
  end if;

  if p_count_kind = 'opening' then
    if not v_is_admin then
      raise exception 'Solo administración puede presentar el conteo de apertura.' using errcode = '42501';
    end if;

    if exists (
      select 1 from unnest(v_item_ids) item_id
      where app_private.inventory_item_is_initialized_v1(item_id)
    ) then
      raise exception 'La apertura contiene un ítem ya inicializado.';
    end if;
  elsif exists (
    select 1 from unnest(v_item_ids) item_id
    where not app_private.inventory_item_is_initialized_v1(item_id)
  ) then
    raise exception 'Todos los ítems requieren apertura antes del conteo operativo.';
  end if;

  v_responsible_role := case when v_is_kitchen then 'kitchen'::public.user_role else 'admin'::public.user_role end;

  if p_existing_count_id is not null then
    select count_header.id, count_header.responsible_role
    into v_count_id, v_responsible_role
    from public.inventory_counts count_header
    where count_header.id = p_existing_count_id
      and count_header.status = 'open'
      and count_header.count_kind = p_count_kind
    for update;

    if not found then
      raise exception 'La solicitud de conteo ya no está abierta o no coincide con el tipo indicado.';
    end if;

    if not v_is_admin and v_responsible_role <> 'kitchen'::public.user_role then
      raise exception 'La solicitud no corresponde al rol de cocina.' using errcode = '42501';
    end if;

    if p_parent_count_id is not null then
      raise exception 'parent_count_id no se envía al completar una solicitud existente.' using errcode = '22023';
    end if;

    if (
      select count(*)
      from public.inventory_count_lines line
      where line.inventory_count_id = v_count_id and line.line_status = 'pending'
    ) <> cardinality(v_item_ids)
    or exists (
      select 1
      from public.inventory_count_lines line
      where line.inventory_count_id = v_count_id
        and line.line_status = 'pending'
        and line.inventory_item_id <> all(v_item_ids)
    ) then
      raise exception 'Las líneas enviadas no coinciden con la solicitud abierta.';
    end if;
  else
    if p_count_kind = 'recount' and p_parent_count_id is null then
      raise exception 'Un reconteo requiere parent_count_id.' using errcode = '22023';
    end if;

    if p_count_kind <> 'recount' and p_parent_count_id is not null then
      raise exception 'Solo un reconteo puede tener parent_count_id.' using errcode = '22023';
    end if;

    insert into public.inventory_counts (
      count_kind,
      status,
      responsible_role,
      parent_count_id,
      requested_by_user_id,
      created_by_user_id,
      submitted_at,
      notes
    )
    values (
      p_count_kind,
      'submitted',
      v_responsible_role,
      p_parent_count_id,
      case when p_count_kind in ('requested', 'recount') then v_actor else null end,
      v_actor,
      v_now,
      nullif(btrim(p_notes), '')
    )
    returning id into v_count_id;
  end if;

  for v_line in
    select
      (element ->> 'inventory_item_id')::bigint as inventory_item_id,
      (element ->> 'counted_quantity_units')::numeric as counted_quantity_units,
      nullif(btrim(element ->> 'note'), '') as note
    from jsonb_array_elements(p_lines) element
    order by (element ->> 'inventory_item_id')::bigint
  loop
    select item.*
    into v_item
    from public.inventory_items item
    where item.id = v_line.inventory_item_id;

    if p_existing_count_id is not null then
      select line.expected_quantity_units
      into v_expected
      from public.inventory_count_lines line
      where line.inventory_count_id = v_count_id
        and line.inventory_item_id = v_line.inventory_item_id
        and line.line_status = 'pending';
    else
      v_expected := v_item.current_stock_units;
    end if;

    v_delta := v_line.counted_quantity_units - v_item.current_stock_units;

    v_movement := app_private.inventory_apply_delta_v1(
      p_operation_id,
      v_line.inventory_item_id,
      'stock_count',
      v_delta,
      case when p_count_kind = 'opening' then 'opening_balance' else 'physical_count' end,
      coalesce(v_line.note, p_notes),
      null,
      null,
      v_actor,
      null
    );
    v_movement_id := (v_movement ->> 'movement_id')::bigint;

    if p_existing_count_id is null then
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
        v_line.inventory_item_id,
        v_expected,
        v_line.counted_quantity_units,
        'submitted',
        v_line.note,
        v_movement_id,
        v_actor,
        v_now
      );
    else
      update public.inventory_count_lines
      set counted_quantity_units = v_line.counted_quantity_units,
          line_status = 'submitted',
          note = coalesce(v_line.note, note),
          movement_id = v_movement_id,
          counted_by_user_id = v_actor,
          counted_at = v_now
      where inventory_count_id = v_count_id
        and inventory_item_id = v_line.inventory_item_id
        and line_status = 'pending';
    end if;
  end loop;

  if p_existing_count_id is not null then
    update public.inventory_counts
    set status = 'submitted',
        submitted_at = v_now,
        notes = coalesce(nullif(btrim(p_notes), ''), notes)
    where id = v_count_id;
  end if;

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count_id,
      'count_kind', p_count_kind
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_review_count_v1(p_inventory_count_id bigint, p_action text, p_line_ids bigint[] DEFAULT NULL::bigint[], p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_count record;
  v_parent_count record;
  v_recount_id bigint;
  v_child_count_id bigint;
  v_parent_count_id bigint;
  v_now timestamptz := now();
begin
  if v_actor is null then
    raise exception 'AutenticaciÃ³n requerida.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
  ) then
    raise exception 'Solo Master o administraciÃ³n pueden revisar conteos.' using errcode = '42501';
  end if;

  if p_action not in ('accept', 'request_recount') then
    raise exception 'AcciÃ³n de revisiÃ³n invÃ¡lida.' using errcode = '22023';
  end if;

  select count_header.*
  into v_count
  from public.inventory_counts count_header
  where count_header.id = p_inventory_count_id
  for update;

  if not found then
    raise exception 'Conteo no encontrado.';
  end if;

  if p_action = 'accept' then
    if v_count.status = 'accepted' then
      return jsonb_build_object(
        'status', 'replayed',
        'inventory_count_id', v_count.id,
        'review_action', 'accept'
      );
    end if;

    if v_count.status <> 'submitted' then
      raise exception 'Solo un conteo presentado puede aceptarse.';
    end if;

    update public.inventory_count_lines
    set line_status = 'accepted',
        reviewed_by_user_id = v_actor,
        reviewed_at = v_now
    where inventory_count_id = v_count.id
      and line_status = 'submitted';

    update public.inventory_counts
    set status = 'accepted',
        reviewed_by_user_id = v_actor,
        reviewed_at = v_now,
        notes = case
          when nullif(btrim(p_notes), '') is null then notes
          when notes is null then btrim(p_notes)
          else notes || E'\n' || btrim(p_notes)
        end
    where id = v_count.id;

    v_child_count_id := v_count.id;
    v_parent_count_id := v_count.parent_count_id;

    while v_parent_count_id is not null loop
      select parent_header.*
      into v_parent_count
      from public.inventory_counts parent_header
      where parent_header.id = v_parent_count_id
      for update;

      if not found then
        raise exception 'La cadena de reconteo referencia un conteo padre inexistente.';
      end if;

      update public.inventory_count_lines parent_line
      set line_status = 'accepted',
          reviewed_by_user_id = v_actor,
          reviewed_at = v_now
      where parent_line.inventory_count_id = v_parent_count.id
        and parent_line.line_status = 'recount_requested'
        and exists (
          select 1
          from public.inventory_count_lines child_line
          where child_line.inventory_count_id = v_child_count_id
            and child_line.recounted_from_line_id = parent_line.id
            and child_line.line_status = 'accepted'
        );

      if exists (
        select 1
        from public.inventory_count_lines unresolved_line
        where unresolved_line.inventory_count_id = v_parent_count.id
          and unresolved_line.line_status <> 'accepted'
      ) then
        exit;
      end if;

      update public.inventory_counts
      set status = 'accepted',
          reviewed_by_user_id = v_actor,
          reviewed_at = v_now
      where id = v_parent_count.id;

      v_child_count_id := v_parent_count.id;
      v_parent_count_id := v_parent_count.parent_count_id;
    end loop;

    return jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count.id,
      'review_action', 'accept'
    );
  end if;

  if v_count.status <> 'submitted' then
    raise exception 'Solo un conteo presentado puede enviarse a reconteo.';
  end if;

  if p_line_ids is null or cardinality(p_line_ids) = 0 then
    raise exception 'Debes seleccionar al menos una lÃ­nea para reconteo.' using errcode = '22023';
  end if;

  if cardinality(p_line_ids) <> (
    select count(distinct line_id) from unnest(p_line_ids) line_id
  ) then
    raise exception 'Las lÃ­neas de reconteo no pueden repetirse.' using errcode = '22023';
  end if;

  if (
    select count(*)
    from public.inventory_count_lines count_line
    where count_line.inventory_count_id = v_count.id
      and count_line.id = any(p_line_ids)
      and count_line.line_status = 'submitted'
  ) <> cardinality(p_line_ids) then
    raise exception 'Una o mÃ¡s lÃ­neas no pertenecen al conteo presentado.';
  end if;

  if exists (
    select 1
    from public.inventory_counts child_header
    where child_header.parent_count_id = v_count.id
      and child_header.status in ('open', 'submitted', 'recount_requested')
  ) then
    raise exception 'Ya existe un reconteo pendiente para este conteo.';
  end if;

  insert into public.inventory_counts (
    count_kind,
    status,
    responsible_role,
    parent_count_id,
    requested_by_user_id,
    created_by_user_id,
    notes
  )
  values (
    'recount',
    'open',
    v_count.responsible_role,
    v_count.id,
    v_actor,
    v_actor,
    nullif(btrim(p_notes), '')
  )
  returning id into v_recount_id;

  insert into public.inventory_count_lines (
    inventory_count_id,
    inventory_item_id,
    expected_quantity_units,
    line_status,
    recounted_from_line_id
  )
  select
    v_recount_id,
    original_line.inventory_item_id,
    item.current_stock_units,
    'pending',
    original_line.id
  from public.inventory_count_lines original_line
  join public.inventory_items item on item.id = original_line.inventory_item_id
  where original_line.inventory_count_id = v_count.id
    and original_line.id = any(p_line_ids)
  order by original_line.id;

  update public.inventory_count_lines
  set line_status = case when id = any(p_line_ids) then 'recount_requested' else 'accepted' end,
      reviewed_by_user_id = v_actor,
      reviewed_at = v_now
  where inventory_count_id = v_count.id
    and line_status = 'submitted';

  update public.inventory_counts
  set status = 'recount_requested',
      reviewed_by_user_id = v_actor,
      reviewed_at = v_now,
      notes = case
        when nullif(btrim(p_notes), '') is null then notes
        when notes is null then btrim(p_notes)
        else notes || E'\n' || btrim(p_notes)
      end
  where id = v_count.id;

  return jsonb_build_object(
    'status', 'applied',
    'inventory_count_id', v_count.id,
    'review_action', 'request_recount',
    'recount_inventory_count_id', v_recount_id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_request_supplemental_recount_v1(p_parent_count_id bigint, p_line_ids bigint[], p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_parent public.inventory_counts%rowtype;
  v_recount_id bigint;
  v_now timestamptz := now();
  v_added_count integer;
  v_was_open boolean := false;
begin
  if v_actor is null then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
  ) then
    raise exception 'Solo Máster o Administración pueden ampliar un reconteo.'
      using errcode = '42501';
  end if;

  if p_parent_count_id is null or p_parent_count_id <= 0 then
    raise exception 'El conteo padre es obligatorio.' using errcode = '22023';
  end if;

  if p_line_ids is null or cardinality(p_line_ids) = 0 then
    raise exception 'Selecciona al menos un ítem para el reconteo complementario.'
      using errcode = '22023';
  end if;

  if cardinality(p_line_ids) > 200 then
    raise exception 'El reconteo admite hasta 200 ítems.' using errcode = '22023';
  end if;

  if cardinality(p_line_ids) <> (
    select count(distinct selected.line_id)
    from unnest(p_line_ids) selected(line_id)
  ) then
    raise exception 'Una línea no puede repetirse.' using errcode = '22023';
  end if;

  if length(coalesce(p_notes, '')) > 1000 then
    raise exception 'La nota admite hasta 1.000 caracteres.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(p_parent_count_id);

  select count_header.*
  into v_parent
  from public.inventory_counts count_header
  where count_header.id = p_parent_count_id
  for update;

  if not found then
    raise exception 'Conteo padre no encontrado.';
  end if;

  if v_parent.status not in ('accepted', 'recount_requested') then
    raise exception 'El conteo debe estar aceptado o tener un reconteo en curso.'
      using errcode = '22023';
  end if;

  if (
    select count(*)
    from public.inventory_count_lines parent_line
    where parent_line.inventory_count_id = v_parent.id
      and parent_line.id = any(p_line_ids)
      and parent_line.line_status = 'accepted'
  ) <> cardinality(p_line_ids) then
    raise exception 'Uno o más ítems ya están en reconteo o no pertenecen al conteo padre.'
      using errcode = '22023';
  end if;

  -- If a sibling recount is still open, extend it. Submitted recounts stay
  -- immutable; in that case a second sibling is created and both remain linked.
  select child.id
  into v_recount_id
  from public.inventory_counts child
  where child.parent_count_id = v_parent.id
    and child.count_kind = 'recount'
    and child.status = 'open'
  order by child.id desc
  limit 1
  for update;

  if found then
    v_was_open := true;
  else
    insert into public.inventory_counts (
      count_kind,
      status,
      responsible_role,
      parent_count_id,
      requested_by_user_id,
      created_by_user_id,
      notes
    )
    values (
      'recount',
      'open',
      v_parent.responsible_role,
      v_parent.id,
      v_actor,
      v_actor,
      nullif(btrim(p_notes), '')
    )
    returning id into v_recount_id;
  end if;

  insert into public.inventory_count_lines (
    inventory_count_id,
    inventory_item_id,
    expected_quantity_units,
    line_status,
    recounted_from_line_id
  )
  select
    v_recount_id,
    parent_line.inventory_item_id,
    item.current_stock_units,
    'pending',
    parent_line.id
  from public.inventory_count_lines parent_line
  join public.inventory_items item on item.id = parent_line.inventory_item_id
  where parent_line.inventory_count_id = v_parent.id
    and parent_line.id = any(p_line_ids)
    and parent_line.line_status = 'accepted'
  order by parent_line.id;
  get diagnostics v_added_count = row_count;

  if v_added_count <> cardinality(p_line_ids) then
    raise exception 'No se pudieron preparar todos los ítems seleccionados.';
  end if;

  update public.inventory_count_lines parent_line
  set line_status = 'recount_requested',
      reviewed_by_user_id = v_actor,
      reviewed_at = v_now
  where parent_line.inventory_count_id = v_parent.id
    and parent_line.id = any(p_line_ids)
    and parent_line.line_status = 'accepted';

  update public.inventory_counts
  set status = 'recount_requested',
      reviewed_by_user_id = v_actor,
      reviewed_at = v_now,
      notes = case
        when nullif(btrim(p_notes), '') is null then notes
        when notes is null then btrim(p_notes)
        else notes || E'\n' || btrim(p_notes)
      end
  where id = v_parent.id;

  if v_was_open and nullif(btrim(p_notes), '') is not null then
    update public.inventory_counts
    set notes = case
      when notes is null then btrim(p_notes)
      else notes || E'\n' || btrim(p_notes)
    end
    where id = v_recount_id;
  end if;

  return jsonb_build_object(
    'status', case when v_was_open then 'expanded' else 'created' end,
    'inventory_count_id', v_parent.id,
    'recount_inventory_count_id', v_recount_id,
    'added_line_count', v_added_count
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_request_count_v1(p_operation_id uuid, p_inventory_item_ids bigint[], p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_count_id bigint;
  v_due_at timestamptz;
  v_item_ids bigint[];
  v_conflicting_items text;
begin
  if v_actor is null then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
  ) then
    raise exception 'Solo Máster o Administración pueden solicitar conteos.' using errcode = '42501';
  end if;

  if p_operation_id is null then
    raise exception 'La clave de operación es obligatoria.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );

  select count_header.id
  into v_count_id
  from public.inventory_counts count_header
  where count_header.request_operation_id = p_operation_id;

  if found then
    return jsonb_build_object(
      'status', 'replayed',
      'inventory_count_id', v_count_id
    );
  end if;

  if p_inventory_item_ids is null
    or cardinality(p_inventory_item_ids) = 0
    or cardinality(p_inventory_item_ids) > 200 then
    raise exception 'La solicitud debe incluir entre 1 y 200 ítems.' using errcode = '22023';
  end if;

  if array_position(p_inventory_item_ids, null) is not null then
    raise exception 'La solicitud contiene un ítem inválido.' using errcode = '22023';
  end if;

  select array_agg(distinct item_id order by item_id)
  into v_item_ids
  from unnest(p_inventory_item_ids) item_id;

  if cardinality(v_item_ids) <> cardinality(p_inventory_item_ids) then
    raise exception 'Un ítem no puede repetirse en la misma solicitud.' using errcode = '22023';
  end if;

  if nullif(btrim(p_notes), '') is not null and length(btrim(p_notes)) > 1000 then
    raise exception 'La nota admite hasta 1.000 caracteres.' using errcode = '22023';
  end if;

  v_due_at := coalesce(p_due_at, now() + interval '30 minutes');
  if v_due_at < now() then
    raise exception 'La fecha límite del conteo no puede estar en el pasado.' using errcode = '22023';
  end if;

  perform item.id
  from public.inventory_items item
  where item.id = any(v_item_ids)
  order by item.id
  for share;

  if (
    select count(*)
    from public.inventory_items item
    where item.id = any(v_item_ids)
      and item.is_active
      and item.merged_into_item_id is null
      and item.tracking_mode in ('transactional', 'periodic_count')
      and app_private.inventory_item_is_initialized_v1(item.id)
  ) <> cardinality(v_item_ids) then
    raise exception 'Uno o más ítems no están activos, inventariables o inicializados.' using errcode = '22023';
  end if;

  select string_agg(item.name, ', ' order by item.name)
  into v_conflicting_items
  from public.inventory_count_lines count_line
  join public.inventory_counts count_header
    on count_header.id = count_line.inventory_count_id
  join public.inventory_items item
    on item.id = count_line.inventory_item_id
  where count_line.inventory_item_id = any(v_item_ids)
    and count_header.status in ('open', 'submitted', 'recount_requested')
    and count_line.line_status in ('pending', 'submitted', 'recount_requested');

  if v_conflicting_items is not null then
    raise exception 'Ya existe un conteo pendiente para: %.', v_conflicting_items
      using errcode = '23505';
  end if;

  insert into public.inventory_counts (
    count_kind,
    status,
    responsible_role,
    requested_by_user_id,
    created_by_user_id,
    due_at,
    notes,
    request_operation_id
  )
  values (
    'requested',
    'open',
    'kitchen',
    v_actor,
    v_actor,
    v_due_at,
    nullif(btrim(p_notes), ''),
    p_operation_id
  )
  returning id into v_count_id;

  insert into public.inventory_count_lines (
    inventory_count_id,
    inventory_item_id,
    expected_quantity_units,
    line_status
  )
  select
    v_count_id,
    item.id,
    item.current_stock_units,
    'pending'
  from public.inventory_items item
  where item.id = any(v_item_ids)
  order by item.id;

  return jsonb_build_object(
    'status', 'applied',
    'inventory_count_id', v_count_id,
    'item_count', cardinality(v_item_ids),
    'due_at', v_due_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION app_private.inventory_item_is_staged_draft_v1(p_inventory_item_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.inventory_items item
    where item.id = p_inventory_item_id
      and not item.is_active
      and item.merged_into_item_id is null
      and item.tracking_mode in ('transactional', 'periodic_count', 'not_tracked')
      and not exists (
        select 1
        from public.inventory_movements legacy_movement
        where legacy_movement.inventory_item_id = item.id
          and legacy_movement.operation_id is null
      )
      and not exists (
        select 1
        from public.inventory_movements canonical_movement
        where canonical_movement.inventory_item_id = item.id
          and canonical_movement.operation_id is not null
          and not (
            (
              canonical_movement.movement_type = 'stock_count'
              and canonical_movement.reason_code in ('opening_balance', 'physical_count')
            )
            or (
              canonical_movement.movement_type = 'reversal'
              and exists (
                select 1
                from public.inventory_movements original
                where original.id = canonical_movement.reversal_of_movement_id
                  and original.inventory_item_id = item.id
                  and original.movement_type = 'stock_count'
              )
            )
          )
      )
  );
$function$;

CREATE OR REPLACE FUNCTION public.inventory_submit_staged_recount_v1(p_operation_id uuid, p_existing_count_id bigint, p_lines jsonb, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_is_kitchen boolean;
  v_count public.inventory_counts%rowtype;
  v_item_ids bigint[];
  v_line_count integer;
  v_distinct_count integer;
  v_line record;
  v_item public.inventory_items%rowtype;
  v_delta numeric;
  v_movement jsonb;
  v_movement_id bigint;
  v_existing_operation_count_id bigint;
  v_now timestamptz := now();
begin
  if v_actor is null then
    raise exception 'Autenticacion requerida.' using errcode = '42501';
  end if;

  select
    exists (
      select 1 from public.user_roles role_row
      where role_row.user_id = v_actor and role_row.role = 'admin'::public.user_role
    ),
    exists (
      select 1 from public.user_roles role_row
      where role_row.user_id = v_actor and role_row.role = 'kitchen'::public.user_role
    )
  into v_is_admin, v_is_kitchen;

  if not v_is_admin and not v_is_kitchen then
    raise exception 'Solo cocina o administracion pueden presentar reconteos.' using errcode = '42501';
  end if;
  if p_operation_id is null or p_existing_count_id is null then
    raise exception 'operation_id y existing_count_id son obligatorios.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) > 200
  then
    raise exception 'El reconteo debe contener entre 1 y 200 lineas.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_lines) element
    where jsonb_typeof(element) <> 'object'
      or nullif(element ->> 'inventory_item_id', '') is null
      or nullif(element ->> 'counted_quantity_units', '') is null
      or (element ->> 'counted_quantity_units')::numeric < 0
  ) then
    raise exception 'Cada linea requiere item y cantidad no negativa.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );

  if exists (
    select 1 from public.inventory_movements movement
    where movement.operation_id = p_operation_id
  ) then
    select count_line.inventory_count_id
    into v_existing_operation_count_id
    from public.inventory_count_lines count_line
    join public.inventory_movements movement on movement.id = count_line.movement_id
    where movement.operation_id = p_operation_id
    limit 1;

    if v_existing_operation_count_id is distinct from p_existing_count_id then
      raise exception 'La clave idempotente ya pertenece a otra operacion.' using errcode = '23505';
    end if;

    return app_private.inventory_operation_result_v1(p_operation_id)
      || jsonb_build_object(
        'status', 'replayed',
        'inventory_count_id', p_existing_count_id,
        'count_kind', 'recount'
      );
  end if;

  select
    count(*),
    count(distinct (element ->> 'inventory_item_id')::bigint),
    array_agg(
      distinct (element ->> 'inventory_item_id')::bigint
      order by (element ->> 'inventory_item_id')::bigint
    )
  into v_line_count, v_distinct_count, v_item_ids
  from jsonb_array_elements(p_lines) element;

  if v_line_count <> v_distinct_count then
    raise exception 'Un item no puede repetirse dentro del reconteo.' using errcode = '22023';
  end if;

  perform 1
  from public.inventory_items item
  where item.id = any(v_item_ids)
  order by item.id
  for update;

  if (select count(*) from public.inventory_items item where item.id = any(v_item_ids))
    <> cardinality(v_item_ids)
  then
    raise exception 'El reconteo contiene items inexistentes.' using errcode = '22023';
  end if;

  select count_header.*
  into v_count
  from public.inventory_counts count_header
  where count_header.id = p_existing_count_id
    and count_header.status = 'open'
    and count_header.count_kind = 'recount'
  for update;

  if not found then
    raise exception 'La solicitud de reconteo ya no esta abierta.' using errcode = '22023';
  end if;
  if not v_is_admin and v_count.responsible_role <> 'kitchen'::public.user_role then
    raise exception 'La solicitud no corresponde al rol de cocina.' using errcode = '42501';
  end if;
  if (
    select count(*)
    from public.inventory_count_lines count_line
    where count_line.inventory_count_id = v_count.id
      and count_line.line_status = 'pending'
  ) <> cardinality(v_item_ids)
    or exists (
      select 1
      from public.inventory_count_lines count_line
      where count_line.inventory_count_id = v_count.id
        and count_line.line_status = 'pending'
        and count_line.inventory_item_id <> all(v_item_ids)
    )
  then
    raise exception 'Las lineas enviadas no coinciden con la solicitud abierta.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.inventory_items item
    where item.id = any(v_item_ids)
      and (
        item.merged_into_item_id is not null
        or item.tracking_mode = 'not_tracked'
        or not app_private.inventory_item_is_initialized_v1(item.id)
        or (not item.is_active and not app_private.inventory_item_is_staged_draft_v1(item.id))
      )
  ) then
    raise exception 'El reconteo contiene un item no operativo o ajeno a borradores.'
      using errcode = '22023';
  end if;

  for v_line in
    select
      (element ->> 'inventory_item_id')::bigint as inventory_item_id,
      (element ->> 'counted_quantity_units')::numeric as counted_quantity_units,
      nullif(btrim(element ->> 'note'), '') as note
    from jsonb_array_elements(p_lines) element
    order by (element ->> 'inventory_item_id')::bigint
  loop
    select item.*
    into v_item
    from public.inventory_items item
    where item.id = v_line.inventory_item_id;

    v_delta := v_line.counted_quantity_units - v_item.current_stock_units;
    v_movement := app_private.inventory_apply_delta_v1(
      p_operation_id,
      v_item.id,
      'stock_count',
      v_delta,
      'physical_count',
      coalesce(v_line.note, nullif(btrim(p_notes), ''), 'Reconteo de apertura incremental'),
      null,
      null,
      v_actor,
      null
    );
    v_movement_id := (v_movement ->> 'movement_id')::bigint;

    update public.inventory_count_lines
    set counted_quantity_units = v_line.counted_quantity_units,
        line_status = 'submitted',
        note = coalesce(v_line.note, note),
        movement_id = v_movement_id,
        counted_by_user_id = v_actor,
        counted_at = v_now
    where inventory_count_id = v_count.id
      and inventory_item_id = v_item.id
      and line_status = 'pending';
  end loop;

  update public.inventory_counts
  set status = 'submitted',
      submitted_at = v_now,
      notes = coalesce(nullif(btrim(p_notes), ''), notes)
  where id = v_count.id;

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count.id,
      'count_kind', 'recount'
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_submit_shift_count_with_recount_v1(p_operation_id uuid, p_lines jsonb, p_notes text DEFAULT NULL::text, p_existing_count_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_submit_result jsonb;
  v_recount_result jsonb;
  v_count_id bigint;
begin
  v_submit_result := public.inventory_submit_count_v1(
    p_operation_id,
    'shift_change',
    p_lines,
    p_notes,
    null,
    p_existing_count_id
  );
  v_count_id := nullif(v_submit_result ->> 'inventory_count_id', '')::bigint;
  if v_count_id is null then
    raise exception 'El conteo presentado no devolvió un identificador.';
  end if;

  v_recount_result := public.inventory_prepare_automatic_recount_v1(v_count_id);
  return v_submit_result || jsonb_build_object(
    'recount_inventory_count_id', v_recount_result -> 'recount_inventory_count_id',
    'variance_count', coalesce((v_recount_result ->> 'variance_count')::integer, 0),
    'verification_status', v_recount_result ->> 'status'
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_prepare_automatic_recount_v1(p_inventory_count_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_count record;
  v_existing_recount_id bigint;
  v_recount_id bigint;
  v_variance_count integer;
begin
  if v_actor is null then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin', 'kitchen')
  ) then
    raise exception 'Solo Cocina o Administración pueden preparar la verificación ciega.'
      using errcode = '42501';
  end if;

  select count_header.*
  into v_count
  from public.inventory_counts count_header
  where count_header.id = p_inventory_count_id
  for update;

  if not found then
    raise exception 'Conteo no encontrado.' using errcode = 'P0002';
  end if;

  if v_count.count_kind <> 'shift_change'
    or v_count.responsible_role <> 'kitchen'::public.user_role
  then
    raise exception 'La verificación automática solo aplica al conteo por turno de Cocina.'
      using errcode = '22023';
  end if;

  select child.id
  into v_existing_recount_id
  from public.inventory_counts child
  where child.parent_count_id = v_count.id
    and child.count_kind = 'recount'
    and child.notes like 'Segunda verificación ciega automática de bebidas%'
  order by child.id desc
  limit 1;

  if found then
    return jsonb_build_object(
      'status', 'replayed',
      'inventory_count_id', v_count.id,
      'recount_inventory_count_id', v_existing_recount_id,
      'variance_count', (
        select count(*)
        from public.inventory_count_lines child_line
        where child_line.inventory_count_id = v_existing_recount_id
      )
    );
  end if;

  if v_count.status <> 'submitted' then
    raise exception 'El conteo debe estar presentado antes de verificar diferencias.';
  end if;

  if v_count.submitted_by_user_id is distinct from v_actor
    and not exists (
      select 1
      from public.user_roles role_row
      where role_row.user_id = v_actor and role_row.role = 'admin'
    )
  then
    raise exception 'Solo quien presentó el conteo puede iniciar su verificación automática.'
      using errcode = '42501';
  end if;

  select count(*)
  into v_variance_count
  from public.inventory_count_lines count_line
  join public.inventory_items item on item.id = count_line.inventory_item_id
  where count_line.inventory_count_id = v_count.id
    and count_line.line_status = 'submitted'
    and item.inventory_group = 'beverages'
    and coalesce(count_line.difference_quantity_units, 0) <> 0;

  if v_variance_count = 0 then
    return jsonb_build_object(
      'status', 'no_beverage_variance',
      'inventory_count_id', v_count.id,
      'recount_inventory_count_id', null,
      'variance_count', 0
    );
  end if;

  insert into public.inventory_counts (
    count_kind,
    status,
    responsible_role,
    parent_count_id,
    requested_by_user_id,
    created_by_user_id,
    due_at,
    notes
  )
  values (
    'recount',
    'open',
    'kitchen',
    v_count.id,
    v_actor,
    v_actor,
    now() + interval '2 hours',
    'Segunda verificación ciega automática de bebidas con diferencias. Los demás grupos permanecen en revisión normal del Máster.'
  )
  returning id into v_recount_id;

  insert into public.inventory_count_lines (
    inventory_count_id,
    inventory_item_id,
    expected_quantity_units,
    line_status,
    recounted_from_line_id
  )
  select
    v_recount_id,
    parent_line.inventory_item_id,
    item.current_stock_units,
    'pending',
    parent_line.id
  from public.inventory_count_lines parent_line
  join public.inventory_items item on item.id = parent_line.inventory_item_id
  where parent_line.inventory_count_id = v_count.id
    and parent_line.line_status = 'submitted'
    and item.inventory_group = 'beverages'
    and coalesce(parent_line.difference_quantity_units, 0) <> 0
  order by parent_line.id;

  return jsonb_build_object(
    'status', 'applied',
    'inventory_count_id', v_count.id,
    'recount_inventory_count_id', v_recount_id,
    'variance_count', v_variance_count
  );
end;
$function$;
