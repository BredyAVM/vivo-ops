-- B6 development only. No public endpoint. Called by the future native publisher
-- in the SAME transaction, before inserting members, then once after creating them.
begin;
set local lock_timeout='2s';
create table app_private.crm_b6_batch_v1(
 draft uuid primary key, revision integer not null, actor uuid not null references public.profiles(id),
 first_day date not null, per_day integer not null check(per_day between 1 and 500),
 locked_at timestamptz not null default clock_timestamp(),
 foreign key(draft,revision) references app_private.crm_group_history_v1(id,version)
);
alter table app_private.crm_b6_batch_v1 enable row level security;
revoke all on app_private.crm_b6_batch_v1 from public,anon,authenticated,service_role;

-- Only one reference to the existing immutable draw. Never copy the control into CRM.
create function app_private.crm_b6_hold_v1() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if exists(select from app_private.crm_b6_batch_v1 where draft=new.id)
 then raise exception 'Distribución ya cerrada' using errcode='P6004'; end if;
 return new;
end$$;
revoke all on function app_private.crm_b6_hold_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_hold before insert on app_private.crm_group_history_v1
 for each row execute function app_private.crm_b6_hold_v1();

create function app_private.crm_b6_pin_v1(p_id uuid,p_version integer,p_day date,p_max integer)
returns boolean language plpgsql security invoker set search_path='' set timezone='America/Caracas' as $$
declare prev app_private.crm_b6_batch_v1%rowtype; cut app_private.crm_group_cuts_v1%rowtype;
begin
 perform from public.profiles p join public.user_roles r on p.id=r.user_id
   where p.id=auth.uid() and p.is_active and r.role='admin' for share of p,r;
 if not found then raise exception 'Se requiere Administración' using errcode='42501'; end if;
 perform from app_private.crm_group_history_v1 where id=p_id and version=1 for update;
 select * into prev from app_private.crm_b6_batch_v1 where draft=p_id;
 if found then
   if (prev.revision,prev.first_day,prev.per_day) is distinct from (p_version,p_day,p_max)
     then raise exception 'Ya existe otro cierre' using errcode='P6004'; end if;
   return false;
 end if;
 select c.* into strict cut from app_private.crm_group_cuts_v1 c join app_private.crm_group_history_v1 h using(cut_id)
 where h.id=p_id and h.version=p_version;
 if p_day is null or p_day<current_date or p_day<(cut.source->>'starts_at')::timestamptz::date
   or p_day::timestamptz>=(cut.source->>'ends_at')::timestamptz
   or p_max is null or p_max not between 1 and 500 then
   raise exception 'Revisa las fechas y el máximo diario' using errcode='P6005'; end if;
 -- Match B3 preference writers. Read again AFTER obtaining all locks.
 perform from public.clients f join app_private.crm_group_history_v1 h on h.id=p_id and h.version=p_version
   join lateral jsonb_array_elements(h.assignments) a on f.id=(a->>'clientId')::bigint
   join public.profiles p on p.id=f.primary_advisor_id join public.user_roles r on r.user_id=p.id and r.role='advisor'
   order by f.id for share of f,p,r;
 perform app_private.crm_b6_review_v1(p_id,p_version);
 insert into app_private.crm_b6_batch_v1(draft,revision,actor,first_day,per_day)
 values(p_id,p_version,auth.uid(),p_day,p_max);
 if exists(select from app_private.crm_b6_queue_v1(p_id) q
           where q.work_day::timestamptz>=(cut.source->>'ends_at')::timestamptz)
 then raise exception 'Las tareas exceden la vigencia' using errcode='P6005'; end if;
 return true;
end$$;
revoke all on function app_private.crm_b6_pin_v1(uuid,integer,date,integer) from public,anon,authenticated,service_role;

-- Private input to the native CRM writer. No end-user access. No control or seed
-- in the work stream, and one per-advisor daily limit across all actionable arms.
create function app_private.crm_b6_queue_v1(p_id uuid)
returns table(client bigint,advisor uuid,brand text,step text,work_day date,group_key text)
language sql stable security invoker set search_path='' as $$
 with details as (
  select (a->>'clientId')::bigint cid,(m->>'advisorId')::uuid owner_id,
    c.source#>>'{definition,brand}' source_brand,g->>'kind' treatment,g->>'id' gid,b.first_day,b.per_day
  from app_private.crm_b6_batch_v1 b
  join app_private.crm_group_history_v1 h on h.id=b.draft and h.version=b.revision
  join app_private.crm_group_cuts_v1 c using(cut_id)
  cross join lateral jsonb_array_elements(h.assignments) a
  join lateral jsonb_array_elements(c.audience) m on m->>'clientId'=a->>'clientId'
  join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=a->>'groupId'
  where b.draft=p_id and g->>'kind' in ('contact','benefit')
 )
 select cid,owner_id,source_brand,case treatment when 'contact' then 'contact' else 'launched' end,
   first_day+((row_number() over(partition by owner_id order by cid)-1)/per_day)::integer,gid
 from details
$$;
revoke all on function app_private.crm_b6_queue_v1(uuid) from public,anon,authenticated,service_role;
commit;
