-- Versioned launch evidence: delivery only corroborates a proposal; it earns no extra points.
-- Existing captures and immutable monthly snapshots retain their original formula.
create or replace function app_private.award_executor_summarize_v4(p_execution jsonb,p_timely_days integer)
returns jsonb language sql immutable set search_path='' as $$
  with members as materialized (
    select x->>'advisor_id' as advisor_id,(x->>'play_id')::bigint as play_id,
      (x->>'client_id')::bigint as client_id,coalesce((x->>'excluded')::boolean,false) as excluded,
      coalesce((x->>'launch_accredited')::boolean,false) as launched,
      coalesce((x->>'direct_proposal')::boolean,false) as direct,
      coalesce((x->>'launch_timely')::boolean,false) as timely,
      coalesce((x->>'launch_timing_unknown')::boolean,false) as timing_unknown
    from jsonb_array_elements(p_execution->'evidence') x
  ), counts as (
    select advisor_id,play_id,count(*) filter(where not excluded) as assigned,
      count(*) filter(where not excluded and launched) as launched,
      count(*) filter(where not excluded and launched and direct) as direct_launches,
      count(*) filter(where not excluded and launched and not direct) as inferred_launches,
      count(*) filter(where not excluded and launched and timely) as timely_launches,
      count(*) filter(where not excluded and launched and timing_unknown) as timing_unknown
    from members group by advisor_id,play_id
  ), volume as (
    select advisor_id,count(distinct client_id) filter(where not excluded and launched) as proposal_clients
    from members group by advisor_id
  )
  select p_execution || jsonb_build_object('launch_metrics_version','executor-launch-summary-v1',
    'launch_timeliness_days',p_timely_days,
    'launch_counts',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('advisor_name',
      (select r->>'advisor_name' from jsonb_array_elements(p_execution->'counts') r
        where r->>'advisor_id'=c.advisor_id and (r->>'play_id')::bigint=c.play_id limit 1))
      order by c.advisor_id,c.play_id) from counts c),'[]'::jsonb),
    'launch_volume',coalesce((select jsonb_agg(v order by advisor_id) from volume v),'[]'::jsonb));
$$;
revoke all on function app_private.award_executor_summarize_v4(jsonb,integer) from public,anon,authenticated;

create or replace function app_private.award_executor_capture_v4(p_month date,p_full boolean default false,p_timely_days integer default 7)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb; v_start timestamptz; v_end timestamptz;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Solo el administrador.' using errcode='42501'; end if;
  if p_timely_days is null or p_timely_days not between 1 and 31 then raise exception 'Plazo de oportunidad inválido.'; end if;
  v_result:=app_private.award_executor_capture_v3(p_month,true);
  v_start:=p_month::timestamp at time zone 'America/Caracas';
  v_end:=(p_month+interval '1 month')::timestamp at time zone 'America/Caracas';
  with base as materialized (
    select x,m.id,m.client_id,greatest(p.activated_at,m.created_at) as available_at,p.ends_at
    from jsonb_array_elements(v_result->'evidence') x
    join public.crm_play_members m on m.id=(x->>'member_id')::bigint
    join public.crm_plays p on p.id=m.play_id
  ), events as (
    select e.play_member_id,min(e.created_at) as first_launch
    from public.crm_play_member_events e join base b on b.id=e.play_member_id
    where e.event_type::text='launched' and coalesce(e.note,'') not ilike '%inferid%'
      and e.created_at>=v_start and e.created_at<v_end group by e.play_member_id
  ), deliveries as (
    select r.play_member_id,min(r.redeemed_at) as first_delivery,
      min(coalesce(r.reserved_at,r.created_at)) as first_reservation
    from public.crm_play_redemptions r join base b on b.id=r.play_member_id
    join public.orders o on o.id=r.order_id
    join public.order_items i on i.id=r.order_item_id and i.product_id=r.product_id and i.qty>0
      and (i.crm_play_member_id=r.play_member_id or i.crm_play_member_id is null)
    where r.status='redeemed' and o.status::text='delivered' and o.client_id=b.client_id
      and r.redeemed_at>=v_start and r.redeemed_at<v_end group by r.play_member_id
  ), classified as (
    select b.*,e.first_launch,d.first_reservation,
      least(b.available_at+make_interval(days=>p_timely_days),b.ends_at) as deadline,
      e.first_launch is not null or d.first_delivery is not null as accredited,
      coalesce((e.first_launch>=b.available_at and e.first_launch<=least(b.available_at+make_interval(days=>p_timely_days),b.ends_at))
        or (d.first_delivery>=b.available_at and d.first_delivery<=least(b.available_at+make_interval(days=>p_timely_days),b.ends_at))
        or (d.first_reservation>=b.available_at and d.first_reservation<=least(b.available_at+make_interval(days=>p_timely_days),b.ends_at)),false) as timely
    from base b left join events e on e.play_member_id=b.id left join deliveries d on d.play_member_id=b.id
  )
  select v_result||jsonb_build_object('evidence',coalesce(jsonb_agg(x||jsonb_build_object(
    'launch_available_at',available_at,'launch_deadline_at',deadline,'first_direct_launch_at',first_launch,
    'first_confirmed_reservation_at',first_reservation,'launch_accredited',accredited,
    'launch_timely',timely,'launch_timing_unknown',accredited and first_launch is null and not timely)
    order by x->>'advisor_id',x->>'client_name',id),'[]'::jsonb)) into v_result from classified;
  v_result:=app_private.award_executor_summarize_v4(v_result,p_timely_days);
  return case when p_full then v_result else v_result-'evidence' end;
