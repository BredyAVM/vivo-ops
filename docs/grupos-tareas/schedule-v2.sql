-- JUG-01 · incremental on 67cd864 only. Never replay activate.sql.
-- Install with the existing launch switches OFF. No flags, campaigns or tasks changed here.
begin;
set local lock_timeout='2s';

-- One immutable calendar per committed v2 batch. No member identifiers.
create table app_private.crm_b6_calendar_v2(
 draft uuid primary key references app_private.crm_b6_batch_v1(draft),
 requested jsonb not null check(jsonb_typeof(requested)='array'),
 capacity jsonb not null check(jsonb_typeof(capacity)='object'),
 reviewed jsonb not null check(jsonb_typeof(reviewed)='array')
);
alter table app_private.crm_b6_calendar_v2 enable row level security;
revoke all on app_private.crm_b6_calendar_v2 from public,anon,authenticated,service_role;

-- Internal scheduling only. The caller holds the original B6 publication and revision locks.
create function app_private.crm_b6_allocate_v2(
 h app_private.crm_group_history_v1, p_day date, p_max int, until_at timestamptz, p_days jsonb
) returns table(total int, scheduled jsonb, summary jsonb)
language plpgsql security invoker set search_path='' set timezone='America/Caracas' as $allocation$
declare
 dates jsonb; entry jsonb; day_key date; last_day date; high int:=0; menu_day date;
