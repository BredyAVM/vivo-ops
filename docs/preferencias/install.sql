-- JUG-01 / B3 / 20261230. Derived from ed57950; no triggers, orders, membership or task writers.
-- The server must lock clients before final group selection and call the state helper
-- again before outreach. Turning off new preference writes must never erase a past refusal.
begin;
set local lock_timeout='2s';
do $check$
begin
  if not has_schema_privilege('authenticated','app_private','USAGE') or
     not exists(select from pg_trigger where tgrelid='public.clients'::regclass
       and tgname='clients_advisor_assignment_guard_v1' and tgenabled in ('O','A'))
    then raise exception 'Check assignment guard and private schema permissions'; end if;
  perform c.id,c.phone,c.primary_advisor_id,c.advisor_assignment_updated_at,c.is_active,p.full_name,p.is_active,r.role
    from public.clients c join public.profiles p on p.id=c.primary_advisor_id
    join public.user_roles r on r.user_id=p.id where r.role='advisor' limit 0;
  perform m.eligible_at,m.created_at,m.advisor_id_snapshot,m.workflow_status,m.benefit_status,m.decision_snapshot,
    j.status,j.starts_at,j.ends_at,n.id,n.reason_code,n.requested_at,n.requested_by_user_id,n.status
    from public.crm_play_members m join public.crm_plays j on j.id=m.play_id
    join public.crm_play_no_apply_requests n on n.play_member_id=m.id and n.client_id=m.client_id limit 0;
end $check$;
create table app_private.crm_preference_switch_v1(singleton boolean primary key check(singleton), enabled boolean not null, activated_at timestamptz not null);
alter table app_private.crm_preference_switch_v1 enable row level security;
revoke all on app_private.crm_preference_switch_v1 from public,anon,authenticated,service_role;
create table app_private.crm_campaign_proof_v1(
  reference uuid primary key, client_id bigint not null references public.clients(id),
  brand text not null check(brand in ('vivo','muerdeme')),
  channel text not null check(channel in ('whatsapp','call','instagram','in_person')),
  purpose text not null check(purpose='campaign'),
  affirmative boolean not null check(affirmative),
  source text not null check(source in ('message','form','in_person')),
  version text not null check(length(btrim(version)) between 1 and 60),
  verified_by uuid not null references public.profiles(id),
  occurred timestamptz not null check(isfinite(occurred)),
  expires timestamptz check(isfinite(expires) and expires>occurred),
  revoked_at timestamptz,
  -- Private authority attests destination, must invalidate on identity changes.
  phone_binding bytea,
  check(channel not in ('whatsapp','call') or phone_binding is not null)
);
create table app_private.crm_campaign_choice_v1(
  seq bigint not null check(seq between 1 and 9007199254740991),
  assignment_at timestamptz not null,
  client_id bigint not null references public.clients(id),
  actor uuid not null references public.profiles(id),
  primary key(client_id,seq),
  request uuid not null unique, recorded timestamptz not null default clock_timestamp(),
  command text not null check(command in ('affirm','withdraw','exclude','resume')),
  brand text not null check(brand in ('vivo','muerdeme','all')),
  channel text not null check(channel in ('whatsapp','call','instagram','in_person','all')),
  purpose text not null check(purpose='campaign'),
  reference uuid unique references app_private.crm_campaign_proof_v1,
  check((command in ('exclude','resume') and brand='all' and channel='all' and reference is null) or
        (command='withdraw' and reference is null) or
        (command='affirm' and reference is not null and brand<>'all' and channel<>'all'))
);
create index crm_campaign_choice_actor_v1 on app_private.crm_campaign_choice_v1(actor,client_id,seq desc);
create index crm_campaign_verified_v1 on app_private.crm_campaign_proof_v1(verified_by);
create index crm_campaign_proof_client_v1 on app_private.crm_campaign_proof_v1(client_id);
alter table app_private.crm_campaign_choice_v1 enable row level security;
alter table app_private.crm_campaign_proof_v1 enable row level security;
revoke all on app_private.crm_campaign_choice_v1,app_private.crm_campaign_proof_v1 from public,anon,authenticated,service_role;

