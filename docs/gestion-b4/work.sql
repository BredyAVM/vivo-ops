-- Only the linked advisor sees steps. No cohort, control, preference or customer payload.
create function app_private.crm_b4_status_v1(p_members bigint[]) returns jsonb
language plpgsql volatile security definer set search_path='' set timezone='America/Caracas' as $$
begin
 if cardinality(p_members) is null or cardinality(p_members)>250 or not app_private.crm_b4_on_v1()
   or not exists(select from public.profiles p join public.user_roles r on r.user_id=p.id
     where p.id=auth.uid() and p.is_active and r.role='advisor') then return null;end if;
 return (select coalesce(jsonb_agg(case when w.advisor<>auth.uid()
    or not c.is_active or c.primary_advisor_id is distinct from w.advisor
    or (c.advisor_assignment_updated_at<=least(m.eligible_at,m.created_at)) is not true
    or not s.can_play or s.changed_at>=least(m.eligible_at,m.created_at) then
     jsonb_build_object('member',mid,'version',1,'contactOnly',false,'initialDone',false,'allowFollow',false,
       'response',null,'closed',true,'suggested',null,'day',null)
    else jsonb_build_object('member',mid,'version',rev,'contactOnly',contact_only,
 'initialDone',finished,'allowFollow',allow_follow,'response',response,'closed',w.closed,
 'suggested',case when allow_follow and finished and not w.closed and suggest_days is not null
  and m.play_launched_at::date+suggest_days>=current_date
  and (app_private.crm_b4_until_v1(j.starts_at,j.ends_at) is null or (m.play_launched_at::date+suggest_days)::timestamptz<app_private.crm_b4_until_v1(j.starts_at,j.ends_at))
  then m.play_launched_at::date+suggest_days end,
 'day',(select t.planned from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 t on t.id=l.task
 where l.member=w.mid and l.live and l.step='follow_up' and t.status='open')) end),'[]'::jsonb)
 from app_private.crm_b4_work_v1 w join public.crm_play_members m on w.mid=m.id
 join public.crm_plays j on j.id=m.play_id join public.clients c on c.id=m.client_id
 cross join lateral app_private.crm_campaign_state_v1(c.id,'vivo','whatsapp') s
 where w.mid=any(p_members) and m.advisor_id_snapshot=auth.uid());
end$$;

create function app_private.crm_b4_record_v1(p_member bigint,p_version int,p_step text,p_day date,p_reason text)
returns jsonb language plpgsql security definer set search_path='' set timezone='America/Caracas' as $$
declare w app_private.crm_b4_work_v1%rowtype; t app_private.daily_tasks_v1%rowtype;
 m public.crm_play_members%rowtype; due timestamptz; complete_step text; correction text; previous_day date;
 refused constant jsonb:='{"ok":false}';
