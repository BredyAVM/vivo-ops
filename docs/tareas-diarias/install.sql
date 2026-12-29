-- JUG-01 · Block 1 only. Additive, run once, owner-managed switch OFF.
-- Requires the existing authenticated USAGE on app_private (20261028185749).
-- Do not replay the historical chain. A duplicate install aborts without changes.
begin;
set local lock_timeout = '2s';
do $preflight$
begin
  if not has_schema_privilege('authenticated','app_private','USAGE')
     or to_regprocedure('auth.uid()') is null
     or exists(select from pg_proc where proname='advisor_daily_tasks_v1'
                and pronamespace='public'::regnamespace) then
    raise exception 'Check role prerequisites and existing daily tasks contract';
  end if;
  perform p.id, p.is_active, p.full_name, r.role
    from public.profiles p join public.user_roles r on r.user_id=p.id
    where r.role in ('admin','advisor') limit 0;
end $preflight$;

create table app_private.daily_tasks_enabled_v1 (
  enabled boolean primary key check(enabled)
);
create table app_private.daily_tasks_v1 (
  id uuid primary key default gen_random_uuid(),
  advisor uuid not null,
  brand text not null check (brand in ('vivo','muerdeme')),
  kind text not null check (kind in ('followup','quote','other')),
  title text not null check (length(title) between 1 and 100),
  planned date not null check (isfinite(planned)),
  original_day date not null check (isfinite(original_day)),
  version integer not null default 1 check (version>0),
  status text not null default 'open' check (status in ('open','done','withdrawn')),
  completed_at timestamptz,
  completed_day date generated always as ((completed_at at time zone 'America/Caracas')::date) stored,
  reason text check (length(reason) between 3 and 160),
  check ((status='done')=(completed_at is not null)),
  check (status<>'withdrawn' or reason is not null)
);
create index daily_tasks_by_day_v1 on app_private.daily_tasks_v1(planned,advisor);
create index daily_tasks_by_done_v1 on app_private.daily_tasks_v1(completed_day,advisor)
  where completed_day is not null;
create index daily_tasks_pending_v1 on app_private.daily_tasks_v1(advisor,planned)
  where status='open';

-- One accepted transition per task version. No user-supplied actor or timestamps.
-- Only the private function may append through the API. No UPDATE/DELETE route.
create table app_private.daily_task_events_v1 (
  task_id uuid not null references app_private.daily_tasks_v1(id),
  version integer not null check (version>0),
  actor uuid not null,
  request_id uuid not null,
  op text not null check (op in ('create','move','withdraw','complete')),
  recorded_at timestamptz not null,
  planned date not null,
  payload jsonb not null,
  primary key(task_id,version),
  unique(actor,request_id)
);
create unique index daily_tasks_one_completion_v1 on app_private.daily_task_events_v1(task_id)
  where op='complete';
alter table app_private.daily_tasks_enabled_v1 enable row level security;
alter table app_private.daily_tasks_v1 enable row level security;
alter table app_private.daily_task_events_v1 enable row level security;
revoke all on app_private.daily_tasks_enabled_v1, app_private.daily_tasks_v1,
  app_private.daily_task_events_v1 from public, anon, authenticated, service_role;

