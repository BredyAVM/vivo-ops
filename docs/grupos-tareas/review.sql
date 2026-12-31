-- B6: compare the saved B5 cut against the live predicates. No assignments or CRM writes.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_review_v1(p_id uuid,p_version integer)
returns jsonb language plpgsql security definer set search_path='' as $review$
declare h app_private.crm_group_history_v1%rowtype; c app_private.crm_group_cuts_v1%rowtype;
 brand text; result jsonb; candidates jsonb;
begin
 if auth.uid() is null or not exists (
   select from public.profiles p join public.user_roles r on p.id=r.user_id
   where p.is_active and p.id=auth.uid() and r.role='admin'
 ) then raise exception 'Se requiere Administración' using errcode='42501'; end if;
 if not exists(select from app_private.crm_group_switch_v1 where enabled)
   or not exists(select from app_private.crm_preference_switch_v1 where enabled)
   or not exists(select from app_private.crm_b4_switch_v1 where enabled)
   or not exists(select from app_private.daily_tasks_enabled_v1 where enabled)
   then raise exception 'Revisión no disponible' using errcode='42501'; end if;
 -- Same anchor as B5 save/preview. No concurrent revision while the checks run.
 perform from app_private.crm_group_history_v1 where id=p_id and version=1 for share;
 select * into h from app_private.crm_group_history_v1 where id=p_id order by version desc limit 1;
 if not found or h.version is distinct from p_version or h.op<>'save' or h.plan is null
   then raise exception 'Guarda y vuelve a abrir el reparto' using errcode='P6001'; end if;
 select * into strict c from app_private.crm_group_cuts_v1 where cut_id=h.cut_id;
 brand:=c.source#>>'{definition,brand}';
 if brand is null or brand not in ('vivo','muerdeme') or c.source#>>'{definition,kind}'='anniversary'
   or (c.source->>'ends_at')::timestamptz<=statement_timestamp()
   then raise exception 'Revisa marca y vigencia' using errcode='P6002'; end if;
 perform app_private.crm_group_check_v1(c.audience,h.excluded,h.plan,h.original,h.assignments);
 -- Do not recruit extra candidates or move anyone to a different group on review.
 candidates:=app_private.crm_group_candidates_v1(c.source->'rules_snapshot',
   (c.source->>'starts_at')::timestamptz,(c.source->>'ends_at')::timestamptz,
   (c.source->>'metric_window')::integer,c.source->>'overlap_policy',
   array(select value::bigint from jsonb_array_elements_text(c.source->'compatible_play_ids')));
 if exists(
   select from jsonb_array_elements(h.assignments) a
   left join jsonb_array_elements(c.audience) x on x->>'clientId'=a->>'clientId'
   left join jsonb_array_elements(candidates) y on y->>'clientId'=a->>'clientId'
   left join public.clients f on f.id=(x->>'clientId')::bigint
   where y is null or x is distinct from y or f.is_active is not true
     or f.primary_advisor_id is distinct from (x->>'advisorId')::uuid
     or f.advisor_assignment_updated_at is null or f.advisor_assignment_updated_at>=c.generated_at
     or not app_private.crm_preference_candidate_v1(f.id,brand,c.generated_at)
 ) then raise exception 'Cambiaron los elegibles, su ficha o su asesor' using errcode='P6003'; end if;
 -- Never return identifiers of customers, advisors, or the seed through this RPC.
 with final as (
   select a->>'groupId' gid,count(*) n from jsonb_array_elements(h.assignments) a group by 1
 )
 select jsonb_object_agg(g->>'id',coalesce(f.n,0)) into result
 from jsonb_array_elements(h.plan->'groups') g left join final f on f.gid=g->>'id';
 return jsonb_build_object('id',h.id,'version',h.version,'brand',brand,'counts',result);
end $review$;
create function public.crm_b6_review_v1(p_id uuid,p_version integer)
returns jsonb language sql security invoker set search_path=''
as 'select app_private.crm_b6_review_v1(p_id,p_version)';
revoke all on function public.crm_b6_review_v1(uuid,integer),app_private.crm_b6_review_v1(uuid,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_review_v1(uuid,integer),app_private.crm_b6_review_v1(uuid,integer)
 to authenticated;
commit;