begin
 if p_days is null then
   -- Legacy UI keeps its consecutive-day rule and response.
   select jsonb_agg(jsonb_build_object('day',p_day+i,'max',p_max) order by i) into dates
   from generate_series(0,least(365,until_at::date-p_day,current_date+365-p_day)) i
   where (p_day+i)::timestamptz<until_at;
 else
   dates:=p_days;
   if jsonb_typeof(dates)<>'array' or jsonb_array_length(dates) not between 1 and 366
     then raise exception 'Revisa los días seleccionados' using errcode='P6005';end if;
   select (g#>>'{menuOffer,weekStartsOn}')::date into menu_day
     from jsonb_array_elements(h.plan->'groups') g where g ? 'menuOffer' limit 1;
   for entry in select value from jsonb_array_elements(dates) loop
     if jsonb_typeof(entry->'day') is distinct from 'string'
       or entry->>'day' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or jsonb_typeof(entry->'max') is distinct from 'number'
       or entry->>'max' !~ '^[1-9][0-9]{0,2}$' or (entry->>'max')::int>500
       or entry-'day'-'max'<>'{}'::jsonb
     then raise exception 'Revisa los cupos diarios' using errcode='P6005';end if;
     day_key:=(entry->>'day')::date;
     if (last_day is null and day_key<>p_day) or day_key<=last_day
       or day_key>current_date+365 or day_key::timestamptz>=until_at
       or (menu_day is not null and day_key not between menu_day-1 and menu_day+3)
     then raise exception 'Revisa la vigencia y el orden de los días' using errcode='P6005';end if;
     high:=greatest(high,(entry->>'max')::int);
     last_day:=day_key;
   end loop;
   if high<>p_max then raise exception 'Revisa el máximo diario' using errcode='P6005';end if;
 end if;

 -- Each advisor fills the chosen dates in order. Include pending and completed
 -- tasks across both brands. Never count a withdrawn task, an early completion
 -- twice, or controls. A previous lower cap remains binding for both APIs.
 return query
 with people as materialized (
   select (x->>'advisorId')::uuid owner_id,(a->>'clientId')::bigint cid,
      row_number() over(partition by x->>'advisorId' order by (a->>'clientId')::bigint) pos
   from app_private.crm_group_cuts_v1 c cross join lateral jsonb_array_elements(c.audience) x
   join jsonb_array_elements(h.assignments) a on a->>'clientId'=x->>'clientId'
   join jsonb_array_elements(h.plan->'groups') g on g->>'id'=a->>'groupId'
   where c.cut_id=h.cut_id and g->>'kind' in ('benefit','contact')
 ), owners as (select distinct owner_id from people),
 days as materialized (
   select (v->>'day')::date d,(v->>'max')::int cap from jsonb_array_elements(dates) v
 ), load as (
   select t.advisor,dd.d,count(*) used,min(coalesce((cal.capacity->>dd.d::text)::int,prev.per_day)) ceiling
   from app_private.daily_tasks_v1 t join owners o on o.owner_id=t.advisor
   join days dd on dd.d=coalesce(t.completed_day,t.planned)
   left join app_private.crm_b4_link_v1 l on l.task=t.id
   left join public.crm_play_members m on m.id=l.member
   left join app_private.crm_b6_play_v1 gp on gp.play_id=m.play_id
   left join app_private.crm_b6_batch_v1 prev on prev.draft=gp.draft
   left join app_private.crm_b6_calendar_v2 cal on cal.draft=prev.draft
   where t.status in ('open','done') and (t.planned>=p_day or t.completed_day>=p_day)
   group by 1,2
 ), free as (
   select o.owner_id,dd.d,coalesce(l.used,0) used,least(dd.cap,l.ceiling) cap,
          greatest(0,least(dd.cap,l.ceiling)-coalesce(l.used,0)) available
   from owners o cross join days dd
   left join load l on l.advisor=o.owner_id and l.d=dd.d
 ), slots as materialized (
   select *,sum(available) over(partition by owner_id order by d) through_day from free
 ), assigned as materialized (
   select p.owner_id,p.cid,s.d from people p left join slots s on s.owner_id=p.owner_id
     and p.pos>s.through_day-s.available and p.pos<=s.through_day
 ), totals as (
   select s.owner_id,s.d,s.used,s.cap,count(a.cid) quantity from slots s
   left join assigned a on a.owner_id=s.owner_id and a.d=s.d
   group by s.owner_id,s.d,s.used,s.cap
 )
 select count(*)::int,coalesce(jsonb_object_agg(a.cid,a.d) filter(where a.d is not null),'{}'::jsonb),
   case when p_days is not null then coalesce((select jsonb_agg(jsonb_build_object(
     'day',t.d,'advisor',t.owner_id,'used',t.used,'max',t.cap,'assigned',t.quantity)
     order by t.d,t.owner_id) from totals t),'[]'::jsonb) end
 from assigned a;
exception when data_exception then
 raise exception 'Revisa las fechas y los cupos de la agenda' using errcode='P6005';
end $allocation$;
revoke all on function app_private.crm_b6_allocate_v2(app_private.crm_group_history_v1,date,int,timestamptz,jsonb)
 from public,anon,authenticated,service_role;

-- Preserve a single writer for both RPCs. The installed function's body must
-- match the tested 67cd864 source byte-for-byte (ignoring CRLF). Do not compile
-- a different release or run schema history. Only replace the scheduling CTE,
-- insert the frozen calendar and add its retry check. All existing permissions,
-- switch checks, eligibility, budget and B4 task writes stay in the same body.
do $patch$
declare
 src text; start_at int; stop_at int;
begin
 select replace(p.prosrc,chr(13),'') into strict src from pg_proc p
 where p.oid='app_private.crm_b6_activate_v1(uuid,int,date,int,boolean,boolean)'::regprocedure
 and p.proowner=current_user::regrole and p.prosecdef;
 if md5(src)<>'fcdbcc82da98778b05fe65ce2a07a62d' then
   raise exception 'Revisar versión de activación B6' using errcode='P6011';
 end if;
 start_at:=strpos(src,' -- A daily limit applies');
 stop_at:=strpos(src,' if (select count(*) from jsonb_object_keys(schedule))');
 if start_at=0 or stop_at<=start_at then raise exception 'No se verificó el reparto B6' using errcode='P6011';end if;
 src:=left(src,start_at-1)||$slots$
 select a.total,a.scheduled,a.summary into strict n,schedule,calendar
 from app_private.crm_b6_allocate_v2(h,p_day,p_max,until_at,p_days) a;
$slots$||substr(src,stop_at);
 src:=replace(src,'schedule jsonb; target int;', 'schedule jsonb; calendar jsonb; target int;');
 src:=replace(src,'     return jsonb_build_object(''ok'',true,''count'',n)||report;', $retry$
     select c.reviewed into calendar from app_private.crm_b6_calendar_v2 c
       where c.draft=p_id and c.requested=p_days and c.reviewed=p_expected;
     if (p_days is not null and calendar is null) or
       (p_days is null and exists(select from app_private.crm_b6_calendar_v2 c where c.draft=p_id))
     then raise exception 'Ya existe otro cierre de agenda' using errcode='P6004';end if;
     if calendar is not null then report:=report||jsonb_build_object('days',calendar);end if;
     return jsonb_build_object('ok',true,'count',n)||report;
$retry$);
 src:=replace(src,' -- A nonempty all-control assignment', $snapshot$
 if p_days is not null then
   report:=report||jsonb_build_object('days',calendar);
   if not p_preview then
     if calendar is distinct from p_expected then
       raise exception 'La carga cambió. Revisa el reparto antes de confirmar.' using errcode='P6010';
     end if;
     insert into app_private.crm_b6_calendar_v2(draft,requested,capacity,reviewed)
       select p_id,p_days,jsonb_object_agg(e->>'day',e->'max'),calendar from jsonb_array_elements(p_days) e;
   end if;
 end if;
 -- A nonempty all-control assignment$snapshot$);
 if strpos(src,'calendar jsonb;')=0 or strpos(src,'c.reviewed=p_expected')=0 or strpos(src,'calendar is distinct from p_expected')=0 then
   raise exception 'No se verificó la protección de agenda' using errcode='P6011';
 end if;
 execute format('create function app_private.crm_b6_publish_v2(
   p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean,p_days jsonb,p_expected jsonb)
   returns jsonb language plpgsql security invoker set search_path='''' set timezone=''America/Caracas'' as %L',src);
end $patch$;
revoke all on function app_private.crm_b6_publish_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb)
 from public,anon,authenticated,service_role;

-- Keep the original signature and grants. Old clients must also respect a
-- lower cap on a particular day already committed through the new interface.
create or replace function app_private.crm_b6_activate_v1(
 p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean default false)
returns jsonb language sql security definer set search_path='' set timezone='America/Caracas'
as 'select app_private.crm_b6_publish_v2(p_id,p_version,p_day,p_max,p_follow,p_preview,null,null)';

create function app_private.crm_b6_schedule_v2(
 p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean,p_days jsonb,p_expected jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='America/Caracas'
as $v2$
begin
 if jsonb_typeof(p_days) is distinct from 'array' or p_preview is null
   or (p_preview and p_expected is not null)
   or (not p_preview and jsonb_typeof(p_expected) is distinct from 'array')
 then raise exception 'Revisa primero la distribución por día' using errcode='P6005';end if;
 return app_private.crm_b6_publish_v2(p_id,p_version,p_day,p_max,p_follow,p_preview,p_days,p_expected);
end $v2$;
create function public.crm_b6_schedule_v2(
 p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean,p_days jsonb,p_expected jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_b6_schedule_v2(p_id,p_version,p_day,p_max,p_follow,p_preview,p_days,p_expected)';
revoke all on function public.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb),
 app_private.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb),
 app_private.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb) to authenticated;
commit;
