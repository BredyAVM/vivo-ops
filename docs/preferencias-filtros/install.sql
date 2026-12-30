-- JUG-01 B3. Apply once, after B5 and preferencias/install.sql, before enabling B3.
-- One transaction. No initial writes, grants, triggers, member changes or campaign launch.
begin;
set local lock_timeout='2s';

create function app_private.crm_preference_filters_on_v1()
returns boolean language sql stable security invoker set search_path='' as $$
  -- The first activation persists even when editing is subsequently switched off.
  select exists(select from app_private.crm_preference_switch_v1)
$$;
revoke all on function app_private.crm_preference_filters_on_v1() from public, anon, authenticated, service_role;

-- Only the current promotional channel. A missing decision from the state function
-- is not equivalent to the explicit default returned for an untouched client.
create function app_private.crm_preference_candidate_v1(cid bigint, brand text, cut_at timestamptz)
returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce((select s.can_play and
       (cut_at is null or s.changed_at is null or s.changed_at < cut_at)
    from app_private.crm_campaign_state_v1(cid,brand,'whatsapp') s),false)
$$;
revoke all on function app_private.crm_preference_candidate_v1(bigint,text,timestamptz)
  from public, anon, authenticated, service_role;

-- Change only the private B5 preview/save routine. Keep the same owner, ACL,
-- seed, quotas, audit history and manual exclusions. A historical GET is immutable.
do $install$
declare
  api regprocedure:='app_private.crm_play_group_draft_v1(jsonb)'::regprocedure;
  def text:=pg_get_functiondef(api);
  preview_anchor text:='data:=app_private.crm_group_candidates_v1(rules,begins,ends,purchase_window,overlap_mode,compatible);';
  save_anchor text:='perform app_private.crm_group_check_v1(cut.audience,rec.excluded,rec.plan,rec.original,rec.assignments);';
begin
  if (select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') from pg_proc
      where oid=api and prosecdef and proowner=current_user::regrole)
        is distinct from 'd2f106daf69ddede880f1031a16138604bfce7aad50d4f7579e6eb0eab052f5e'
      or strpos(def,preview_anchor)=0 or strpos(def,save_anchor)=0 then
    raise exception 'B3: verificar propietario y versión del borrador de grupos';
  end if;
  perform c.advisor_assignment_updated_at from public.clients c limit 0;
  def:=replace(def,preview_anchor,preview_anchor||$patch$
    if app_private.crm_preference_filters_on_v1() then
      select coalesce(jsonb_agg(a order by pos),'[]'::jsonb) into data
      from jsonb_array_elements(data) with ordinality as audience(a,pos)
      where app_private.crm_preference_candidate_v1((a->>'clientId')::bigint,
        coalesce(p_request#>>'{definition,brand}','vivo'),null);
    end if;$patch$);
  def:=replace(def,save_anchor,save_anchor||$patch$
    if app_private.crm_preference_filters_on_v1() then
      -- Preference writes take FOR UPDATE on the client. Lock first, then
      -- read the latest decision in a new statement under READ COMMITTED.
      perform 1 from public.clients c join jsonb_array_elements(cut.audience) a
        on c.id=(a->>'clientId')::bigint
      where (a->>'clientId') not in (select value from jsonb_array_elements_text(rec.excluded))
      order by c.id for share of c;
      if exists (
        select from jsonb_array_elements(cut.audience) a
        left join public.clients c on c.id=(a->>'clientId')::bigint
        where (a->>'clientId') not in (select value from jsonb_array_elements_text(rec.excluded))
          and (c.is_active is not true or c.primary_advisor_id is distinct from (a->>'advisorId')::uuid
            or c.advisor_assignment_updated_at >= cut.generated_at
            or not app_private.crm_preference_candidate_v1(c.id,
              coalesce(cut.source#>>'{definition,brand}','vivo'),cut.generated_at))
      ) then
        raise exception 'Cambió la ficha o el asesor. Vuelve a probar los filtros.' using errcode='P3001';
      end if;
    end if;$patch$);
  execute def;
end $install$;
commit;