begin
 if auth.uid() is null or p_step is null or p_version is null or not app_private.crm_b4_on_v1() then return refused;end if;
 perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
  where p.id=auth.uid() and p.is_active and r.role='advisor' for share of p,r;
 if not found then return refused;end if;
 select * into m from public.crm_play_members where id=p_member for update;
 if not found or m.advisor_id_snapshot is distinct from auth.uid() then return refused;end if;
 perform 1 from public.clients where id=m.client_id and primary_advisor_id=auth.uid() and is_active for share nowait;
 if not found then return refused;end if;
 select * into w from app_private.crm_b4_work_v1 where mid=p_member and advisor=auth.uid() for update;
 if not found or w.closed or w.rev<>p_version then return refused;end if;
 perform 1 from public.crm_plays j where j.id=m.play_id and j.status='active' and
  (j.starts_at is null or j.starts_at<=clock_timestamp()) and (app_private.crm_b4_until_v1(j.starts_at,j.ends_at) is null or clock_timestamp()<app_private.crm_b4_until_v1(j.starts_at,j.ends_at)) for share nowait;
 if not found or app_private.crm_preference_check_v1(m.client_id,p_member,'whatsapp','campaign','vivo') is not true
  or exists(select from public.crm_play_redemptions d where d.play_member_id=m.id and d.status in ('reserved','redeemed')) then return refused; end if;
 if p_day is not null then
   due:=greatest(p_day::timestamptz,clock_timestamp()+interval '1 second');
   if p_day not between current_date and current_date+365 or due::date<>p_day or not exists(select from public.crm_plays
     where id=m.play_id and (app_private.crm_b4_until_v1(starts_at,ends_at) is null or due<app_private.crm_b4_until_v1(starts_at,ends_at))) then return refused;end if;
 end if;
 if p_step in ('responded','clear_response') then
   if not w.sent or p_day is not null or w.response is not null then return refused;end if;
   if p_step='responded' then
     if m.responded_at is not null or p_reason is not null then return refused;end if;
   elsif m.responded_at is null or p_reason is null or char_length(btrim(p_reason)) not between 3 and 160
     or p_reason ~* '([[:cntrl:]]|@|://|www\.|wa\.me|([0-9][ .()+-]*){7})' then return refused;end if;
 elsif p_step in ('clear_contact','clear_launch') then
   if p_day is not null or not w.sent or w.response is not null or
      p_reason is null or char_length(btrim(p_reason)) not between 3 and 160 or
      p_reason ~* '([[:cntrl:]]|@|://|www\.|wa\.me|([0-9][ .()+-]*){7})'
      or (p_step='clear_launch') is distinct from (w.finished and not w.contact_only) then return refused;end if;
   correction:=case when w.contact_only then 'contact' else 'launched' end;
 elsif p_reason is not null then return refused;
 elsif p_step in ('contact','launched') then
   if p_day is not null or w.finished or (p_step='contact' and (w.sent or m.contacted_at is not null))
     or (p_step='launched' and (not w.sent or w.contact_only or m.play_launched_at is not null)) then return refused;end if;
 elsif not w.finished or (not w.allow_follow and (p_day is not null or p_step in ('date','done'))) or w.contact_only or m.play_launched_at is null
  or p_step not in ('silent','interested','date','later','declined','unavailable','done')
  or (p_step='date' and p_day is null) or (p_step in ('declined','unavailable','done') and p_day is not null) then return refused;
 end if;
 insert into app_private.crm_b4_permit_v1(mid) values(p_member);
 if p_step in ('responded','clear_response') then
   perform public.crm_record_play_member_action_v3(p_member,p_step,btrim(p_reason),null,'other');
 elsif correction is not null then
   perform public.crm_record_play_member_action_v3(p_member,p_step,btrim(p_reason),null,'other');
   if w.finished then
     select d.planned into strict previous_day from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 d on d.id=l.task
      where l.member=w.mid and l.live and l.step=correction and d.status='done' for update of d nowait;
     -- B1 permits one completion per id. Supersede the mistaken completion with a linked replacement.
     perform app_private.crm_b4_plan_task_v1(w.mid,correction,null,'correction');
     perform app_private.crm_b4_plan_task_v1(w.mid,correction,previous_day,'replacement');
   end if;
   w.finished:=false; w.sent:=p_step='clear_launch';
 elsif p_step in ('contact','launched') then
   perform public.crm_record_play_member_action_v3(p_member,p_step,null,null,'other');
   w.sent:=true; w.finished:=w.contact_only or p_step='launched';
   if w.finished then complete_step:=p_step;end if;
 elsif p_step='done' then
   complete_step:='follow_up'; w.closed:=true;
   update public.crm_play_members set next_follow_up_at=null,
    workflow_status=case when workflow_status='follow_up_scheduled' then 'contacted' else workflow_status end
    where id=p_member;
 elsif p_step in ('declined','unavailable') then
   perform public.crm_record_play_member_action_v3(p_member,case when p_step='declined' then 'not_interested' else 'closed' end,null,null,'other');
   w.response:=p_step;w.closed:=true;
   perform app_private.crm_b4_plan_task_v1(w.mid,'follow_up',null,case when p_step='declined' then 'Sin interés' else 'No podrá utilizarlo' end);
 else
   if p_step='interested' and w.response is distinct from 'interested' then
      perform public.crm_record_play_member_action_v3(p_member,'accepted',null,null,'other');end if;
   if p_day is not null then
     perform public.crm_record_play_member_action_v3(p_member,'follow_up',null,due,'other');
   elsif p_step='later' then
     perform public.crm_record_play_member_action_v3(p_member,'later',null,null,'other');
   elsif m.next_follow_up_at is not null then
     update public.crm_play_members set next_follow_up_at=null,
       workflow_status=case when p_step='interested' then 'accepted' else 'contacted' end where id=p_member;
   end if;
   perform app_private.crm_b4_plan_task_v1(w.mid,'follow_up',p_day,'Respuesta actualizada');
   w.response:=p_step;
 end if;
 if complete_step is not null then
   select d.* into strict t from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 d on d.id=l.task
    where l.member=p_member and l.step=complete_step and l.live and d.advisor=auth.uid() and d.brand='vivo' and d.status='open' for update of d nowait;
   if (app_private.daily_tasks_api_v1(jsonb_build_object('op','complete','requestId',gen_random_uuid(),
      'id',t.id,'version',t.version))->>'ok') is distinct from 'true' then raise exception 'incomplete';end if;
 end if;
 update app_private.crm_b4_work_v1 set rev=rev+1,sent=w.sent,finished=w.finished,closed=w.closed,response=w.response where mid=p_member;
 insert into app_private.crm_b4_history_v1(mid,rev,actor,step,planned,reason) values(p_member,p_version+1,auth.uid(),p_step,p_day,p_reason);
 delete from app_private.crm_b4_permit_v1 where mid=p_member;
 return jsonb_build_object('ok',true,'client_id',m.client_id);