create function app_private.crm_campaign_state_v1(p_client bigint,p_brand text,p_channel text)
returns table(state text,permission uuid,can_play boolean,assessment bigint,changed_at timestamptz)
language plpgsql stable set search_path='' as $$
begin
 -- Keep one cached query plan across all clients of a batch or eligibility scan.
 return query
 with last_change as (
  select e.* from app_private.crm_campaign_choice_v1 e
  where e.client_id=p_client and e.command in ('affirm','withdraw') and e.brand in (p_brand,'all') and e.channel in (p_channel,'all')
  order by e.seq desc limit 1
 ), rating as (
   select e.seq,e.command,e.recorded from app_private.crm_campaign_choice_v1 e
   where e.client_id=p_client and e.command in ('exclude','resume') order by e.seq desc limit 1
 ), decision as (
  select case
    when e.command='withdraw' then 'withdrawn'
    when exists(select from public.crm_play_no_apply_requests n
      where n.client_id=c.id and n.reason_code='do_not_contact'
      and (p.occurred is null or n.requested_at>=p.occurred)) then 'review'
    when e.seq is null then 'default'
    when c.is_active and p.revoked_at is null and p.affirmative and p.occurred<=e.recorded
      and p.occurred<=statement_timestamp() and (p.expires is null or p.expires>statement_timestamp())
      and (p_channel not in ('whatsapp','call') or (nullif(btrim(c.phone),'') is not null
        and p.phone_binding=sha256(convert_to(p.reference::text||':'||c.phone,'UTF8'))))
      then 'allowed'
    else 'review' end as status,p.reference,c.is_active,e.recorded,p.revoked_at
  from public.clients c left join last_change e on true
  left join app_private.crm_campaign_proof_v1 p on p.reference=e.reference and p.client_id=c.id
    and p.brand=p_brand and p.channel=p_channel and p.purpose='campaign'
  where c.id=p_client and p_brand in ('vivo','muerdeme') and p_channel in ('whatsapp','call','instagram','in_person')
 )
 select status,case when status='allowed' then reference end,
   is_active and status in ('default','allowed') and r.command is distinct from 'exclude'
   ,coalesce(r.seq,0),
   greatest(r.recorded,decision.recorded,decision.revoked_at,
     (select max(n.requested_at) from public.crm_play_no_apply_requests n
        where n.client_id=p_client and n.reason_code='do_not_contact'))
   from decision left join rating r on true;
end
$$;


