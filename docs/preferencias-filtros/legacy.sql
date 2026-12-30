-- JUG-01 B3. After preferencias-filtros/install.sql, before first enable.
-- Current classic CRM is VIVO. Future cross-brand publication must use an
-- authoritative campaign brand instead of inferring one from the client.
-- No direct insert/update policy, entitlement, redemption or notification changes.
begin;
set local lock_timeout='2s';
do $install$
declare
  patch record;
  def text;
  token_anchor constant text:=$anchor$result := jsonb_build_object('token',token,'clients',decisions,$anchor$;
begin
  perform app_private.crm_preference_filters_on_v1();
  perform c.id,m.eligible_at,m.created_at from public.clients c
    join public.crm_play_members m on m.client_id=c.id limit 0;
  -- Reuse the canonical security-definer functions with their current ACL,
  -- filters, transactions and audit. Abort the whole patch on contract drift.
  for patch in select * from (values
    ('public.crm_rebuild_play_members_v1(bigint)'::regprocedure,
      'and metric.purchase_count >= minimum_purchases',
      $body$and (not (select app_private.crm_preference_filters_on_v1())
           or app_private.crm_preference_candidate_v1(metric.client_id,'vivo',null))
    $body$),
    ('public.crm_search_manual_play_clients_v1(bigint,text,integer)'::regprocedure,
      'client.is_active',
      $body$(not (select app_private.crm_preference_filters_on_v1())
          or app_private.crm_preference_candidate_v1(client.id,'vivo',null))
    and $body$),
    ('public.crm_add_manual_play_member_v1(bigint,bigint,uuid,text)'::regprocedure,
      'advisor_id := coalesce(p_advisor_id, client_row.primary_advisor_id);',
      $body$-- The original entry point has already locked this client FOR UPDATE.
  if app_private.crm_preference_filters_on_v1()
    and not app_private.crm_preference_candidate_v1(client_row.id,'vivo',amended_at) then
    raise exception 'La ficha no admite esta inclusión. Revisa las preferencias.' using errcode='P3001';
  end if;
  $body$),
    ('public.crm_confirm_play_v1(bigint)'::regprocedure,
      'active_rate := public.get_active_exchange_rate();',
      $body$if app_private.crm_preference_filters_on_v1() then
    perform 1 from public.clients c join public.crm_play_members m on m.client_id=c.id
      where m.play_id=p_play_id and m.workflow_status<>'removed' order by c.id for share of c;
    if exists (select from public.crm_play_members m
      where m.play_id=p_play_id and m.workflow_status<>'removed'
        and not app_private.crm_preference_candidate_v1(m.client_id,'vivo',least(m.eligible_at,m.created_at))) then
      raise exception 'Cambiaron las preferencias. Vuelve a probar los filtros.' using errcode='P3001';
    end if;
  end if;
  $body$),
    ('public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure,
      'with candidate_rows as (select value from jsonb_array_elements(candidates)),',
      $body$if app_private.crm_preference_filters_on_v1() then
    if p_apply then
      -- Existing revisions lock members first. Never wait for a competing manual
      -- addition which has already locked a client and needs a member lock.
      perform 1 from public.clients c join jsonb_array_elements(candidates) a
        on c.id=(a->>'client_id')::bigint where not exists (
          select from public.crm_play_members m where m.play_id=p_play_id
            and m.client_id=c.id and m.workflow_status<>'removed')
      order by c.id for share of c nowait;
    end if;
    -- Filter additions only. A changed preference does not delete an
    -- existing selection or repurpose the original removal logic.
    select coalesce(jsonb_agg(a order by pos),'[]'::jsonb) into candidates
    from jsonb_array_elements(candidates) with ordinality as batch(a,pos)
    where exists (select from public.crm_play_members m where m.play_id=p_play_id
      and m.client_id=(a->>'client_id')::bigint and m.workflow_status<>'removed')
      or app_private.crm_preference_candidate_v1((a->>'client_id')::bigint,'vivo',null);
  end if;
  $body$),
    ('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)'::regprocedure,
      $anchor$if normalized_action in ('clear_launch','clear_response','clear_contact') then$anchor$,
      $body$-- Guard only new outreach. Response, refusal, correction, redemption
  -- evidence and previously promised service remain on the original path.
  if normalized_action in ('contact','launched','follow_up','later')
    and app_private.crm_preference_filters_on_v1() then
    perform 1 from public.clients where id=member_row.client_id for share nowait;
    -- Manual follow-up records "other" or no channel. Keep that exact value,
    -- but require all promotional channels to be available when unspecified.
    if exists (select from unnest(
        case when normalized_channel is null or normalized_channel='other'
          then array['whatsapp','call','in_person'] else array[normalized_channel] end
      ) channel_name where app_private.crm_preference_check_v1(member_row.client_id,p_play_member_id,
        channel_name,'campaign','vivo') is not true)
      or ((normalized_channel is null or normalized_channel='other') and not exists (
        select from app_private.crm_campaign_state_v1(member_row.client_id,'vivo','instagram') s
        where s.can_play and (s.changed_at is null or s.changed_at<least(member_row.eligible_at,member_row.created_at))
      )) then
      raise exception 'Esta gestión no está disponible. Actualiza la ficha.' using errcode='P3001';
    end if;
  end if;
  $body$)
  ) as changes(fn,anchor,addition) loop
    select pg_get_functiondef(oid) into def from pg_proc
     where oid=patch.fn and prosecdef and proowner=current_user::regrole
       and prolang=(select oid from pg_language where lanname='plpgsql');
    if def is null or strpos(def,'app_private.crm_preference_filters_on_v1')<>0
      or cardinality(string_to_array(def,patch.anchor))<>2 then
      raise exception 'B3: verificar versión, permisos o instalación previa de %',patch.fn;
    end if;
    if patch.fn='public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure then
      if cardinality(string_to_array(def,token_anchor))<>2 then
        raise exception 'B3: verificar token de revisión de audiencia';
      end if;
      -- A refusal followed by a reversal can produce the very same list.
      -- Bind the existing preview token to the new participants' timestamps.
      def:=replace(def,token_anchor,$body$if app_private.crm_preference_filters_on_v1() then
    select pg_catalog.md5(token || coalesce(jsonb_agg(jsonb_build_array(c.id,c.advisor_assignment_updated_at,s.changed_at)
      order by c.id),'[]'::jsonb)::text) into token
    from jsonb_array_elements(decisions) d join public.clients c on c.id=(d->>'client_id')::bigint
    cross join lateral app_private.crm_campaign_state_v1(c.id,'vivo','whatsapp') s
    where d->>'action'='add';
  end if;
  $body$ || token_anchor);
    end if;
    execute replace(def,patch.anchor,patch.addition || patch.anchor);
  end loop;
end $install$;
commit;