create function app_private.daily_tasks_api_v1(p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
set datestyle='ISO, YMD' set timezone='America/Caracas' as $api$
declare
  who uuid:=auth.uid();
  action text:=p_request->>'op';
  required_role text;
  today date:=statement_timestamp()::date;
  first_day date;
  last_day date;
  work_day date;
  people jsonb:='[]';
  items jsonb;
  person uuid;
  req uuid;
  item app_private.daily_tasks_v1%rowtype;
  target uuid;
  expected integer;
  previous jsonb;
  message text;
  -- Keep trim compatible with the browser even on clusters using LC_CTYPE=C.
  spaces constant text:=U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  event_time timestamptz;
begin
  if who is null or jsonb_typeof(p_request) is distinct from 'object'
     or octet_length(p_request::text)>4096 then return '{"ok":false}'; end if;
  required_role:=case
    when action='list' and p_request->>'scope' in ('advisor','admin') then p_request->>'scope'
    when action='complete' then 'advisor'
    when action in ('create','move','withdraw') then 'admin' end;
  if required_role is null then return '{"ok":false}'; end if;

  -- A shutdown cannot complete while a request is still writing. Lock actor
  -- and role in the same transaction, so revocation cannot race a mutation.
  perform 1 from app_private.daily_tasks_enabled_v1 where enabled for share;
  if not found then return '{"ok":false}'; end if;
  perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
    where p.id=who and p.is_active and r.role::text=required_role for share of p,r;
  if not found then return '{"ok":false}'; end if;

  if action='list' then
    if p_request-array['op','scope','from','until']<>'{}'::jsonb
       or coalesce(p_request->>'from','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(p_request->>'until','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       then return '{"ok":false}'; end if;
    first_day:=(p_request->>'from')::date;
    last_day:=(p_request->>'until')::date;
    if last_day-first_day not between 0 and 92 then return '{"ok":false}'; end if;
    if required_role='admin' then
      select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)
                                order by p.full_name,p.id),'[]'::jsonb) into people
      from public.profiles p join public.user_roles r on p.id=r.user_id
      where p.is_active and r.role='advisor';
    end if;
    -- Return every open task, including earlier and future days. An early
    -- completion belongs to both views but remains one record by task id.
    select coalesce(jsonb_agg(jsonb_build_object(
        'id',t.id,'advisor',t.advisor,'brand',t.brand,'kind',t.kind,'title',t.title,
        'day',t.planned,'originalDay',t.original_day,'status',t.status,
        'version',t.version,'doneDay',t.completed_day,'doneAt',t.completed_at,
        'reason',case when required_role='admin' then t.reason end) order by t.planned,t.id),'[]'::jsonb) into items
    from app_private.daily_tasks_v1 t
    where (required_role='admin' or t.advisor=who)
      and (t.status='open' or t.planned between first_day and last_day
           or t.completed_day between first_day and last_day);
    return jsonb_build_object('today',today,'tasks',items,'advisors',people);
  end if;

  req:=(p_request->>'requestId')::uuid;
  if req is null then return '{"ok":false}'; end if;
  -- A retry may arrive after the date changes or after a later revision.
  perform pg_advisory_xact_lock(hashtext(who::text),hashtext(req::text));
  select e.payload into previous from app_private.daily_task_events_v1 e
    where e.actor=who and e.request_id=req;
  if found then return jsonb_build_object('ok',previous=p_request); end if;

  if action in ('create','move') then
    if coalesce(p_request->>'day','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       then return '{"ok":false}'; end if;
    work_day:=(p_request->>'day')::date;
    if work_day not between today and today+365 then return '{"ok":false}'; end if;
  end if;
  if action<>'complete' then
    if action='create' then
      if jsonb_typeof(p_request->'title') is distinct from 'string' then return '{"ok":false}'; end if;
      message:=btrim(p_request->>'title',spaces);
      if length(message)<1 or length(p_request->>'title')>100 then return '{"ok":false}'; end if;
    else
      if jsonb_typeof(p_request->'reason') is distinct from 'string' then return '{"ok":false}'; end if;
      message:=btrim(p_request->>'reason',spaces);
      if length(message)<3 or length(p_request->>'reason')>160 then return '{"ok":false}'; end if;
    end if;
    -- Free text is for ordinary work instructions only. No CRM identifiers,
    -- automatic messages or links. These checks cannot detect every name.
    if message ~ '[[:cntrl:]]' or message !~ '[^[:space:]]'
       or message ~* '(@|://|www\.|wa\.me|([0-9][ .()+-]*){7})'
       then return '{"ok":false}'; end if;
  end if;

  if action='create' then
    if p_request-array['op','requestId','advisor','brand','kind','title','day']<>'{}'::jsonb
       or coalesce(p_request->>'brand','') not in ('vivo','muerdeme')
       or coalesce(p_request->>'kind','') not in ('followup','quote','other')
       then return '{"ok":false}'; end if;
    person:=(p_request->>'advisor')::uuid;
    perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
      where p.id=person and p.is_active and r.role='advisor' for share of p,r;
    if not found then return '{"ok":false}'; end if;
    event_time:=clock_timestamp();
    insert into app_private.daily_tasks_v1(advisor,brand,kind,title,planned,original_day)
      values(person,p_request->>'brand',p_request->>'kind',message,work_day,work_day)
      returning * into item;
  else
    if jsonb_typeof(p_request->'version') is distinct from 'number'
       or p_request->>'version' !~ '^[1-9][0-9]{0,8}$'
       or (action='move' and p_request-array['op','requestId','id','version','day','reason']<>'{}'::jsonb)
       or (action='withdraw' and p_request-array['op','requestId','id','version','reason']<>'{}'::jsonb)
       or (action='complete' and p_request-array['op','requestId','id','version']<>'{}'::jsonb)
       then return '{"ok":false}'; end if;
    target:=(p_request->>'id')::uuid;
    expected:=(p_request->>'version')::integer;
    select t.* into item from app_private.daily_tasks_v1 t
      where t.id=target and (required_role='admin' or t.advisor=who) for update;
    if not found then return '{"ok":false}'; end if;
    if action='complete' and item.status='done' and item.version=expected+1 then
      return '{"ok":true}';
    end if;
    if item.status<>'open' or item.version<>expected then return '{"ok":false}'; end if;
    if action='move' then
      if item.planned=work_day then return '{"ok":false}'; end if;
      perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
        where p.id=item.advisor and p.is_active and r.role='advisor' for share of p,r;
      if not found then return '{"ok":false}'; end if;
    end if;
    event_time:=clock_timestamp();
    update app_private.daily_tasks_v1 set
      planned=coalesce(work_day,planned),
      status=case action when 'complete' then 'done' when 'withdraw' then 'withdrawn' else 'open' end,
      completed_at=case when action='complete' then event_time end,
      reason=coalesce(message,reason),version=version+1
      where id=target returning * into item;
  end if;
  insert into app_private.daily_task_events_v1(task_id,version,actor,request_id,op,recorded_at,planned,payload)
    values(item.id,item.version,who,req,action,event_time,item.planned,p_request);
  return '{"ok":true}';
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
  or numeric_value_out_of_range or unique_violation or check_violation then
  return '{"ok":false}';
end $api$;

create function public.advisor_daily_tasks_v1(p_request jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.daily_tasks_api_v1(p_request)';
revoke all on function app_private.daily_tasks_api_v1(jsonb), public.advisor_daily_tasks_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function app_private.daily_tasks_api_v1(jsonb), public.advisor_daily_tasks_v1(jsonb)
  to authenticated;
commit;