create function app_private.crm_preference_record_v1(p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  who uuid:=auth.uid();
  cid bigint;
  stamp timestamptz;
  latest bigint;
  req uuid;
  ref uuid;
  cmd text:=p_input->>'command';
  b text:=p_input->>'brand';
  ch text:=p_input->>'channel';
  rec app_private.crm_campaign_choice_v1%rowtype;
  proof app_private.crm_campaign_proof_v1%rowtype;
  dest text;
begin
  if jsonb_typeof(p_input) is distinct from 'object' then return null; end if;
  if (p_input - array['client','assignmentUpdatedAt','lastChoice','request','brand','channel','purpose','command','reference']) <> '{}'::jsonb
    or jsonb_typeof(p_input->'client') is distinct from 'number'
    or jsonb_typeof(p_input->'lastChoice') is distinct from 'number'
    or jsonb_typeof(p_input->'assignmentUpdatedAt') is distinct from 'string'
    or (p_input->>'request') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    or (p_input->>'reference') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    or (p_input->>'lastChoice') !~ '^[0-9]{1,16}$'
    or (p_input->>'client') !~ '^[1-9][0-9]{0,15}$'
    or (p_input->>'assignmentUpdatedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    then return null; end if;
  cid:=(p_input->>'client')::bigint;
  req:=(p_input->>'request')::uuid;
  ref:=(p_input->>'reference')::uuid;
  if who is null or req is null or cmd is null or b is null or ch is null or
    p_input->>'purpose' is distinct from 'campaign' or cmd not in ('affirm','withdraw','exclude','resume')
    or b not in ('vivo','muerdeme','all') or ch not in ('whatsapp','call','instagram','in_person','all')
    or (cmd<>'affirm')<>(ref is null) or (cmd in ('exclude','resume') and (b<>'all' or ch<>'all')) then return null; end if;
  perform from app_private.crm_preference_switch_v1 where enabled for share;
  if not found then return null; end if;
  select c.phone,c.advisor_assignment_updated_at into dest,stamp from public.clients c join public.profiles p on p.id=c.primary_advisor_id
    join public.user_roles r on r.user_id=p.id where c.id=cid and p.id=who and p.is_active
    and r.role='advisor' and c.is_active
    for update of c for share of p,r;
  if not found then return null; end if;
  -- Check under the client lock. Even a return to the same owner invalidates an old form.
  if stamp is null or stamp is distinct from (p_input->>'assignmentUpdatedAt')::timestamptz then return null; end if;
  select coalesce(max(seq),0) into latest from app_private.crm_campaign_choice_v1 where client_id=cid;
  select * into rec from app_private.crm_campaign_choice_v1 where request=req;
  if found then
    if rec.seq<>latest or rec.seq<>1+(p_input->>'lastChoice')::bigint or rec.assignment_at<>stamp or
       (rec.actor,rec.client_id,rec.brand,rec.channel,rec.command,rec.reference)
       is distinct from (who,cid,b,ch,cmd,ref) then return null; end if;
  else
    if latest<>(p_input->>'lastChoice')::bigint then return null; end if;
    if cmd in ('exclude','resume') and (cmd='resume') is distinct from
        coalesce((select e.command='exclude' from app_private.crm_campaign_choice_v1 e
          where e.client_id=cid and e.command in ('exclude','resume') order by seq desc limit 1),false)
      then return null; end if;
    if cmd='affirm' then
      select * into proof from app_private.crm_campaign_proof_v1 p where p.reference=ref and p.client_id=cid
        and p.brand=b and p.channel=ch and p.purpose='campaign' and p.affirmative and p.revoked_at is null
        and p.occurred<=clock_timestamp() and (p.expires is null or p.expires>clock_timestamp())
        and (ch not in ('whatsapp','call') or (nullif(btrim(dest),'') is not null
          and p.phone_binding=sha256(convert_to(p.reference::text||':'||dest,'UTF8'))))
        for share;
      if not found or exists(select from app_private.crm_campaign_choice_v1 e where e.client_id=cid
          and e.command in ('affirm','withdraw') and e.brand in (b,'all') and e.channel in (ch,'all') and (e.reference=ref or e.recorded>=proof.occurred))
        or exists(select from public.crm_play_no_apply_requests n where n.client_id=cid
          and n.reason_code='do_not_contact' and n.requested_at>=proof.occurred) then return null; end if;
    end if;
    insert into app_private.crm_campaign_choice_v1(seq,assignment_at,client_id,actor,request,command,brand,channel,purpose,reference)
      values(latest+1,stamp,cid,who,req,cmd,b,ch,'campaign',ref) returning * into rec;
  end if;
  return jsonb_build_object('command',cmd,'saved',true,'request',req,'sequence',rec.seq,
    'brand',b,'channel',ch,'purpose','campaign');
exception when data_exception or unique_violation then return null;
end $$;

create function app_private.crm_preference_profile_v1(p_client bigint)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare statuses jsonb; history jsonb; stamp timestamptz;
begin
  select c.advisor_assignment_updated_at into stamp from public.clients c
    join public.profiles p on p.id=c.primary_advisor_id join public.user_roles r on r.user_id=p.id
    where c.id=p_client and c.is_active and p.id=auth.uid() and p.is_active and r.role='advisor'
      and exists(select from app_private.crm_preference_switch_v1 where enabled);
  if stamp is null then return null; end if;
  select jsonb_agg(jsonb_build_object('brand',b,'channel',ch,'state',s.state) order by b,ch)
    into statuses from unnest(array['vivo','muerdeme']) b
    cross join unnest(array['whatsapp','call','instagram','in_person']) ch
    cross join lateral app_private.crm_campaign_state_v1(p_client,b,ch) s;
  -- Preserve the full audit trail privately. A new advisor needs only current restrictions,
  -- never the previous operator's identity, dates, or the underlying objections.
  select coalesce(jsonb_agg(jsonb_build_object('at',e.recorded,'advisor',p.full_name,
     'brand',e.brand,'channel',e.channel,'command',e.command) order by e.recorded desc,e.seq desc),'[]')
    into history from (
      select recorded,seq,actor,brand,channel,command from app_private.crm_campaign_choice_v1 where client_id=p_client and actor=auth.uid()
      union all
      select requested_at,-id,requested_by_user_id,'unspecified','unspecified','review'
        from public.crm_play_no_apply_requests where client_id=p_client and requested_by_user_id=auth.uid() and reason_code='do_not_contact'
      order by 1 desc,2 desc limit 10
    ) e left join public.profiles p on p.id=e.actor;
  return jsonb_build_object('client',p_client,'owner',auth.uid(),'assignmentUpdatedAt',stamp,
    'lastChoice',(select coalesce(max(seq),0) from app_private.crm_campaign_choice_v1 where client_id=p_client),
    'states',statuses,'history',history,'excluded',coalesce((
    select command='exclude' from app_private.crm_campaign_choice_v1
    where client_id=p_client and command in ('exclude','resume') order by seq desc limit 1),false));
end $$;

-- Existing CRM members are VIVO, never infer a Muérdeme grant. Eligibility is not proof of consent.
-- This check remains effective after OFF, including after reassigning a client back to the original owner.
create function app_private.crm_preference_members_v1(p_client bigint,p_members bigint[],p_channel text,p_purpose text,p_brand text)
returns setof bigint language sql stable security invoker set search_path='' as $$
 select m.id from public.crm_play_members m
   join public.crm_plays j on j.id=m.play_id
   join public.clients c on c.id=m.client_id
   join public.profiles p on p.id=m.advisor_id_snapshot and p.is_active
   join public.user_roles r on r.user_id=p.id and r.role='advisor'
   cross join lateral app_private.crm_campaign_state_v1(c.id,p_brand,p_channel) s
   where m.id=any(p_members) and (p_client is null or c.id=p_client) and c.is_active and p.id=auth.uid()
     and p_brand='vivo' and p_channel in ('whatsapp','call','in_person') and p_purpose='campaign'
     and j.status='active' and m.workflow_status in ('pending','contacted','follow_up_scheduled','responded','accepted','unreachable')
     and m.benefit_status='available'
     and (j.starts_at is null or j.starts_at<=statement_timestamp())
     and (j.ends_at is null or j.ends_at>statement_timestamp())
     -- A Master-authorized manual assignment grants this participation only.
     -- Profile writes still require the portfolio owner. Any transfer invalidates it.
     and (c.primary_advisor_id=m.advisor_id_snapshot or
          (m.decision_snapshot @> '{"manual_inclusion":true}'::jsonb
           and m.decision_snapshot ? 'primary_advisor_id'
           and (m.decision_snapshot->>'primary_advisor_id') is not distinct from c.primary_advisor_id::text))
     and c.advisor_assignment_updated_at<=least(m.eligible_at,m.created_at)
     and s.can_play and (s.changed_at is null or s.changed_at<least(m.eligible_at,m.created_at))
     and not exists(select from public.crm_play_no_apply_requests n where n.play_member_id=m.id and n.status in ('pending','approved'))
$$;
revoke all on function app_private.crm_preference_members_v1(bigint,bigint[],text,text,text)
 from public,anon,authenticated,service_role;

create function app_private.crm_preference_check_v1(p_client bigint,p_member bigint,p_channel text,p_purpose text,p_brand text)
returns boolean language sql stable security definer set search_path='' as $$
 select p_client is not null and exists(select from
   app_private.crm_preference_members_v1(p_client,array[p_member],p_channel,p_purpose,p_brand))
$$;

create function app_private.crm_preference_list_v1(p_members bigint[])
returns jsonb language sql stable security definer set search_path='' as $$
 select case when cardinality(p_members) between 0 and 250 then
   (select coalesce(jsonb_agg(mid order by mid),'[]')
    from app_private.crm_preference_members_v1(null,p_members,'whatsapp','campaign','vivo') mid)
   else null end
$$;

revoke all on function app_private.crm_campaign_state_v1(bigint,text,text) from public,anon,authenticated,service_role;

create function public.crm_preference_profile_v1(p_client bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_private.crm_preference_profile_v1(p_client)
$$;
revoke all on function public.crm_preference_profile_v1(bigint),app_private.crm_preference_profile_v1(bigint)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_preference_profile_v1(bigint),app_private.crm_preference_profile_v1(bigint) to authenticated;

create function public.crm_preference_record_v1(p_input jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select app_private.crm_preference_record_v1(p_input)
$$;
revoke all on function public.crm_preference_record_v1(jsonb),app_private.crm_preference_record_v1(jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_preference_record_v1(jsonb),app_private.crm_preference_record_v1(jsonb) to authenticated;

create function public.crm_preference_check_v1(p_client bigint,p_member bigint,p_channel text,p_purpose text,p_brand text)
returns boolean language sql stable security invoker set search_path='' as $$
  select app_private.crm_preference_check_v1(p_client,p_member,p_channel,p_purpose,p_brand)
$$;
revoke all on function public.crm_preference_check_v1(bigint,bigint,text,text,text),app_private.crm_preference_check_v1(bigint,bigint,text,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_preference_check_v1(bigint,bigint,text,text,text),app_private.crm_preference_check_v1(bigint,bigint,text,text,text) to authenticated;

create function public.crm_preference_list_v1(p_members bigint[])
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_private.crm_preference_list_v1(p_members)
$$;
revoke all on function public.crm_preference_list_v1(bigint[]),app_private.crm_preference_list_v1(bigint[])
 from public,anon,authenticated,service_role;
grant execute on function public.crm_preference_list_v1(bigint[]),app_private.crm_preference_list_v1(bigint[]) to authenticated;

commit;
