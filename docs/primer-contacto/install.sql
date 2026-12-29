-- B2. Run install.sql, advisor.sql, automatic.sql inside ONE transaction.
-- No data backfill. The feature starts disabled.
set local lock_timeout='2s';
do $guard$
begin
 if not has_schema_privilege('authenticated','app_private','usage') then
   raise exception 'Falta USAGE en app_private. Revisar permisos sin ampliar acceso automáticamente.';
 end if;
end $guard$;
create table app_private.contact_switch_v1(enabled boolean primary key check(enabled));
create table app_private.contact_events_v1(
 reference uuid primary key,
 actor uuid not null,
 team text not null check(team='advisor'),
 client_id bigint not null check(client_id>0),
 brand text not null check(brand in ('vivo','muerdeme')),
 conversation uuid not null,
 revision bigint not null check(revision>0),
 recorded_at timestamptz not null default clock_timestamp(),
 occurred_at timestamptz,
 change jsonb not null,
 action text generated always as (change->>'action') stored not null,
 unique(actor,team,client_id,brand,revision),
 unique(actor,team,client_id,brand,reference),
 foreign key(actor,team,client_id,brand,conversation)
  references app_private.contact_events_v1(actor,team,client_id,brand,reference),
 check((action='create' and conversation=reference) or
       (action='correct' and conversation<>reference)),
 check(occurred_at is not null and occurred_at<=recorded_at)
);
create table app_private.order_first_contact_v1(
 order_id bigint primary key references public.orders(id) on delete cascade,
 client_id bigint, actor_id uuid not null, advisor_id uuid,
 team text not null, source text not null, initiator text not null check(initiator in ('client','advisor')),
 recorded_at timestamptz not null default clock_timestamp(),
 contact_ref uuid unique references app_private.contact_events_v1(reference),
 contact_brand text check(contact_brand in ('vivo','muerdeme')),
 check((contact_ref is null)=(contact_brand is null)),
 check((team='advisor' and source='declared' and advisor_id is not null and actor_id=advisor_id and client_id is not null)
     or (team in ('master','counter') and source='automatic' and initiator='client' and contact_ref is null))
);
alter table app_private.order_first_contact_v1 enable row level security;
revoke all on app_private.order_first_contact_v1 from public,anon,authenticated,service_role;
create index contact_history_v1 on app_private.contact_events_v1(conversation,revision desc);
alter table app_private.contact_switch_v1 enable row level security;
alter table app_private.contact_events_v1 enable row level security;
revoke all on app_private.contact_events_v1,app_private.contact_switch_v1 from public,anon,authenticated,service_role;

-- One DB cutover for both screens and the order triggers. No business data returned.
create function app_private.advisor_contact_enabled_v1() returns boolean
language sql stable security definer set search_path='' as $enabled$
 select exists(select 1 from app_private.contact_switch_v1 where enabled)
    and exists(select 1 from public.profiles p join public.user_roles r on r.user_id=p.id
     where p.id=auth.uid() and p.is_active and r.role::text='advisor')
$enabled$;
create function public.advisor_contact_enabled_v1() returns boolean
language sql stable security invoker set search_path='' as $state$
 select app_private.advisor_contact_enabled_v1()
$state$;
revoke all on function public.advisor_contact_enabled_v1(),app_private.advisor_contact_enabled_v1()
 from public,anon,authenticated,service_role;
grant execute on function public.advisor_contact_enabled_v1(),app_private.advisor_contact_enabled_v1() to authenticated;

-- A reader sees only their own team's own conversations. Neither clients nor order
-- rows are returned. This implementation receives no group, client history or actor from a browser.
create function app_private.first_contact_v1(p_scope jsonb,p_change jsonb) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='500ms' as $fc$
declare
 uid_ uuid:=auth.uid();
 team_ text:=p_scope->>'team'; brand_ text:=p_scope->>'brand';
 cid bigint; client_ public.clients%rowtype;
 version_ text; rev bigint; ref uuid; conv uuid; a jsonb; occurred timestamptz; local_at timestamp;
 linked boolean; can_link boolean; can_correct boolean; visible jsonb; reply jsonb;
 prior app_private.contact_events_v1%rowtype;
 kind text:=p_change->>'action';