exception when lock_not_available or no_data_found then return refused;
end$$;

create function public.crm_b4_status_v1(p_members bigint[]) returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_b4_status_v1(p_members)';
create function public.crm_b4_record_v1(p_member bigint,p_version int,p_step text,p_day date,p_reason text) returns jsonb
language sql volatile security invoker set search_path=''
as 'select app_private.crm_b4_record_v1(p_member,p_version,p_step,p_day,p_reason)';
revoke all on function public.crm_b4_status_v1(bigint[]),app_private.crm_b4_status_v1(bigint[]),
 public.crm_b4_record_v1(bigint,int,text,date,text),app_private.crm_b4_record_v1(bigint,int,text,date,text)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_b4_status_v1(bigint[]),app_private.crm_b4_status_v1(bigint[]),
 public.crm_b4_record_v1(bigint,int,text,date,text),app_private.crm_b4_record_v1(bigint,int,text,date,text) to authenticated;

-- A fresh B3 preference alone cannot authorize an old copy/open button.
create function app_private.crm_b4_can_open_v1(p_client bigint,p_member bigint,p_version integer,p_step text)
returns boolean language plpgsql security definer set search_path='' as $check$
declare w app_private.crm_b4_work_v1%rowtype;
begin
 if auth.uid() is null or app_private.crm_preference_check_v1(p_client,p_member,'whatsapp','campaign','vivo') is not true
 then return false;end if;
 select * into w from app_private.crm_b4_work_v1 where mid=p_member;
 if not found then return p_version is null;end if;
 return coalesce(app_private.crm_b4_on_v1() and w.advisor=auth.uid() and w.rev=p_version
   and not w.closed and not w.finished and ((p_step='contact' and not w.sent) or
    (p_step='launched' and w.sent and not w.contact_only))
   and exists(select from public.crm_play_members m join public.crm_plays j on j.id=m.play_id
    where m.id=p_member and m.play_launched_at is null and (m.contacted_at is not null)=w.sent
      and coalesce(app_private.crm_b4_until_v1(j.starts_at,j.ends_at),'infinity')>statement_timestamp())
   and not exists(select from public.crm_play_redemptions where play_member_id=p_member and status in ('reserved','redeemed')),false);
end $check$;
create function public.crm_b4_can_open_v1(p_client bigint,p_member bigint,p_version integer,p_step text)
returns boolean language sql volatile security invoker set search_path=''
as 'select app_private.crm_b4_can_open_v1(p_client,p_member,p_version,p_step)';
revoke all on function public.crm_b4_can_open_v1(bigint,bigint,int,text),app_private.crm_b4_can_open_v1(bigint,bigint,int,text)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_b4_can_open_v1(bigint,bigint,int,text),app_private.crm_b4_can_open_v1(bigint,bigint,int,text) to authenticated;