end; $$;
revoke all on function app_private.award_executor_capture_v4(date,boolean,integer) from public,anon,authenticated;

create or replace function public.admin_award_evaluation_preview_v4(p_month date,p_advisor uuid default null,p_category text default null,p_offset integer default 0,p_timely_days integer default 7)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_facts jsonb; v_execution jsonb;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Solo el administrador.' using errcode='42501'; end if;
  if p_offset is null or p_offset<0 or p_offset>100000 or (p_advisor is null)<>(p_category is null)
    or (p_category is not null and p_category not in ('executor','alchemist','influential','strategic')) then raise exception 'Detalle inválido.'; end if;
  if p_category='executor' then
    v_facts:=app_private.award_facts_capture_v2(p_month);
    v_execution:=app_private.award_executor_capture_v4(p_month,true,p_timely_days);
    v_facts:=v_facts||jsonb_build_object('evidence_total',(select count(*) from jsonb_array_elements(v_execution->'evidence') x where x->>'advisor_id'=p_advisor::text),
      'executor_evidence',coalesce((select jsonb_agg(x) from(select x from jsonb_array_elements(v_execution->'evidence') x where x->>'advisor_id'=p_advisor::text order by x->>'client_name',x->>'member_id' limit 50 offset p_offset) q),'[]'::jsonb));
  else
    v_facts:=app_private.award_facts_capture_v2(p_month,p_advisor,p_category,p_offset,false);
    v_execution:=app_private.award_executor_capture_v4(p_month,false,p_timely_days);
  end if;
  return v_facts||jsonb_build_object('execution',v_execution-'evidence');
end; $$;
revoke all on function public.admin_award_evaluation_preview_v4(date,uuid,text,integer,integer) from public,anon;
grant execute on function public.admin_award_evaluation_preview_v4(date,uuid,text,integer,integer) to authenticated;

-- Extend preparation without weakening the existing authorization, idempotency or immutable-history guards.
do $$
declare v_definition text; v_anchor text;
begin
  v_definition:=pg_get_functiondef('public.admin_award_prepare_v2(date,jsonb,uuid)'::regprocedure);
  if strpos(v_definition,'''legacy-v1'',''balanced-volume-v1''')=0
    or strpos(v_definition,'app_private.award_executor_capture_v3(p_month,true)')=0
    or strpos(v_definition,'or exists(select 1 from jsonb_array_elements(v_input#>''{execution,plays}'')')=0 then
    raise exception 'La función de cierre cambió; revisa la migración antes de aplicarla.';
  end if;
  v_definition:=replace(v_definition,'''legacy-v1'',''balanced-volume-v1''','''legacy-v1'',''balanced-volume-v1'',''launch-coverage-v1''');
  v_anchor:='  if p_month=date ''2026-09-01''';
  if strpos(v_definition,v_anchor)=0 then raise exception 'No se encontró la validación de cierre.'; end if;
  v_definition:=replace(v_definition,v_anchor,$guard$
  if p_rules ? 'executorLaunchCoverageTargetPct' and (jsonb_typeof(p_rules->'executorLaunchCoverageTargetPct') is distinct from 'number'
    or (p_rules->>'executorLaunchCoverageTargetPct')::numeric not between 1 and 100) then raise exception 'Referencia de cobertura inválida.'; end if;
  if exists(select 1 from jsonb_each(p_rules) r where r.key in ('executorLaunchVolumeReference','executorTimelinessDays')
    and (jsonb_typeof(r.value) is distinct from 'number' or r.value::text!~'^[0-9]+$'
      or r.value::text::numeric not between 1 and case when r.key='executorTimelinessDays' then 31 else 1000 end)) then raise exception 'Referencia de lanzamiento inválida.'; end if;
  if p_rules->>'executorFormula'='launch-coverage-v1' and p_rules->>'executorEvidenceMode'='recorded' then
    raise exception 'La fórmula de lanzamientos requiere registros respaldados.';
  end if;
$guard$||v_anchor);
  v_definition:=replace(v_definition,'app_private.award_executor_capture_v3(p_month,true)',
    'case when p_rules->>''executorFormula''=''launch-coverage-v1'' then app_private.award_executor_capture_v4(p_month,true,coalesce((p_rules->>''executorTimelinessDays'')::integer,7)) else app_private.award_executor_capture_v3(p_month,true) end');
  v_definition:=replace(v_definition,'or exists(select 1 from jsonb_array_elements(v_input#>''{execution,plays}'')',
    'or (coalesce(p_rules->>''executorFormula'',''legacy-v1'')<>''launch-coverage-v1'' and exists(select 1 from jsonb_array_elements(v_input#>''{execution,plays}'')');
  v_definition:=replace(v_definition,'? (p->>''id''))) then','? (p->>''id'')))) then');
  v_definition:=replace(v_definition,'Completa las metas de entrega de todas las campañas antes de guardar con Ejecutor incluido.',
    'Revisa las campañas y las referencias de la fórmula elegida antes de guardar con Ejecutor incluido.');
  execute v_definition;
end; $$;
notify pgrst,'reload schema';