begin
 if uid_ is null or jsonb_typeof(p_scope) is distinct from 'object' or
   team_ is distinct from 'advisor' or brand_ is null or brand_ not in ('vivo','muerdeme')
   or p_scope-array['team','brand','clientId']<>'{}'::jsonb
   or jsonb_typeof(p_scope->'clientId') is distinct from 'number'
   or p_scope->>'clientId'!~'^[1-9][0-9]{0,15}$' or (p_scope->>'clientId')::bigint>9007199254740991
   then return null;end if;
 -- Nonblocking shared locks keep role, ownership and receipt stable until end
 -- of the caller's short transaction. No order update or payment command.
 perform 1 from app_private.contact_switch_v1 where enabled for share nowait;
 if not found then return null;end if;
 perform 1 from public.profiles p join public.user_roles r on p.id=r.user_id
   where p.id=uid_ and p.is_active and
    r.role::text='advisor' for share of p,r nowait;
 if not found then return null;end if;
 perform 1 from app_private.commercial_brands where code=brand_ for share nowait;
 if not found then return null;end if;
 cid:=(p_scope->>'clientId')::bigint;
 select * into client_ from public.clients c where c.id=cid and c.is_active and
   nullif(btrim(c.full_name),'') is not null and upper(btrim(c.full_name)) not in ('ANONIMO','ANÓNIMO','CLIENTE')
   and c.primary_advisor_id=uid_ for share nowait;
 if not found then return null;end if;

 -- Opaque edit version, never used as proof of identity. A change of custody
 -- invalidates an open form even if the same advisor later gets the client back.
 version_:=md5(jsonb_build_array(uid_,team_,cid,brand_,client_.primary_advisor_id,
    extract(epoch from client_.advisor_assignment_updated_at))::text);
 version_:=overlay(overlay(version_ placing '4' from 13 for 1) placing '8' from 17 for 1)::uuid::text;
 if p_change is not null then
  if current_setting('transaction_isolation')<>'read committed' or
     not pg_try_advisory_xact_lock(290627,hashtext(cid::text||':'||brand_)) then return null;end if;
  if jsonb_typeof(p_change) is distinct from 'object' or
    p_change-array['action','answer','reason','reference','revision','version']<>'{}'::jsonb or
    not (p_change?&array['action','answer','reason','reference','revision','version']) or
    p_change->>'version' is distinct from version_ or kind is null or kind not in ('create','correct')
    or jsonb_typeof(p_change->'revision')<>'number' or p_change->>'revision'!~'^(0|[1-9][0-9]{0,15})$'
    or coalesce(p_change->>'reference','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(p_change->'reason')<>'string' or length(p_change->>'reason')>160
    or (kind='correct' and p_change->>'reason'!~'[^[:space:]]') or (kind<>'correct' and p_change->>'reason'<>'')
    then return null;end if;
  ref:=(p_change->>'reference')::uuid;
  a:=p_change->'answer';
  if jsonb_typeof(a)<>'object' or a-array['who','channel','origin','kind','occurred']<>'{}'::jsonb
     or not (a?&array['who','channel','origin','kind','occurred'])
     or coalesce(a->>'who','') not in ('client','advisor')
     or coalesce(a->>'channel','') not in ('whatsapp','instagram','phone','store')
     or coalesce(a->>'origin','') not in ('unknown','direct','instagram','whatsapp','referral','other')
     or coalesce(a->>'kind','') not in ('unknown','spontaneous','natural','scheduled','deviation')
     then return null;end if;
  if a->>'occurred' is null or a->>'occurred'!~'^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then return null;end if;
     local_at:=(a->>'occurred')::timestamp;
     occurred:=local_at at time zone 'America/Caracas';
     if to_char(local_at,'YYYY-MM-DD"T"HH24:MI')<>a->>'occurred' or occurred>clock_timestamp() then return null;end if;
 end if;

 -- Always re-read after a successful insert. Only the caller's own revision,
 -- answer and link state leave the store. No foreign actor or assignment details.
 for pass in 1..2 loop
  select coalesce(max(revision),0) into rev from app_private.contact_events_v1
   where actor=uid_ and team=team_ and client_id=cid and brand=brand_;
  conv:=null;visible:=null;linked:=false;
  select reference into conv from app_private.contact_events_v1
   where actor=uid_ and team=team_ and client_id=cid and brand=brand_ and action='create'
    and change->>'version'=version_ order by revision desc limit 1;
  if conv is not null then
   select change->'answer' into visible from app_private.contact_events_v1 where conversation=conv
     and team=team_ and actor=uid_ order by revision desc limit 1;
   linked:=exists(select 1 from app_private.order_first_contact_v1 where contact_ref=conv);
  end if;
  can_link:=visible is not null and not linked;
  can_correct:=can_link;
  reply:=jsonb_build_object('revision',rev,'version',version_,'answer',visible,'linked',linked,
     'canCorrect',can_correct,'canLink',can_link,'pending',case when can_link then conv end);
  if pass=2 or p_change is null then return reply;end if;
  select * into prior from app_private.contact_events_v1 where reference=ref;
  if found then
   if prior.actor=uid_ and prior.team=team_ and prior.client_id=cid and prior.brand=brand_
    and prior.change=p_change then return reply;end if;
   return null;
  end if;
  if (p_change->>'revision')::bigint<>rev then return null;end if;
  if kind='create' then
   if not linked and visible=a then return null;end if;
   conv:=ref;
  elsif not can_correct or visible=a then return null;
  end if;
  insert into app_private.contact_events_v1(reference,actor,team,client_id,brand,conversation,revision,occurred_at,change)
  values(ref,uid_,team_,cid,brand_,conv,rev+1,occurred,p_change);
 end loop;
 return null;
exception when lock_not_available or unique_violation or check_violation or foreign_key_violation
 or data_exception or not_null_violation then return null;
end $fc$;

create function public.crm_first_contact_v1(p_scope jsonb,p_change jsonb) returns jsonb
language sql security invoker set search_path='' as $$
 select app_private.first_contact_v1(p_scope,p_change)
$$;
revoke all on function public.crm_first_contact_v1(jsonb,jsonb),app_private.first_contact_v1(jsonb,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_first_contact_v1(jsonb,jsonb),app_private.first_contact_v1(jsonb,jsonb)
 to authenticated;
