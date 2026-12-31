-- B6: persist the established ownership, preferences, task and evidence checks.
-- Install only after B3, B4, B5 and activate.sql. No writes to CRM or task history.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_member_brand_v1(mid bigint) returns text
language sql stable security invoker set search_path='' as $$
 select case when gp.play_id is null and not (coalesce(j.rules_snapshot,'{}'::jsonb) ? 'b6') then 'vivo'
   when j.rules_snapshot->'b6'='true'::jsonb and j.rules_snapshot->>'b6_brand'=gp.brand then gp.brand end
 from public.crm_play_members m join public.crm_plays j on m.play_id=j.id
 left join app_private.crm_b6_play_v1 gp on gp.play_id=j.id
 where m.id=mid
$$;
create function app_private.crm_b6_message_v1(p_play bigint) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce((select jsonb_build_object('brand',gp.brand,'groupMessage',g->>'message')
 from app_private.crm_b6_play_v1 gp join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on h.id=b.draft and h.version=b.revision
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'=gp.kind
 where gp.play_id=p_play and gp.kind in ('benefit','contact')),'{}'::jsonb)
$$;
revoke all on function app_private.crm_b6_member_brand_v1(bigint),app_private.crm_b6_message_v1(bigint)
 from public,anon,authenticated,service_role;

-- Surgical substitutions only. Replacing the definition in place preserves the existing ACL.
do $install$
declare change record; def text;
begin
 for change in select * from (values
  ('app_private.crm_preference_members_v1(bigint,bigint[],text,text,text)'::regprocedure,
   $a$p_brand='vivo' and p_channel$a$,$b$p_brand=app_private.crm_b6_member_brand_v1(m.id) and (not exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=j.id) or (p_channel='whatsapp' and exists(select from app_private.crm_b6_switch_v1 where enabled))) and p_channel$b$,1),
  ('app_private.crm_preference_list_v1(bigint[])'::regprocedure,
   $a$from app_private.crm_preference_members_v1(null,p_members,'whatsapp','campaign','vivo') mid$a$,$b$from unnest(array['vivo','muerdeme']) brands(code)
    cross join lateral app_private.crm_preference_members_v1(null,p_members,'whatsapp','campaign',brands.code) mid$b$,1),
  ('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)'::regprocedure,
   $a$channel_name,'campaign','vivo'$a$,$b$channel_name,'campaign',app_private.crm_b6_member_brand_v1(p_play_member_id)$b$,1),
  ('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)'::regprocedure,
   $a$member_row.client_id,'vivo','instagram'$a$,$b$member_row.client_id,app_private.crm_b6_member_brand_v1(p_play_member_id),'instagram'$b$,1),
  ('app_private.crm_b4_plan_task_v1(bigint,text,date,text)'::regprocedure,
   $a$'vivo'$a$,$b$app_private.crm_b6_member_brand_v1(mid_in)$b$,2),
  ('app_private.crm_b4_status_v1(bigint[])'::regprocedure,
   $a$crm_campaign_state_v1(c.id,'vivo','whatsapp')$a$,$b$crm_campaign_state_v1(c.id,app_private.crm_b6_member_brand_v1(m.id),'whatsapp')$b$,1),
  ('app_private.crm_b4_reconcile_v1(boolean)'::regprocedure,
   $a$crm_campaign_state_v1(c.id,'vivo','whatsapp')$a$,$b$crm_campaign_state_v1(c.id,app_private.crm_b6_member_brand_v1(m.id),'whatsapp')$b$,1),
  ('app_private.crm_b4_task_guard_v1()'::regprocedure,
   $a$crm_campaign_state_v1(c.id,'vivo','whatsapp')$a$,$b$crm_campaign_state_v1(c.id,app_private.crm_b6_member_brand_v1(m.id),'whatsapp')$b$,1),
  ('app_private.crm_b4_status_v1(bigint[])'::regprocedure,
   $a$or not s.can_play$a$,$b$or (exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=j.id) and not exists(select from app_private.crm_b6_switch_v1 where enabled)) or not s.can_play$b$,1),
  ('app_private.crm_b4_status_v1(bigint[])'::regprocedure,
   $a$else jsonb_build_object('member',mid,'version',rev$a$,$b$else (case when w.closed or j.status<>'active' or j.starts_at>statement_timestamp() or j.ends_at<=statement_timestamp() then '{}'::jsonb else app_private.crm_b6_message_v1(j.id) end) || jsonb_build_object('member',mid,'version',rev$b$,1),
  ('app_private.crm_b4_record_v1(bigint,integer,text,date,text)'::regprocedure,
   $a$'vivo'$a$,$b$app_private.crm_b6_member_brand_v1(p_member)$b$,2),
  ('app_private.crm_b4_record_v1(bigint,integer,text,date,text)'::regprocedure,
   $a$,'other');$a$,$b$,case when exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=m.play_id) then 'whatsapp' else 'other' end);$b$,7),
  ('app_private.crm_b4_can_open_v1(bigint,bigint,integer,text)'::regprocedure,
   $a$'vivo'$a$,$b$app_private.crm_b6_member_brand_v1(p_member)$b$,1),
  ('app_private.crm_b4_plan_v1(jsonb)'::regprocedure,
   $a$(target is null or j.id=target) and j.status='active'$a$,$b$(target is null or j.id=target) and j.status='active' and not exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=j.id)$b$,1),
  ('app_private.crm_b4_agenda_v1(jsonb)'::regprocedure,
   $a$else x||jsonb_build_object('playStep',l.step) end$a$,$b$else x||jsonb_build_object('playStep',l.step)
    ||coalesce((select jsonb_build_object('playBrand',gp.brand) from public.crm_play_members mm
      join app_private.crm_b6_play_v1 gp on gp.play_id=mm.play_id where mm.id=l.member),'{}'::jsonb) end$b$,1),
  ('app_private.crm_b4_agenda_v1(jsonb)'::regprocedure,
   $a$admin_scope or m.id is null$a$,$b$admin_scope or m.id is null or (exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=m.play_id) and not exists(select from app_private.crm_b6_switch_v1 where enabled))$b$,1),
  ('app_private.crm_b4_statistics_v1(bigint)'::regprocedure,
   $a$declare result jsonb;$a$,$b$declare result jsonb; play_brand text:=coalesce((select brand from app_private.crm_b6_play_v1 where play_id=p_play_id),'vivo');$b$,1),
  ('app_private.crm_b4_statistics_v1(bigint)'::regprocedure,
   $a$='vivo'$a$,$b$=play_brand$b$,2),
  ('app_private.crm_b4_statistics_v1(bigint)'::regprocedure,
   $a$<>'vivo'$a$,$b$<>play_brand$b$,2)
 ) as edits(fn,anchor,replacement,expected) loop
   select pg_get_functiondef(oid) into def from pg_proc where oid=change.fn and proowner=current_user::regrole;
   if def is null or cardinality(string_to_array(def,change.anchor))<>change.expected+1 then
     raise exception 'Contrato de origen inesperado en % (%)',change.fn,change.anchor; end if;
   execute replace(def,change.anchor,change.replacement);
 end loop;
end $install$;
commit;
