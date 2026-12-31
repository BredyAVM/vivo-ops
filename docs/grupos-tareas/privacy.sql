-- No public membership for controls. Keep exclusions even during application rollback.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_held_v1(cid bigint,from_day timestamptz,to_day timestamptz,only_control boolean)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists (
   select from app_private.crm_b6_batch_v1 b
   join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
   join app_private.crm_group_cuts_v1 c using(cut_id)
   join lateral jsonb_array_elements(h.assignments) a on (a->>'clientId')::bigint=cid
   join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=a->>'groupId'
   where (not only_control or g->>'kind'='control')
     and (c.source->>'ends_at')::timestamptz>coalesce(from_day,statement_timestamp())
     and (c.source->>'starts_at')::timestamptz<coalesce(to_day,'infinity'::timestamptz)
 )
$$;
revoke all on function app_private.crm_b6_held_v1(bigint,timestamptz,timestamptz,boolean) from public,anon,authenticated,service_role;

-- Serialize drafts and legacy admissions for the same people, in customer order.
create function app_private.crm_b6_batch_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare item record;
begin
 for item in
   select (a->>'clientId')::bigint cid,g->>'kind' treatment,
     (c.source->>'starts_at')::timestamptz start_at,(c.source->>'ends_at')::timestamptz stop_at
   from app_private.crm_group_history_v1 h join app_private.crm_group_cuts_v1 c using(cut_id)
   cross join lateral jsonb_array_elements(h.assignments) a
   join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=a->>'groupId'
   where h.id=new.draft and h.version=new.revision order by 1
 loop
   perform pg_advisory_xact_lock(hashtextextended('b6-member-'||item.cid,0));
   if app_private.crm_b6_held_v1(item.cid,item.start_at,item.stop_at,false)
      or (item.treatment='control' and exists (
        select from public.crm_play_members m join public.crm_plays j on j.id=m.play_id
        where m.client_id=item.cid and j.status in ('draft','frozen','active','paused')
          and m.workflow_status<>'removed' and coalesce(j.starts_at,'-infinity')<item.stop_at
          and coalesce(j.ends_at,'infinity')>item.start_at)) then
     raise exception 'Hay participaciones simultáneas. Revisa la lista.' using errcode='P6003';
   end if;
 end loop;
 return new;
end$$;
revoke all on function app_private.crm_b6_batch_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_batch_guard before insert on app_private.crm_b6_batch_v1
 for each row execute function app_private.crm_b6_batch_guard_v1();

create function app_private.crm_b6_member_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare binding app_private.crm_b6_play_v1%rowtype; j public.crm_plays%rowtype;
begin
 if tg_op<>'INSERT' and exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=old.play_id) then
   if tg_op='DELETE' or (old.play_id,old.client_id,old.advisor_id_snapshot) is distinct from
       (new.play_id,new.client_id,new.advisor_id_snapshot) then
     raise exception 'La distribución está cerrada.' using errcode='42501'; end if;
   return new;
 end if;
 if tg_op='DELETE' then return old; end if;
 if tg_op='UPDATE' and (old.play_id,old.client_id) is not distinct from (new.play_id,new.client_id)
    and old.workflow_status<>'removed' then return new; end if;
 select * into j from public.crm_plays where id=new.play_id;
 select * into binding from app_private.crm_b6_play_v1 gp where gp.play_id=new.play_id;
 if found then
   if tg_op<>'INSERT' or not exists(select from app_private.crm_b6_queue_v1(binding.draft) q
       where q.group_key=binding.group_key and q.client=new.client_id and q.advisor=new.advisor_id_snapshot
         and q.brand=binding.brand and q.step=case when binding.kind='contact' then 'contact' else 'launched' end)
     then raise exception 'La distribución está cerrada.' using errcode='42501'; end if;
 elsif coalesce(j.rules_snapshot,'{}'::jsonb) ? 'b6' then
   raise exception 'Revisa la distribución.' using errcode='42501';
 else
   perform pg_advisory_xact_lock(hashtextextended('b6-member-'||new.client_id,0));
   if app_private.crm_b6_held_v1(new.client_id,j.starts_at,j.ends_at,true)
     then raise exception 'La ficha no está disponible para esta gestión.' using errcode='P3001'; end if;
 end if;
 return new;
end$$;
revoke all on function app_private.crm_b6_member_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_member_guard before insert or delete or update of play_id,client_id,advisor_id_snapshot,workflow_status
 on public.crm_play_members for each row execute function app_private.crm_b6_member_guard_v1();

