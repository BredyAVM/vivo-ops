begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Audited existing fields: request_operation_id belongs to the request, not its
-- submission. movement_id belongs to an approved adjustment, not a draft.
alter table public.inventory_counts add column submission_operation_id uuid;
create unique index inventory_counts_submission_operation_uidx
  on public.inventory_counts(submission_operation_id) where submission_operation_id is not null;
alter table public.inventory_count_lines add column stock_movement_anchor_id bigint
  check(stock_movement_anchor_id is null or stock_movement_anchor_id>=0);
comment on column public.inventory_count_lines.stock_movement_anchor_id is
'Last item movement visible under its lock at physical count submission. Approval preserves later physical movements; zero means no prior movement. Not a movement FK.';

create function app_private.inventory_count_submission_replay_v1(
  p_operation_id uuid,p_kind text,p_existing_id bigint,p_lines jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare v_count public.inventory_counts%rowtype; v_saved jsonb; v_input jsonb;
begin
  select * into v_count from public.inventory_counts where submission_operation_id=p_operation_id;
  if not found then return null; end if;
  if v_count.count_kind<>p_kind or (p_existing_id is not null and p_existing_id<>v_count.id)
    or (coalesce(v_count.submitted_by_user_id,v_count.created_by_user_id) is distinct from auth.uid()
      and not exists(select 1 from public.user_roles where user_id=auth.uid() and role='admin')) then
    raise exception 'La clave de envío pertenece a otro conteo o usuario.' using errcode='23505';
  end if;
  select jsonb_agg(jsonb_build_array(inventory_item_id,counted_quantity_units) order by inventory_item_id)
    into v_saved from public.inventory_count_lines where inventory_count_id=v_count.id;
  select jsonb_agg(jsonb_build_array((value->>'inventory_item_id')::bigint,
    (value->>'counted_quantity_units')::numeric) order by (value->>'inventory_item_id')::bigint)
    into v_input from jsonb_array_elements(p_lines);
  if v_saved is distinct from v_input then
    raise exception 'Este envío ya fue registrado con otras cantidades. Actualiza el conteo.' using errcode='23505';
  end if;
  return jsonb_build_object('status','replayed','inventory_count_id',v_count.id,'count_kind',p_kind);
end;
$fn$;
revoke all on function app_private.inventory_count_submission_replay_v1(uuid,text,bigint,jsonb) from public,anon,authenticated,service_role;

create function app_private.inventory_count_is_opening_chain_v1(p_count_id bigint)
returns boolean language sql stable security invoker set search_path='' as $fn$
  with recursive chain as (
    select id,parent_count_id,count_kind,array[id] path from public.inventory_counts where id=p_count_id
    union all
    select c.id,c.parent_count_id,c.count_kind,chain.path||c.id
    from public.inventory_counts c join chain on c.id=chain.parent_count_id where not c.id=any(chain.path)
  ) select coalesce(bool_or(count_kind='opening'),false) from chain;
$fn$;
revoke all on function app_private.inventory_count_is_opening_chain_v1(bigint) from public,anon,authenticated,service_role;

create function app_private.inventory_capture_physical_count_v1()
returns trigger language plpgsql security invoker set search_path='' as $fn$
begin
  if new.counted_quantity_units is not null and
    (tg_op='INSERT' or old.counted_quantity_units is null) then
    -- Capture under the same item lock as every canonical inventory movement.
    select current_stock_units into new.expected_quantity_units
      from public.inventory_items where id=new.inventory_item_id for update;
    select coalesce(max(id),0) into new.stock_movement_anchor_id
      from public.inventory_movements where inventory_item_id=new.inventory_item_id;
    new.counted_at:=clock_timestamp();
    new.movement_id:=null;
  end if;
  return new;
end;
$fn$;
revoke all on function app_private.inventory_capture_physical_count_v1() from public,anon,authenticated,service_role;
create trigger inventory_count_capture_physical_v1 before insert or update of counted_quantity_units
  on public.inventory_count_lines for each row execute function app_private.inventory_capture_physical_count_v1();

create function app_private.inventory_apply_accepted_count_v1()
returns trigger language plpgsql security invoker set search_path='' as $fn$
declare v_stock numeric; v_later numeric; v_movement jsonb; v_is_opening boolean;
begin
  if new.line_status<>'accepted' or old.line_status='accepted' then return new; end if;
  if auth.uid() is null or not exists(select 1 from public.user_roles
      where user_id=auth.uid() and role in('admin','master')) then
    raise exception 'Solo Máster o Administración pueden aprobar el saldo contado.' using errcode='42501';
  end if;
  -- Already-applied historical / previously accepted supplemental lines must
  -- not be applied again. Parent acceptance only validates its accepted child.
  if new.movement_id is not null or exists(select 1 from public.inventory_count_lines child
      where child.recounted_from_line_id=new.id and child.line_status in('accepted','superseded')) then
    return new;
  end if;
  if new.counted_quantity_units is null or new.stock_movement_anchor_id is null then
    raise exception 'Este ítem no tiene un corte físico verificable. Solicita un reconteo antes de aprobar.';
  end if;
  select current_stock_units into v_stock from public.inventory_items where id=new.inventory_item_id for update;
  if exists(select 1 from public.inventory_count_lines later
      join public.inventory_movements m on m.id=later.movement_id
      where later.inventory_item_id=new.inventory_item_id and later.id<>new.id
        and (later.counted_at,later.id)>(new.counted_at,new.id)
        and not exists(select 1 from public.inventory_movements r where r.reversal_of_movement_id=m.id)) then
    new.line_status:='superseded';
    new.note:=concat_ws(E'\n',nullif(new.note,''),'Sin ajuste: existe un conteo físico más reciente aprobado.');
    return new;
  end if;
  -- Later count corrections are not physical receipts/consumption. The newer
  -- physical count replaces them; ordinary stock movements remain effective.
  select coalesce(sum(m.quantity_units),0) into v_later from public.inventory_movements m
    left join public.inventory_movements original on original.id=m.reversal_of_movement_id
    where m.inventory_item_id=new.inventory_item_id and m.id>new.stock_movement_anchor_id
      and m.movement_type<>'stock_count' and coalesce(original.movement_type,'')<>'stock_count';
  v_is_opening:=app_private.inventory_count_is_opening_chain_v1(new.inventory_count_id)
    and not app_private.inventory_item_is_initialized_v1(new.inventory_item_id);
  v_movement:=app_private.inventory_apply_delta_v1(
    md5('vivo.inventory.count.accept.v1:'||new.id::text)::uuid,new.inventory_item_id,'stock_count',
    new.counted_quantity_units+v_later-v_stock,
    case when v_is_opening then 'opening_balance' else 'approved_physical_count' end,
    format('Conteo %s, línea %s aprobado. Físico: %s; movimientos posteriores: %s.',
      new.inventory_count_id,new.id,new.counted_quantity_units,v_later),null,null,auth.uid(),null);
  new.movement_id:=(v_movement->>'movement_id')::bigint;
  return new;
end;
$fn$;
revoke all on function app_private.inventory_apply_accepted_count_v1() from public,anon,authenticated,service_role;
create trigger inventory_count_apply_acceptance_v1 before update of line_status
  on public.inventory_count_lines for each row execute function app_private.inventory_apply_accepted_count_v1();

-- RPC replacements follow. Permissions are preserved by CREATE OR REPLACE.
create function public.inventory_count_reference_context_v1(p_count_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $fn$
  with recursive ancestry as (
    select l.id start_id,l.id,l.inventory_count_id,l.recounted_from_line_id,
      l.expected_quantity_units,l.counted_quantity_units,l.counted_at,l.movement_id,
      0 depth,array[l.id] path
    from public.inventory_count_lines l where l.inventory_count_id=p_count_id
    union all
    select a.start_id,p.id,p.inventory_count_id,p.recounted_from_line_id,
      p.expected_quantity_units,p.counted_quantity_units,p.counted_at,p.movement_id,
      a.depth+1,a.path||p.id
    from ancestry a join public.inventory_count_lines p on p.id=a.recounted_from_line_id
    where not p.id=any(a.path) and (a.depth=0 or a.movement_id is null)
  ), roots as (
    select distinct on(start_id) * from ancestry order by start_id,depth desc
  ) select coalesce(jsonb_agg(jsonb_build_object(
    'line_id',start_id,'reference_count_id',inventory_count_id,
    'original_expected_units',case when depth>0 and movement_id is not null
      then counted_quantity_units else expected_quantity_units end,
    'first_counted_units',case when depth>0 then counted_quantity_units end,
    'first_counted_at',case when depth>0 then counted_at end
  ) order by start_id),'[]'::jsonb) from roots;
$fn$;
revoke all on function public.inventory_count_reference_context_v1(bigint) from public,anon,authenticated,service_role;
grant execute on function public.inventory_count_reference_context_v1(bigint) to authenticated;
CREATE OR REPLACE FUNCTION public.inventory_submit_count_v1(p_operation_id uuid, p_count_kind text, p_lines jsonb, p_notes text DEFAULT NULL::text, p_parent_count_id bigint DEFAULT NULL::bigint, p_existing_count_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_replay jsonb;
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

  if p_count_kind='recount' and p_existing_count_id is null then
    raise exception 'El reconteo debe responder a una solicitud abierta del Máster.' using errcode='22023';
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

  v_replay:=app_private.inventory_count_submission_replay_v1(p_operation_id,p_count_kind,p_existing_count_id,p_lines);
  if v_replay is not null then return v_replay; end if;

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

  if p_count_kind='opening' and exists(
    select 1 from public.inventory_count_lines l join public.inventory_counts c on c.id=l.inventory_count_id
    where l.inventory_item_id=any(v_item_ids) and c.count_kind='opening'
      and c.status in('submitted','recount_requested') and l.line_status in('submitted','recount_requested')) then
    raise exception 'Ya existe una apertura pendiente de aprobación para estos ítems.';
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
      and not (p_count_kind='recount' and app_private.inventory_count_is_opening_chain_v1(p_existing_count_id))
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

    -- Submission is evidence only; approval applies the stock adjustment.
    v_movement_id := null;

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

  update public.inventory_counts set submission_operation_id=p_operation_id,
    submitted_by_user_id=v_actor where id=v_count_id;

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count_id,
      'count_kind', p_count_kind
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_submit_staged_recount_v1(p_operation_id uuid, p_existing_count_id bigint, p_lines jsonb, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_replay jsonb;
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

  v_replay:=app_private.inventory_count_submission_replay_v1(p_operation_id,'recount',p_existing_count_id,p_lines);
  if v_replay is not null then return v_replay; end if;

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
        or (not app_private.inventory_item_is_initialized_v1(item.id)
          and not app_private.inventory_count_is_opening_chain_v1(p_existing_count_id))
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
    -- Submission is evidence only; approval applies the stock adjustment.
    v_movement_id := null;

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

  update public.inventory_counts set submission_operation_id=p_operation_id,
    submitted_by_user_id=v_actor where id=v_count.id;

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count.id,
      'count_kind', 'recount'
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_submit_draft_opening_v1(p_operation_id uuid, p_inventory_item_id bigint, p_counted_quantity_units numeric, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_replay jsonb;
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

  v_replay:=app_private.inventory_count_submission_replay_v1(p_operation_id,'opening',null,jsonb_build_array(jsonb_build_object('inventory_item_id',p_inventory_item_id,'counted_quantity_units',p_counted_quantity_units)));
  if v_replay is not null then return v_replay; end if;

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
  if exists(select 1 from public.inventory_count_lines l join public.inventory_counts c on c.id=l.inventory_count_id
    where l.inventory_item_id=v_item.id and c.count_kind='opening'
      and c.status in('submitted','recount_requested') and l.line_status in('submitted','recount_requested')) then
    raise exception 'Ya existe una apertura pendiente de aprobación para este ítem.';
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

    -- Submission is evidence only; approval applies the stock adjustment.
    v_movement_id := null;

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

  update public.inventory_counts set submission_operation_id=p_operation_id,
    submitted_by_user_id=v_actor where id=v_count_id;

  return app_private.inventory_operation_result_v1(p_operation_id)
    || jsonb_build_object(
      'status', 'applied',
      'inventory_count_id', v_count_id,
      'inventory_item_id', v_item.id,
      'count_kind', 'opening'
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
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.user_roles role_row
    where role_row.user_id = v_actor
      and role_row.role in ('admin'::public.user_role, 'master'::public.user_role)
  ) then
    raise exception 'Solo Master o administración pueden revisar conteos.' using errcode = '42501';
  end if;

  if p_action not in ('accept', 'request_recount') then
    raise exception 'Acción de revisión inválida.' using errcode = '22023';
  end if;

  -- Match submission/ledger lock order: items first, then count and lines.
  perform item.id from public.inventory_items item where exists(
    select 1 from public.inventory_count_lines l where l.inventory_count_id=p_inventory_count_id
      and l.inventory_item_id=item.id) order by item.id for update;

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
            and child_line.line_status in ('accepted','superseded')
        );

      if exists (
        select 1
        from public.inventory_count_lines unresolved_line
        where unresolved_line.inventory_count_id = v_parent_count.id
          and unresolved_line.line_status not in ('accepted','superseded')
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
    raise exception 'Debes seleccionar al menos una línea para reconteo.' using errcode = '22023';
  end if;

  if cardinality(p_line_ids) <> (
    select count(distinct line_id) from unnest(p_line_ids) line_id
  ) then
    raise exception 'Las líneas de reconteo no pueden repetirse.' using errcode = '22023';
  end if;

  if (
    select count(*)
    from public.inventory_count_lines count_line
    where count_line.inventory_count_id = v_count.id
      and count_line.id = any(p_line_ids)
      and count_line.line_status = 'submitted'
  ) <> cardinality(p_line_ids) then
    raise exception 'Una o más líneas no pertenecen al conteo presentado.';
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

commit;
