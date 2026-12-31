-- Local candidate. Only the already-authorized B4 status reader receives the offer type.
begin;
set local lock_timeout='2s';
do $check$
declare def text;
begin
 select trim(both E' \r\n' from replace(prosrc,chr(13),'')) into strict def from pg_proc
 where oid='app_private.crm_b6_message_v1(bigint)'::regprocedure;
 if def not in (replace($prior$select coalesce((select jsonb_build_object('brand',gp.brand,'groupMessage',g->>'message')
 from app_private.crm_b6_play_v1 gp join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on h.id=b.draft and h.version=b.revision
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'=gp.kind
 where gp.play_id=p_play and gp.kind in ('benefit','contact')),'{}'::jsonb)$prior$,chr(13),''),replace($next$select coalesce((select jsonb_build_object('brand',gp.brand,'groupMessage',g->>'message')
 || case
   when gp.kind <> 'benefit' or not exists(select 1 from app_private.crm_b6_switch_v1 where enabled and scoped_enabled)
     or g->'benefits' is distinct from '[]'::jsonb then '{}'::jsonb
   when gp.brand='vivo' and not (g ? 'menuOffer') and g#>>'{cheque,kind}' in ('new_client','reconnect')
     and g->'cheque'=jsonb_build_object('kind',g#>>'{cheque,kind}','version',1,'valueCents',400,'minimumCents',1500)
     then jsonb_build_object('offer',g#>>'{cheque,kind}')
   when gp.brand='muerdeme' and not (g ? 'cheque') and g#>>'{menuOffer,arm}' in ('A','B')
     and g#>>'{menuOffer,weekStartsOn}' ~ '^2027-01-(07|14|21|28)$'
     then jsonb_build_object('offer',case g#>>'{menuOffer,arm}' when 'A' then 'double' else 'fries_drink' end)
   else '{}'::jsonb end
 from app_private.crm_b6_play_v1 gp join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on h.id=b.draft and h.version=b.revision
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'=gp.kind
 where gp.play_id=p_play and gp.kind in ('benefit','contact')),'{}'::jsonb)$next$,chr(13),''))
 then raise exception 'Unexpected private message function'; end if;
end $check$;
create or replace function app_private.crm_b6_message_v1(p_play bigint) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce((select jsonb_build_object('brand',gp.brand,'groupMessage',g->>'message')
 || case
   when gp.kind <> 'benefit' or not exists(select 1 from app_private.crm_b6_switch_v1 where enabled and scoped_enabled)
     or g->'benefits' is distinct from '[]'::jsonb then '{}'::jsonb
   when gp.brand='vivo' and not (g ? 'menuOffer') and g#>>'{cheque,kind}' in ('new_client','reconnect')
     and g->'cheque'=jsonb_build_object('kind',g#>>'{cheque,kind}','version',1,'valueCents',400,'minimumCents',1500)
     then jsonb_build_object('offer',g#>>'{cheque,kind}')
   when gp.brand='muerdeme' and not (g ? 'cheque') and g#>>'{menuOffer,arm}' in ('A','B')
     and g#>>'{menuOffer,weekStartsOn}' ~ '^2027-01-(07|14|21|28)$'
     then jsonb_build_object('offer',case g#>>'{menuOffer,arm}' when 'A' then 'double' else 'fries_drink' end)
   else '{}'::jsonb end
 from app_private.crm_b6_play_v1 gp join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on h.id=b.draft and h.version=b.revision
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'=gp.kind
 where gp.play_id=p_play and gp.kind in ('benefit','contact')),'{}'::jsonb)
$$;
revoke all on function app_private.crm_b6_message_v1(bigint) from public,anon,authenticated,service_role;
commit;