-- Cover already populated classical drafts whose dates are edited after the draw.
create function app_private.crm_b6_window_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare person bigint;
begin
 if new.status not in ('draft','active','frozen','paused')
    or (old.starts_at,old.ends_at,old.status) is not distinct from (new.starts_at,new.ends_at,new.status)
    or not exists(select from app_private.crm_b6_batch_v1) then return new; end if;
 if exists(select from app_private.crm_b6_play_v1 gp where gp.play_id=new.id) then
   if (old.starts_at,old.ends_at) is distinct from (new.starts_at,new.ends_at)
      then raise exception 'El período de la distribución está cerrado.' using errcode='42501'; end if;
   return new;
 end if;
 for person in select client_id from public.crm_play_members where play_id=new.id and workflow_status<>'removed' order by 1 loop
   perform pg_advisory_xact_lock(hashtextextended('b6-member-'||person,0));
   if app_private.crm_b6_held_v1(person,new.starts_at,new.ends_at,true)
     then raise exception 'Revisa el alcance de la audiencia.' using errcode='P3001';end if;
 end loop;
 return new;
end$$;
revoke all on function app_private.crm_b6_window_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_window_guard before update of starts_at,ends_at,status on public.crm_plays
 for each row execute function app_private.crm_b6_window_guard_v1();

-- Test the requested window, never an unbounded blacklist of earlier or later offers.
create function app_private.crm_b6_candidate_v1(cid bigint,p_play bigint,cut_at timestamptz)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select from public.crm_plays j left join app_private.crm_b6_play_v1 gp on gp.play_id=j.id
   where j.id=p_play and app_private.crm_preference_candidate_v1(cid,coalesce(gp.brand,'vivo'),cut_at)
   and not app_private.crm_b6_held_v1(cid,j.starts_at,j.ends_at,true))
$$;
revoke all on function app_private.crm_b6_candidate_v1(bigint,bigint,timestamptz) from public,anon,authenticated,service_role;
do $install$
declare def text; item record;
begin
 for item in select * from (values
   ('public.crm_rebuild_play_members_v1(bigint)'::regprocedure,
     $a$app_private.crm_preference_candidate_v1(metric.client_id,'vivo',$a$,$b$app_private.crm_b6_candidate_v1(metric.client_id,p_play_id,$b$),
   ('public.crm_search_manual_play_clients_v1(bigint,text,integer)'::regprocedure,
     $a$app_private.crm_preference_candidate_v1(client.id,'vivo',$a$,$b$app_private.crm_b6_candidate_v1(client.id,p_play_id,$b$),
   ('public.crm_add_manual_play_member_v1(bigint,bigint,uuid,text)'::regprocedure,
     $a$app_private.crm_preference_candidate_v1(client_row.id,'vivo',$a$,$b$app_private.crm_b6_candidate_v1(client_row.id,p_play_id,$b$),
   ('public.crm_confirm_play_v1(bigint)'::regprocedure,
     $a$app_private.crm_preference_candidate_v1(m.client_id,'vivo',$a$,$b$app_private.crm_b6_candidate_v1(m.client_id,p_play_id,$b$),
   ('public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure,
     $a$app_private.crm_preference_candidate_v1((a->>'client_id')::bigint,'vivo',$a$,$b$app_private.crm_b6_candidate_v1((a->>'client_id')::bigint,p_play_id,$b$),
   ('app_private.crm_play_group_draft_v1(jsonb)'::regprocedure,
    $a$where app_private.crm_preference_candidate_v1((a->>'clientId')::bigint,$a$,
    $b$where not app_private.crm_b6_held_v1((a->>'clientId')::bigint,begins,ends,true)
      and app_private.crm_preference_candidate_v1((a->>'clientId')::bigint,$b$),
   ('app_private.crm_play_group_draft_v1(jsonb)'::regprocedure,
    $a$or not app_private.crm_preference_candidate_v1(c.id,$a$,
    $b$or app_private.crm_b6_held_v1(c.id,(cut.source->>'starts_at')::timestamptz,(cut.source->>'ends_at')::timestamptz,true)
      or not app_private.crm_preference_candidate_v1(c.id,$b$)
 ) as methods(fn,anchor,replacement) loop
   select pg_get_functiondef(oid) into def from pg_proc where proowner=current_user::regrole and prosecdef and oid=item.fn;
   if def is null or cardinality(string_to_array(def,item.anchor))<>2 then raise exception 'Verifica origen de %',item.fn;end if;
   execute replace(def,item.anchor,item.replacement);
 end loop;
end $install$;
commit;
