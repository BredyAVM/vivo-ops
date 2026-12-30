-- B4 candidate. Compose in a single transaction with work.sql, plan.sql, guards.sql.
-- No backfill, no change to active members, no order, money, rewards or group writes.
begin;
set local lock_timeout='2s';
do $$begin
 if not has_schema_privilege('authenticated','app_private','USAGE')
  or to_regprocedure('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)') is null
  or to_regprocedure('app_private.daily_tasks_api_v1(jsonb)') is null
  or to_regprocedure('app_private.crm_preference_check_v1(bigint,bigint,text,text,text)') is null
 then raise exception 'B4 dependencies missing';end if;
end$$;

-- advisorPlayIsReadOnly uses Caracas month of starts_at (fallback ends_at).
-- Limit new tasks only. Never alter validity of a promise or the play itself.
create function app_private.crm_b4_until_v1(starts timestamptz,ends timestamptz) returns timestamptz
language sql stable security invoker set search_path='' set timezone='America/Caracas' as $$
 select least(ends,date_trunc('month',coalesce(starts,ends))+interval '1 month')
$$;
revoke all on function app_private.crm_b4_until_v1(timestamptz,timestamptz) from public,anon,authenticated,service_role;

create table app_private.crm_b4_switch_v1(enabled boolean primary key check(enabled));
create table app_private.crm_b4_work_v1(
 mid bigint primary key references public.crm_play_members(id),
 advisor uuid not null references public.profiles(id),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default clock_timestamp(),
 contact_only boolean not null default false, allow_follow boolean not null, suggest_days int check(suggest_days between 1 and 365),
 check(not contact_only or not allow_follow),check(allow_follow or suggest_days is null),
 rev integer not null default 1, sent boolean not null default false,finished boolean not null default false,
 response text check(response in ('silent','interested','later','date','declined','unavailable')),
 closed boolean not null default false);
create table app_private.crm_b4_history_v1(
 mid bigint not null references app_private.crm_b4_work_v1,rev integer not null,actor uuid not null,step text not null,
 planned date,reason text,at_time timestamptz not null default clock_timestamp(),primary key(mid,rev));
create table app_private.crm_b4_link_v1(
 task uuid primary key references app_private.daily_tasks_v1,
 member bigint not null references app_private.crm_b4_work_v1,
 step text not null check(step in ('contact','launched','follow_up')),live boolean not null default true);
create unique index crm_b4_single_v1 on app_private.crm_b4_link_v1(member,step) where live;
create index crm_b4_owner_v1 on app_private.crm_b4_work_v1(advisor) where not closed;
-- A private transaction-local capability. Only security definer commands can write here.
create table app_private.crm_b4_permit_v1(mid bigint primary key,tx bigint not null default txid_current());
alter table app_private.crm_b4_work_v1 enable row level security;
alter table app_private.crm_b4_history_v1 enable row level security;
alter table app_private.crm_b4_link_v1 enable row level security;
alter table app_private.crm_b4_switch_v1 enable row level security;
alter table app_private.crm_b4_permit_v1 enable row level security;
revoke all on app_private.crm_b4_work_v1,app_private.crm_b4_history_v1,app_private.crm_b4_link_v1,
 app_private.crm_b4_switch_v1,app_private.crm_b4_permit_v1 from public,anon,authenticated,service_role;

create function app_private.crm_b4_on_v1() returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from app_private.crm_b4_switch_v1 where enabled for share;
 if not found then return false;end if;
 perform 1 from app_private.daily_tasks_enabled_v1 where enabled for share;
 if not found then return false;end if;
 perform 1 from app_private.crm_preference_switch_v1 where enabled for share;
 return found;
end$$;
revoke all on function app_private.crm_b4_on_v1() from public,anon,authenticated,service_role;

create function app_private.crm_b4_plan_task_v1(mid_in bigint,step_name text,work_day date,why text)
returns void language plpgsql security invoker set search_path='' as $$
declare t app_private.daily_tasks_v1%rowtype; person uuid; event_name text; stamp timestamptz:=clock_timestamp();
begin
 select advisor into strict person from app_private.crm_b4_work_v1 where mid=mid_in;
 select d.* into t from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 d on d.id=l.task
 where l.member=mid_in and l.step=step_name and l.live for update of d nowait;
 if found then
   if t.advisor<>person or t.brand<>'vivo' then raise exception 'Different assignment';end if;
   if t.status<>'open' and not (t.status='done' and why='correction') then return;end if;
   if t.planned=work_day then return;end if;
   event_name:=case when work_day is null then 'withdraw' else 'move' end;
   update app_private.daily_tasks_v1 set status=case when work_day is null then 'withdrawn' else 'open' end,
    planned=coalesce(work_day,planned),version=version+1,reason=why,completed_at=null where id=t.id returning * into t;
   if work_day is null then update app_private.crm_b4_link_v1 set live=false where task=t.id;end if;
 elsif work_day is not null then
   event_name:='create';
   insert into app_private.daily_tasks_v1(advisor,brand,kind,title,planned,original_day)
   values(person,'vivo','followup',case step_name when 'launched' then 'Presentar propuesta'
    when 'contact' then 'Saludar' else 'Retomar propuesta' end,work_day,work_day) returning * into t;
   insert into app_private.crm_b4_link_v1(task,member,step)values(t.id,mid_in,step_name);
 else return;
 end if;
 insert into app_private.daily_task_events_v1(task_id,version,actor,request_id,op,recorded_at,planned,payload)
 values(t.id,t.version,auth.uid(),gen_random_uuid(),event_name,stamp,t.planned,
   jsonb_build_object('step',step_name,'reason',why,'member',mid_in));
