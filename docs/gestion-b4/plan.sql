-- B4, included in the caller's installation transaction after work/link and B1.
-- Classic CRM is VIVO (see preferencias-filtros/legacy.sql). B5 cuts have no
-- operative play_id. Never join them, enroll anyone or infer a brand from a client.
create function app_private.crm_b4_plan_v1(p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
set timezone='America/Caracas' set datestyle='ISO, YMD' as $plan$
declare
  denied constant jsonb := '{"ok":false}';
  actor uuid := auth.uid();
  action text := p_request->>'op';
  today date := statement_timestamp()::date;
  target bigint;
  first_day date;
  quota integer;
  follow_enabled boolean;
  delay_days integer;
  expires timestamptz;
  plays jsonb;
  assignment jsonb;
  distribution jsonb;
  fingerprint text;
  item record;
  final_day date;
begin
  if actor is null or jsonb_typeof(p_request) is distinct from 'object'
     or octet_length(p_request::text)>2048 or action is null
     or action not in ('list','preview','apply') then return denied; end if;
  perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
    where p.id=actor and p.is_active and r.role='admin' for share of p,r;
  if not found or app_private.crm_b4_on_v1() is not true then return denied; end if;

  if action='list' then
    if p_request <> '{"op":"list"}'::jsonb then return denied; end if;
  else
    if p_request-array['op','play','day','perDay','follow','delay','token'] <> '{}'::jsonb
       or jsonb_typeof(p_request->'play') is distinct from 'number'
       or p_request->>'play' !~ '^[1-9][0-9]{0,15}$'
       or jsonb_typeof(p_request->'day') is distinct from 'string'
       or p_request->>'day' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or jsonb_typeof(p_request->'perDay') is distinct from 'number'
       or p_request->>'perDay' !~ '^[1-9][0-9]{0,2}$'
       or jsonb_typeof(p_request->'follow') is distinct from 'boolean'
       or (action='preview' and p_request ? 'token')
       or (action='apply' and (jsonb_typeof(p_request->'token') is distinct from 'string'
                               or p_request->>'token' !~ '^[0-9a-f]{64}$'))
       then return denied; end if;
    target := (p_request->>'play')::bigint;
    first_day := (p_request->>'day')::date;
    quota := (p_request->>'perDay')::integer;
    follow_enabled := (p_request->>'follow')::boolean;
    if target>9007199254740991 or first_day not between today and today+365
       or quota>500 then return denied; end if;
    -- An enabled follow-up may have no suggested delay.
    if follow_enabled and p_request->'delay' is distinct from 'null'::jsonb then
      if jsonb_typeof(p_request->'delay') is distinct from 'number'
         or p_request->>'delay' !~ '^[1-9][0-9]{0,2}$' then return denied; end if;
      delay_days := (p_request->>'delay')::integer;
      if delay_days>365 then return denied; end if;
    elsif p_request->'delay' is distinct from 'null'::jsonb then return denied;
    end if;
  end if;

  if action='apply' then
    -- Serialize two administrators. Keep membership, ownership, withdrawals
    -- and roles stable until assignment commits. A busy row requires a retry.
    perform 1 from public.crm_plays j where j.id=target and j.status='active'
      and (j.starts_at is null or j.starts_at<=statement_timestamp())
      and (coalesce(app_private.crm_b4_until_v1(j.starts_at,j.ends_at),'infinity')>statement_timestamp()) for update nowait;
    if not found then return denied; end if;
    perform 1 from public.crm_play_members m join public.clients c on c.id=m.client_id
      where m.play_id=target order by m.id for update of m nowait for share of c nowait;
    perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
      where r.role='advisor' and exists (select from public.crm_play_members m
        where m.play_id=target and m.advisor_id_snapshot=p.id)
      order by p.id for share of p,r nowait;
  end if;

  -- Same population for list, preview and apply. An existing distribution is
  -- final for the entire play, even if another participant becomes eligible.
  with active as materialized (
    select j.id,j.name,j.starts_at,app_private.crm_b4_until_v1(j.starts_at,j.ends_at) as ends_at,
      (select count(*) from public.crm_play_members m
       join app_private.crm_b4_work_v1 w on w.mid=m.id where m.play_id=j.id) as planned
    from public.crm_plays j
    where (target is null or j.id=target) and j.status='active'
      and (j.starts_at is null or j.starts_at<=statement_timestamp())
      and (coalesce(app_private.crm_b4_until_v1(j.starts_at,j.ends_at),'infinity')>statement_timestamp())
  ), eligible as materialized (
    -- B3 campaign/WhatsApp predicates with a stricter owner check. Admin
    -- schedules only the current portfolio owner's own untouched assignments.
    select m.play_id,m.id as mid,m.client_id,m.advisor_id_snapshot as advisor,
           c.advisor_assignment_updated_at as owner_since,m.eligible_at,m.created_at
    from active j join public.crm_play_members m on m.play_id=j.id
    join public.clients c on c.id=m.client_id and c.primary_advisor_id=m.advisor_id_snapshot
    join public.profiles p on p.id=m.advisor_id_snapshot and p.is_active
    cross join lateral app_private.crm_campaign_state_v1(c.id,'vivo','whatsapp') s
    where j.planned=0 and c.is_active and m.workflow_status='pending'
      and exists(select from public.user_roles r where r.user_id=p.id and r.role='advisor')
      and m.benefit_status='available' and m.contacted_at is null and m.responded_at is null
      and m.play_launched_at is null and m.accepted_at is null and m.converted_at is null
      and m.last_contact_at is null and coalesce(m.contact_attempt_count,0)=0
      and m.workflow_closed_at is null and m.next_follow_up_at is null
      and c.advisor_assignment_updated_at<=least(m.eligible_at,m.created_at)
      and s.can_play and (s.changed_at is null or s.changed_at<least(m.eligible_at,m.created_at))
      and not exists(select from public.crm_play_no_apply_requests n
                     where n.play_member_id=m.id and n.status in ('pending','approved'))
      and not exists(select from public.crm_play_redemptions d
                     where d.play_member_id=m.id and d.status in ('reserved','redeemed'))
  ), scheduled as (
    select e.*, first_day+((row_number() over(partition by e.advisor order by e.mid)-1)/quota)::int as work_day
    from eligible e where action<>'list'
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'name',j.name,
       'ends',(j.ends_at-interval '1 microsecond')::date,
       'available',coalesce(n.amount,0),'planned',j.planned) order by j.name,j.id),'[]'::jsonb)
     from active j left join (select play_id,count(*) as amount from eligible group by play_id) n
     on n.play_id=j.id),
    (select jsonb_agg(to_jsonb(s) order by s.mid) from scheduled s),
    (select j.ends_at from active j where j.id=target)
  into plays,assignment,expires;
  if action='list' then return jsonb_build_object('ok',true,'plays',plays); end if;
  if assignment is null then return denied; end if;

  select max(d.work_day),jsonb_agg(jsonb_build_object('day',d.work_day,'people',d.people) order by d.work_day)
    into final_day,distribution
    from (select a.work_day,count(*) as people
          from jsonb_to_recordset(assignment) as a(work_day date) group by a.work_day) d;
  if final_day>today+365 or final_day::timestamptz>=expires then return denied; end if;
  -- A change detector, not an authorization credential. Recompute everything
  -- under locks; no identifier, role or assignment is accepted from the preview.
  fingerprint := encode(sha256(convert_to(jsonb_build_array(actor,today,
    p_request-'op'-'token',plays,expires,assignment)::text,'UTF8')),'hex');
  if action='apply' then
    if p_request->>'token' is distinct from fingerprint then return denied; end if;
    for item in select * from jsonb_to_recordset(assignment) as a(mid bigint,advisor uuid,work_day date)
                 order by a.mid loop
      insert into app_private.crm_b4_work_v1(mid,advisor,allow_follow,suggest_days)
        values(item.mid,item.advisor,follow_enabled,delay_days);
      perform app_private.crm_b4_plan_task_v1(item.mid,'launched',item.work_day,'schedule');
    end loop;
    if clock_timestamp()>=expires or clock_timestamp()::date<>today then
      raise exception 'Closed scheduling window';
    end if;
  end if;
  return jsonb_build_object('ok',true,'count',jsonb_array_length(assignment),
                            'days',distribution,'token',fingerprint);
exception when others then
  -- The subtransaction rolls back the whole batch, including B1 events.
  return denied;
end $plan$;

create function public.crm_b4_plan_v1(p_request jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_b4_plan_v1(p_request)';
revoke all on function app_private.crm_b4_plan_v1(jsonb), public.crm_b4_plan_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function app_private.crm_b4_plan_v1(jsonb), public.crm_b4_plan_v1(jsonb)
  to authenticated;
