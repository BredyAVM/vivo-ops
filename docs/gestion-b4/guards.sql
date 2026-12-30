-- Protect direct completion via B1, including older tabs. No hooks on orders, redemptions or clients.
create function app_private.crm_b4_task_guard_v1() returns trigger language plpgsql security definer
 set search_path='' set timezone='America/Caracas' as $$
declare l app_private.crm_b4_link_v1%rowtype; new_rev integer; valid_move boolean;
begin
 select * into l from app_private.crm_b4_link_v1 where task=old.id;
 if not found then return new;end if;
 if exists(select from app_private.crm_b4_permit_v1 where mid=l.member and tx=txid_current()) then return new;end if;
 if new.status='done' or old.status<>'open' or not l.live or not app_private.crm_b4_on_v1()
    or not exists(select from public.profiles p join public.user_roles r on p.id=r.user_id
      where p.id=auth.uid() and p.is_active and r.role='admin') then
   raise exception 'La tarea requiere confirmación en Jugadas.' using errcode='23514';
 end if;
 perform 1 from public.crm_play_members m join public.crm_plays j on j.id=m.play_id
  where m.id=l.member and (new.status='withdrawn' or
    (j.status='active' and (app_private.crm_b4_until_v1(j.starts_at,j.ends_at) is null or new.planned::timestamptz<app_private.crm_b4_until_v1(j.starts_at,j.ends_at))
      and (app_private.crm_b4_until_v1(j.starts_at,j.ends_at) is null or statement_timestamp()<app_private.crm_b4_until_v1(j.starts_at,j.ends_at)) and m.benefit_status='available'))
  for update of m nowait;
 if not found then raise exception 'Out of window' using errcode='23514';end if;
 perform 1 from public.crm_play_members m join public.clients c on c.id=m.client_id
   join public.crm_plays j on j.id=m.play_id
   join public.profiles p on p.id=old.advisor and p.is_active
   join public.user_roles u on u.user_id=p.id and u.role='advisor'
   where m.id=l.member for share of c,j,p,u nowait;
 valid_move:=found and exists(
   select from public.crm_play_members m join public.clients c on c.id=m.client_id
   join public.crm_plays j on j.id=m.play_id
   cross join lateral app_private.crm_campaign_state_v1(c.id,'vivo','whatsapp') s
   where m.id=l.member and c.is_active and c.primary_advisor_id=old.advisor and m.advisor_id_snapshot=old.advisor
     and c.advisor_assignment_updated_at<=least(m.eligible_at,m.created_at)
     and s.can_play and (s.changed_at is null or s.changed_at<least(m.eligible_at,m.created_at))
     and j.status='active' and m.benefit_status='available'
     and m.workflow_status in ('pending','contacted','follow_up_scheduled','responded','accepted','unreachable')
     and not exists(select from public.crm_play_redemptions r where r.play_member_id=m.id and r.status in ('reserved','redeemed'))
     and not exists(select from public.crm_play_no_apply_requests n where n.play_member_id=m.id and n.status in ('pending','approved')));
 if new.status<>'withdrawn' and not valid_move then raise exception 'Assignment changed' using errcode='23514';end if;
 update app_private.crm_b4_work_v1 set rev=rev+1, closed=(new.status='withdrawn')
  where mid=l.member and not closed returning rev into new_rev;
 if not found then raise exception 'Agenda changed' using errcode='23514';end if;
 if new.status='withdrawn' then update app_private.crm_b4_link_v1 set live=false where task=l.task;end if;
 if valid_move and l.step='follow_up' then
  update public.crm_play_members set
   next_follow_up_at=case when new.status='open' then greatest(new.planned::timestamptz,clock_timestamp()+interval '1 second') end,
   workflow_status=case when new.status='open' then 'follow_up_scheduled' else 'contacted' end
   where id=l.member and workflow_status='follow_up_scheduled' and benefit_status='available';
 end if;
 insert into app_private.crm_b4_history_v1(mid,rev,actor,step,planned,reason)
   values(l.member,new_rev,auth.uid(),case when new.status='withdrawn' then 'withdraw' else 'move' end,new.planned,new.reason);
 return new;
end$$;
revoke all on function app_private.crm_b4_task_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b4_task_guard before update on app_private.daily_tasks_v1
 for each row execute function app_private.crm_b4_task_guard_v1();

-- Insert only after the canonical row lock. Preserve both installed bodies (including B3).
-- Once linked, even if disabled, never let a legacy tab credit a copy/open or mutate the ledger.
do $guard$
declare patch record; body text; extra text:=$extra$
  if exists(select from app_private.crm_b4_work_v1 where mid=p_play_member_id)
    and not exists(select from app_private.crm_b4_permit_v1 where mid=p_play_member_id and tx=txid_current()) then
    raise exception 'Actualiza la agenda antes de gestionar.' using errcode='42501';
  end if;
$extra$;
begin
 for patch in select * from (values
  ('public.crm_record_play_member_action_v1(bigint,text,text,timestamptz,text)'::regprocedure,'for update of member_row;'),
  ('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)'::regprocedure,'for update;')
 ) as items(fn,anchor) loop
   select pg_get_functiondef(oid) into body from pg_proc where oid=patch.fn and prosecdef and proowner=current_user::regrole
     and prolang=(select oid from pg_language where lanname='plpgsql');
   if body is null or encode(sha256(convert_to(body,'utf8')),'hex') not in ('f1520483ff5eea2cdf5f4b1bea2f0e8706adee0e79609aaf1dda5344c335fae4','95f8803c6c66c0316174101e4b36e445566eefd3c4eada1e22f91313f8aa1ee4')
      or array_length(string_to_array(body,patch.anchor),1)<>2 or strpos(body,'crm_b4_permit_v1')>0 then
     raise exception 'Unexpected installed CRM function %',patch.fn;end if;
   execute replace(body,patch.anchor,patch.anchor||extra);
 end loop;
end $guard$;
commit;
