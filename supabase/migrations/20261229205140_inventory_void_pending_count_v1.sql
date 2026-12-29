-- Archive the submitted leaf, never a stock movement. The owner-only core
-- also permits an explicitly attributed, supervised repair without forging a JWT.
create function app_private.inventory_void_pending_core_v1(
  p_count_id bigint, p_reason text, p_actor uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  h public.inventory_counts%rowtype;
  parent public.inventory_counts%rowtype;
  closed_ids bigint[] := array[]::bigint[];
  touched bigint[] := array[]::bigint[];
  affected integer;
  reason text := nullif(btrim(p_reason),'');
  stamp timestamptz := now();
  audit text;
  final_status text;
begin
  if p_actor is null or not exists (
    select 1 from public.user_roles r join public.profiles p on p.id=r.user_id
    where p.id=p_actor and p.is_active and r.role in ('admin','master')
  ) then
    raise exception 'Solo Máster o Administración pueden anular conteos.' using errcode='42501';
  end if;
  if reason is null or reason !~ '[^[:space:]]' or length(reason)>1000 then
    raise exception 'Indica un motivo de hasta 1.000 caracteres.' using errcode='22023';
  end if;
  -- Review locks items first and then headers from the child upwards.
  perform i.id from public.inventory_items i where exists(
    select 1 from public.inventory_count_lines l
    where l.inventory_count_id=p_count_id and l.inventory_item_id=i.id
  ) order by i.id for update;
  select * into h from public.inventory_counts where id=p_count_id for update;
  if not found then raise exception 'Conteo no encontrado.' using errcode='P4100'; end if;
  if h.status='cancelled' and strpos(h.notes,'[void_pending_v1:'||h.id||']')>0 then
    return jsonb_build_object('status','replayed','count_ids',array[h.id]);
  end if;
  if h.status<>'submitted' or app_private.inventory_count_is_opening_chain_v1(h.id) then
    raise exception 'Solo se anulan conteos presentados fuera de la apertura.' using errcode='P4101';
  end if;
  if exists(select 1 from public.inventory_counts c where c.parent_count_id=h.id
      and c.status in ('open','submitted','recount_requested')) then
    raise exception 'Resuelve primero el reconteo pendiente.' using errcode='P4102';
  end if;
  perform id from public.inventory_count_lines where inventory_count_id=h.id order by id for update;
  if not found or exists(
    select 1 from public.inventory_count_lines l where l.inventory_count_id=h.id
    and (l.line_status<>'submitted' or l.movement_id is not null or exists(
      select 1 from public.inventory_movements m
      where m.operation_id=md5('vivo.inventory.count.accept.v1:'||l.id::text)::uuid
    ))
  ) or exists(select 1 from public.inventory_movements m
    where m.operation_id in (h.submission_operation_id,h.request_operation_id)) then
    raise exception 'El conteo ya tiene movimientos o líneas resueltas.' using errcode='P4103';
  end if;

  audit:=format('[void_pending_v1:%s] Anulación sin aplicar · %s · %s · %s',
    h.id,to_char(stamp at time zone 'America/Caracas','YYYY-MM-DD HH24:MI:SS'),p_actor,reason);
  update public.inventory_count_lines set line_status='superseded',
    reviewed_by_user_id=p_actor,reviewed_at=stamp,
    note=concat_ws(E'\n',nullif(note,''),'Anulado sin aplicar.')
  where inventory_count_id=h.id;
  update public.inventory_counts set status='cancelled',reviewed_by_user_id=p_actor,
    reviewed_at=stamp,notes=concat_ws(E'\n',nullif(notes,''),audit) where id=h.id;
  closed_ids:=array[h.id];
  touched:=closed_ids;

  while h.parent_count_id is not null loop
    select * into parent from public.inventory_counts where id=h.parent_count_id for update;
    if not found or parent.id=any(touched) then
      raise exception 'Cadena de conteos inválida.' using errcode='P4104';
    end if;
    -- An automatic beverage check may have a still-submitted parent.
    -- It remains an independent pending decision; never approve it here.
    exit when parent.status<>'recount_requested';
    touched:=array_append(touched,parent.id);
    update public.inventory_count_lines l set
      line_status=case when l.movement_id is not null then 'accepted' else 'superseded' end,
      note=concat_ws(E'\n',nullif(l.note,''),case when l.movement_id is not null
        then 'Reconteo anulado; se conserva el ajuste anterior.'
        else 'Reconteo anulado sin aplicar.' end)
    where l.inventory_count_id=parent.id and l.line_status='recount_requested'
      and exists(select 1 from public.inventory_count_lines child
        where child.inventory_count_id=h.id and child.recounted_from_line_id=l.id)
      and not exists(select 1 from public.inventory_count_lines sibling
        join public.inventory_counts s on s.id=sibling.inventory_count_id
        where sibling.recounted_from_line_id=l.id and s.id<>h.id
          and s.status in ('open','submitted','recount_requested'));
    get diagnostics affected=row_count;
    if affected=0 then raise exception 'Revisa el vínculo del reconteo.' using errcode='P4104'; end if;
    update public.inventory_counts set notes=concat_ws(E'\n',nullif(notes,''),audit) where id=parent.id;
    exit when exists(select 1 from public.inventory_counts c where c.parent_count_id=parent.id
        and c.status in ('open','submitted','recount_requested'))
      or exists(select 1 from public.inventory_count_lines l where l.inventory_count_id=parent.id
        and l.line_status not in ('accepted','superseded'));
    -- Historical approvals keep their original reviewer and timestamp.
    final_status:=case when exists(select 1 from public.inventory_count_lines
      where inventory_count_id=parent.id and line_status='accepted')
      then 'accepted' else 'cancelled' end;
    update public.inventory_counts set status=final_status where id=parent.id;
    closed_ids:=array_append(closed_ids,parent.id);
    h:=parent;
  end loop;

  update public.inventory_alerts set status='resolved',resolved_at=stamp,
    resolved_by_user_id=p_actor,updated_at=stamp,
    details=coalesce(details,'{}'::jsonb)||jsonb_build_object('resolved_reason','void_pending_count','void_count_id',p_count_id)
  where inventory_count_id=any(closed_ids) and status in ('open','managed')
    and alert_type in ('count_overdue','count_variance','recount_requested');
  get diagnostics affected=row_count;
  return jsonb_build_object('status','applied','count_ids',touched,'closed_ids',closed_ids,'resolved_alerts',affected);
end;
$$;
revoke all on function app_private.inventory_void_pending_core_v1(bigint,text,uuid) from public,anon,authenticated,service_role;

-- Authenticated callers cannot supply the reviewer.
create function app_private.inventory_void_pending_count_v1(p_count_id bigint,p_reason text)
returns jsonb language sql security definer set search_path='' as $$
 select app_private.inventory_void_pending_core_v1(p_count_id,p_reason,auth.uid())
$$;
create function public.inventory_void_pending_count_v1(p_count_id bigint,p_reason text)
returns jsonb language sql security invoker set search_path='' as $$
 select app_private.inventory_void_pending_count_v1(p_count_id,p_reason)
$$;
revoke all on function app_private.inventory_void_pending_count_v1(bigint,text),
 public.inventory_void_pending_count_v1(bigint,text) from public,anon,authenticated,service_role;
grant execute on function app_private.inventory_void_pending_count_v1(bigint,text),
 public.inventory_void_pending_count_v1(bigint,text) to authenticated;

-- A cancelled automatic check must not suppress a later, explicit approval
-- of its original submitted ticket. Historical supersession still applies.
do $guard$
declare
  src text:=pg_get_functiondef('app_private.inventory_apply_accepted_count_v1()'::regprocedure);
  needle text:=$old$child.line_status in('accepted','superseded')$old$;
begin
  if strpos(src,needle)=0 then raise exception 'Unexpected count approval contract'; end if;
  execute replace(src,needle,needle||$new$ and exists (
        select 1 from public.inventory_counts checked
        where checked.id=child.inventory_count_id and checked.status<>'cancelled')$new$);
end;
$guard$;

-- Keep historical lines accessible, but out of the operational last count.
do $reports$
declare
  sig regprocedure;
  src text;
  needle text;
begin
  for sig,needle in select * from (values
    (to_regprocedure('public.inventory_reporting_workspace_v1(integer)'), 'where line.counted_quantity_units is not null'),
    (to_regprocedure('app_private.inventory_shift_count_selection_v1(date)'), 'and count_line.counted_at is not null')
  ) targets(func,fragment) loop
    if sig is null then continue; end if;
    src:=pg_get_functiondef(sig);
    if strpos(src,needle)=0 then raise exception 'Unexpected last count contract: %',sig; end if;
    execute replace(src,needle,needle||case when needle like 'where line.%'
      then $a$ and count_header.status<>'cancelled' and line.line_status<>'superseded'$a$
      else $b$ and count_line.line_status<>'superseded'$b$ end);
  end loop;
end;
$reports$;