end$$;
revoke all on function app_private.crm_b4_plan_task_v1(bigint,text,date,text) from public,anon,authenticated,service_role;

-- Reconcile only B4 on the next agenda read. Never run inside checkout/fulfilment.
create function app_private.crm_b4_reconcile_v1(is_admin boolean) returns void
language plpgsql security invoker set search_path='' as $$
declare row_to_close record; new_rev int;
begin
 for row_to_close in
  select w.mid,case
   when m.benefit_status='redeemed' or exists(select from public.crm_play_redemptions d where d.play_member_id=m.id and d.status='redeemed') then 'Canje'
   -- The installed reservation trigger may fill the CRM launch without an advisor confirmation.
   -- Releasing that reservation restores eligibility but never proves a send or invites a resend.
   when not w.finished and m.benefit_status='available' and m.play_launched_at is not null
     and exists(select from public.crm_play_redemptions d where d.play_member_id=m.id and d.status='voided')
     and not exists(select from public.crm_play_redemptions d where d.play_member_id=m.id and d.status='reserved')
     then 'Reserva anulada con registro automático'
   when m.workflow_status in ('removed','closed','not_applicable','not_interested') or exists(select from public.crm_play_no_apply_requests n where n.play_member_id=m.id and n.status='approved') then 'Cierre'
   when not c.is_active or c.primary_advisor_id is distinct from w.advisor or m.advisor_id_snapshot is distinct from w.advisor
     or c.advisor_assignment_updated_at>least(m.eligible_at,m.created_at) then 'Cambio de titular'
   when not s.can_play or s.changed_at>=least(m.eligible_at,m.created_at) then 'Preferencia'
   when j.status='closed' or app_private.crm_b4_until_v1(j.starts_at,j.ends_at)<=statement_timestamp() then 'Fin de vigencia' end as why
  from app_private.crm_b4_work_v1 w join public.crm_play_members m on m.id=w.mid
  join public.crm_plays j on j.id=m.play_id join public.clients c on c.id=m.client_id
  cross join lateral app_private.crm_campaign_state_v1(c.id,'vivo','whatsapp') s
  where not w.closed and (is_admin or w.advisor=auth.uid())
    and exists(select from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 t on t.id=l.task
       where l.member=w.mid and l.live and t.status='open')
  order by w.mid
 loop
  continue when row_to_close.why is null;
  update app_private.crm_b4_work_v1 set closed=true,rev=rev+1 where mid=row_to_close.mid and not closed returning rev into new_rev;
  continue when not found;
  insert into app_private.crm_b4_permit_v1(mid) values(row_to_close.mid);
  perform app_private.crm_b4_plan_task_v1(row_to_close.mid,'contact',null,row_to_close.why);
  perform app_private.crm_b4_plan_task_v1(row_to_close.mid,'launched',null,row_to_close.why);
  perform app_private.crm_b4_plan_task_v1(row_to_close.mid,'follow_up',null,row_to_close.why);
  delete from app_private.crm_b4_permit_v1 where mid=row_to_close.mid;
  insert into app_private.crm_b4_history_v1(mid,rev,actor,step,reason)values(row_to_close.mid,new_rev,auth.uid(),'withdraw',row_to_close.why);
 end loop;
end$$;
revoke all on function app_private.crm_b4_reconcile_v1(boolean) from public,anon,authenticated,service_role;

create function app_private.crm_b4_agenda_v1(p_request jsonb) returns jsonb language plpgsql
security definer set search_path='' set timezone='America/Caracas' as $$
declare data jsonb; admin_scope boolean:=(p_request->>'scope'='admin'); enriched jsonb;
begin
 if admin_scope is null then return null;end if;
 if p_request->>'op' is distinct from 'list' or not app_private.crm_b4_on_v1() then return null;end if;
 data:=app_private.daily_tasks_api_v1(p_request);
 if jsonb_typeof(data->'tasks') is distinct from 'array' then return null;end if;
 perform app_private.crm_b4_reconcile_v1(admin_scope);
 data:=app_private.daily_tasks_api_v1(p_request);
 select coalesce(jsonb_agg(case when l.task is null then x else x||jsonb_build_object('playStep',l.step) end
   ||case when admin_scope or m.id is null or not l.live or x->>'status'<>'open' then '{}'::jsonb else jsonb_build_object('outreach',
    jsonb_build_object('play',m.play_id,'member',l.member,'step',l.step)) end order by pos),'[]'::jsonb)
 into enriched from jsonb_array_elements(data->'tasks') with ordinality e(x,pos)
 left join app_private.crm_b4_link_v1 l on l.task=(x->>'id')::uuid
 left join public.crm_play_members m on m.id=l.member and m.advisor_id_snapshot=auth.uid();
 return jsonb_set(data,'{tasks}',enriched);
end$$;
create function public.crm_b4_agenda_v1(p_request jsonb) returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_b4_agenda_v1(p_request)';
revoke all on function public.crm_b4_agenda_v1(jsonb),app_private.crm_b4_agenda_v1(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.crm_b4_agenda_v1(jsonb),app_private.crm_b4_agenda_v1(jsonb) to authenticated;
