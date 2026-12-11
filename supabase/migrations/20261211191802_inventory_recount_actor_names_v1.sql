-- Kitchen cannot read other profiles. Expose only names attached to visible
-- kitchen recounts, never a profile directory, stock quantities or write access.
set lock_timeout = '5s';
set statement_timeout = '30s';

create or replace function public.inventory_recount_actor_names_v1(p_count_ids bigint[])
returns table(inventory_count_id bigint, requested_by_name text, submitted_by_name text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_manager boolean;
  v_kitchen boolean;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles p where p.id = v_actor and p.is_active
  ) then
    raise exception 'Autenticación requerida.' using errcode = '42501';
  end if;
  select coalesce(bool_or(r.role in ('admin','master')), false),
         coalesce(bool_or(r.role = 'kitchen'), false)
    into v_manager, v_kitchen
    from public.user_roles r where r.user_id = v_actor;
  if not (v_manager or v_kitchen) then
    raise exception 'Sin permiso para consultar responsables de reconteos.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_count_ids), 0) > 2000 then
    raise exception 'Demasiados reconteos solicitados.' using errcode = '22023';
  end if;
  return query
    select c.id, requester.full_name::text,
           case when c.submitted_at is not null then submitter.full_name::text end
    from public.inventory_counts c
    left join public.profiles requester on requester.id = c.requested_by_user_id
    left join public.profiles submitter on submitter.id = c.submitted_by_user_id
    where c.id = any(p_count_ids) and c.count_kind = 'recount'
      and (v_manager or (v_kitchen and c.responsible_role = 'kitchen'))
    order by c.id;
end;
$$;

revoke all on function public.inventory_recount_actor_names_v1(bigint[]) from public, anon, service_role;
grant execute on function public.inventory_recount_actor_names_v1(bigint[]) to authenticated;
comment on function public.inventory_recount_actor_names_v1(bigint[]) is
  'Read-only recount attribution names. Kitchen is restricted to kitchen recounts; admin/master may read other recounts. No profile directory or stock data.';

-- Submission RPCs may replace notes. Preserve the existing generated origin
-- marker without rewriting those engines or adding redundant columns/tables.
create or replace function app_private.inventory_preserve_automatic_recount_note_v1()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare v_marker text := split_part(btrim(coalesce(old.notes, '')), E'\n', 1);
begin
  if old.count_kind = 'recount'
    and (v_marker like 'Segunda verificación ciega automática de bebidas%'
      or v_marker = 'Segunda verificación ciega automática de las diferencias del conteo padre.')
    and split_part(btrim(coalesce(new.notes, '')), E'\n', 1) is distinct from v_marker
  then
    new.notes := v_marker || case when nullif(btrim(new.notes), '') is null
      then '' else E'\n' || btrim(new.notes) end;
  end if;
  return new;
end;
$$;
revoke all on function app_private.inventory_preserve_automatic_recount_note_v1() from public, anon, authenticated, service_role;
create trigger inventory_preserve_automatic_recount_note_v1
before update of notes on public.inventory_counts
for each row execute function app_private.inventory_preserve_automatic_recount_note_v1();
