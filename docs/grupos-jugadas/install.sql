-- JUG-01/B5 · staged, additive and OFF. Install once; no replay of CRM migrations.
begin;
set local lock_timeout = '2s';
do $preflight$
begin
  if not has_schema_privilege('service_role','app_private','USAGE')
    or exists(select from pg_proc where proname='crm_play_group_draft_v1' and pronamespace='public'::regnamespace)
    or (select encode(sha256(convert_to(regexp_replace(prosrc,'[[:space:]]','','g'),'UTF8')),'hex')
        from pg_proc where oid=to_regprocedure('app_private.crm_play_has_overlap_conflict_v1(bigint,bigint)'))
       is distinct from '2b271b2b1af3031658ad5ce0bd9c9e2be666bc6e572588735be6b3522976ba99'
    or (select encode(sha256(convert_to(regexp_replace(prosrc,'[[:space:]]','','g'),'UTF8')),'hex')
        from pg_proc where oid=to_regprocedure('app_private.crm_revision_candidates_v1(bigint,jsonb)'))
       is distinct from '8bee4cc2d2c4a99fe1c2a7f75417ccfac23842a777293e04ef60c778dd50e891' then
    raise exception 'B5: verificar rol, API o diferencias de la consulta canónica antes de instalar';
  end if;
  perform c.id,c.full_name,p.full_name,p.is_active,r.role from public.clients c
    join public.profiles p on p.id=c.primary_advisor_id join public.user_roles r on r.user_id=p.id
    where r.role in ('admin','advisor') limit 0;
  perform m.client_id, m.workflow_status, p.overlap_policy, p.starts_at, p.ends_at, p.status
    from public.crm_play_members m join public.crm_plays p on p.id=m.play_id limit 0;
end $preflight$;

-- One cut per preview. Save records a revision, never a live member or an entitlement.
-- The owner alone can enable. Row lock protects OFF against already running calls.
create table app_private.crm_group_switch_v1 (enabled boolean primary key check(enabled));
create table app_private.crm_group_cuts_v1 (
  cut_id uuid primary key default gen_random_uuid(),
  generated_at timestamptz not null default statement_timestamp(),
  source jsonb not null,
  audience jsonb not null check(jsonb_typeof(audience)='array')
);
create table app_private.crm_group_history_v1 (
  id uuid not null,
  version integer not null check(version>0),
  primary key(id,version),
  cut_id uuid not null references app_private.crm_group_cuts_v1,
  seed uuid not null,
  actor_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  op text not null check(op in ('preview','save')),
  excluded jsonb not null,
  plan jsonb,
  original jsonb not null,
  assignments jsonb not null
);
alter table app_private.crm_group_switch_v1 enable row level security;
alter table app_private.crm_group_cuts_v1 enable row level security;
alter table app_private.crm_group_history_v1 enable row level security;
revoke all on app_private.crm_group_switch_v1,app_private.crm_group_cuts_v1,app_private.crm_group_history_v1
  from public,anon,authenticated,service_role;

-- Static read-only projection of 20261012165813 + 20261209202508 + 20261210135737.
-- No persisted play is needed. Instead of the overlap compatibility join by play id
-- use the selected ids with the very same date, state and bilateral policy checks.
create function app_private.crm_group_candidates_v1(
  p_rules jsonb, p_start timestamptz, p_end timestamptz, p_window integer,
  p_overlap text, p_compatible bigint[]
) returns jsonb language plpgsql security invoker set search_path='' as $candidates$
declare
  generated_at timestamptz := statement_timestamp();
  rules jsonb;
  excluded_ids jsonb;
  included_advisor_ids jsonb;
  advisor_filter_enabled boolean;
  minimum_purchases integer;
  maximum_purchases integer;
  minimum_revenue numeric;
  minimum_days integer;
  maximum_days integer;
  first_from date;
  first_to date;
  last_from date;
  last_to date;
  anniversary_month integer;
  anniversary_mode text;
  last_gift_from date;
  last_gift_to date;
  include_never_gifted boolean;
  fulfillment_filter text;
  candidate_rows jsonb;
begin
  rules := coalesce(p_rules, '{}'::jsonb);
  if pg_catalog.jsonb_typeof(rules) <> 'object' then raise exception 'Las condiciones no son válidas'; end if;
  perform app_private.crm_offer_rest_bounds_v1(rules, p_start);
  excluded_ids := case
    when pg_catalog.jsonb_typeof(rules -> 'excluded_client_ids') = 'array'
      then rules -> 'excluded_client_ids'
    else '[]'::jsonb
  end;
  advisor_filter_enabled := rules ? 'included_advisor_ids';
  included_advisor_ids := case
    when pg_catalog.jsonb_typeof(rules -> 'included_advisor_ids') = 'array'
      then rules -> 'included_advisor_ids'
    else '[]'::jsonb
  end;
  minimum_purchases := greatest(0, coalesce((rules ->> 'min_purchase_count')::integer, 0));
  maximum_purchases := nullif(rules ->> 'max_purchase_count', '')::integer;
  minimum_revenue := greatest(0, coalesce((rules ->> 'min_net_revenue_usd')::numeric, 0));
  minimum_days := nullif(rules ->> 'min_days_since_purchase', '')::integer;
  maximum_days := nullif(rules ->> 'max_days_since_purchase', '')::integer;
  first_from := nullif(rules ->> 'first_purchase_from', '')::date;
  first_to := nullif(rules ->> 'first_purchase_to', '')::date;
  last_from := nullif(rules ->> 'last_purchase_from', '')::date;
  last_to := nullif(rules ->> 'last_purchase_to', '')::date;
  anniversary_month := nullif(rules ->> 'anniversary_month', '')::integer;
  anniversary_mode := coalesce(
    nullif(rules ->> 'anniversary_mode', ''),
    case when anniversary_month is null then 'any' else 'include' end
  );
  last_gift_from := nullif(rules ->> 'last_gift_from', '')::date;
  last_gift_to := nullif(rules ->> 'last_gift_to', '')::date;
  include_never_gifted := coalesce((rules ->> 'include_never_gifted')::boolean, true);
  fulfillment_filter := coalesce(nullif(rules ->> 'fulfillment', ''), 'any');

  if maximum_purchases is not null and maximum_purchases < minimum_purchases then
    raise exception 'Maximum purchases cannot be below minimum purchases'
      using errcode = '22023';
  end if;

  if maximum_days is not null and minimum_days is not null and maximum_days < minimum_days then
    raise exception 'Maximum inactive days cannot be below minimum inactive days'
      using errcode = '22023';
  end if;

  if first_from is not null and first_to is not null and first_to < first_from then
    raise exception 'First purchase date range is invalid'
      using errcode = '22023';
  end if;

  if last_from is not null and last_to is not null and last_to < last_from then
    raise exception 'Last purchase date range is invalid'
      using errcode = '22023';
  end if;

  if last_gift_from is not null and last_gift_to is not null and last_gift_to < last_gift_from then
    raise exception 'Last gift date range is invalid'
      using errcode = '22023';
  end if;

  if anniversary_month is not null and anniversary_month not between 1 and 12 then
    raise exception 'Anniversary month must be between 1 and 12'
      using errcode = '22023';
  end if;

  if anniversary_mode not in ('any', 'include', 'exclude') then
    raise exception 'Unsupported anniversary filter mode'
      using errcode = '22023';
  end if;

  if anniversary_mode <> 'any' and anniversary_month is null then
    raise exception 'An anniversary month is required for this filter'
      using errcode = '22023';
  end if;

  if fulfillment_filter not in ('any', 'pickup', 'delivery') then
    raise exception 'Unsupported fulfillment filter'
      using errcode = '22023';
  end if;

  perform app_private.crm_purchased_product_ids_v1(rules);
  with product_matches as materialized (select * from app_private.crm_clients_with_products_v1(rules,generated_at))
  select coalesce(jsonb_agg(jsonb_build_object(
    'clientId',metric.client_id,'advisorId',client_row.primary_advisor_id,
    'segment',case when metric.purchase_count=1 then 'Primera compra'
      when metric.purchase_count>1 then 'Recurrente' else 'Sin compras' end
  ) order by metric.client_id),'[]'::jsonb) into candidate_rows
  from public.crm_client_metrics_v1(p_window, generated_at) metric
  join public.clients client_row on client_row.id = metric.client_id
  join public.profiles advisor_profile on advisor_profile.id = client_row.primary_advisor_id
  left join product_matches on product_matches.client_id=metric.client_id
  where client_row.is_active
    and advisor_profile.is_active
    and exists (
      select 1
      from public.user_roles role_row
      where role_row.user_id = client_row.primary_advisor_id
        and role_row.role = 'advisor'
    )
    and (
      not advisor_filter_enabled
      or exists (
        select 1
        from pg_catalog.jsonb_array_elements_text(included_advisor_ids) included_advisor(value)
        where included_advisor.value = client_row.primary_advisor_id::text
      )
    )
    and (rules->>'exclude_previous_month_gifts' is distinct from 'true'
      or not app_private.crm_received_gift_last_month_v1(metric.client_id,p_start))
    and not app_private.crm_had_excluded_offer_v1(metric.client_id,p_start,rules)
    and (cardinality(app_private.crm_purchased_product_ids_v1(rules))=0 or product_matches.client_id is not null)
    and metric.purchase_count >= minimum_purchases
    and (maximum_purchases is null or metric.purchase_count <= maximum_purchases)
    and metric.net_revenue_usd >= minimum_revenue
    and (minimum_days is null or metric.days_since_last_purchase >= minimum_days)
    and (maximum_days is null or metric.days_since_last_purchase <= maximum_days)
    and (first_from is null or metric.first_purchase_on >= first_from)
    and (first_to is null or metric.first_purchase_on <= first_to)
    and (last_from is null or metric.last_purchase_on >= last_from)
    and (last_to is null or metric.last_purchase_on <= last_to)
    and (
      anniversary_mode = 'any'
      or (
        anniversary_mode = 'include'
        and extract(month from metric.first_purchase_on)::integer = anniversary_month
      )
      or (
        anniversary_mode = 'exclude'
        and extract(month from metric.first_purchase_on)::integer <> anniversary_month
      )
    )
    and (
      (
        metric.last_gift_on is null
        and include_never_gifted
      )
      or (
        metric.last_gift_on is not null
        and (last_gift_from is null or metric.last_gift_on >= last_gift_from)
        and (last_gift_to is null or metric.last_gift_on <= last_gift_to)
      )
    )
    and (
      fulfillment_filter = 'any'
      or (fulfillment_filter = 'pickup' and metric.used_pickup)
      or (fulfillment_filter = 'delivery' and metric.used_delivery)
    )
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements_text(excluded_ids) excluded(value)
      where excluded.value ~ '^[0-9]+$'
        and excluded.value::bigint = metric.client_id
    )
    and not exists (
      select from public.crm_play_members m join public.crm_plays other on other.id=m.play_id
      where m.client_id=metric.client_id and m.workflow_status<>'removed'
        and other.status in ('frozen','active','paused')
        and p_start < coalesce(other.ends_at,'infinity'::timestamptz)
        and coalesce(other.starts_at,'-infinity'::timestamptz) < p_end
        and (p_overlap='exclusive' or other.overlap_policy='exclusive' or not (other.id=any(p_compatible)))
    );
  return candidate_rows;
end;
$candidates$;
revoke all on function app_private.crm_group_candidates_v1(jsonb,timestamptz,timestamptz,integer,text,bigint[])
  from public,anon,authenticated,service_role;

-- The Next server computes the seeded draw. Reject inconsistent or stale sets at rest.
create function app_private.crm_group_check_v1(
  audience jsonb, excluded jsonb, plan jsonb, original jsonb, assignments jsonb
) returns void language plpgsql security invoker set search_path='' as $check$
declare
  final_ids jsonb;
  mode text:=plan->>'mode';
  groupset jsonb:=plan->'groups';
  needed int;
  proposal jsonb;
  result_map jsonb;
  pair jsonb;
  l text;
  r text;
begin
  if jsonb_typeof(excluded) is distinct from 'array'
    or exists (select from jsonb_array_elements(excluded) e where jsonb_typeof(e)<>'number' or e::text !~ '^[1-9][0-9]*$')
    or jsonb_array_length(excluded)<>(select count(distinct e) from jsonb_array_elements(excluded) e)
    or jsonb_typeof(original) is distinct from 'array' or jsonb_typeof(assignments) is distinct from 'array'
  then raise exception 'Revisa la lista y las exclusiones'; end if;
  select coalesce(jsonb_object_agg(a->>'clientId',true),'{}') into final_ids
    from jsonb_array_elements(audience) a
    where (a->>'clientId') not in (select value from jsonb_array_elements_text(excluded));
  select count(*) into needed from jsonb_object_keys(final_ids);
  if plan is null then
    if original<>'[]' or assignments<>'[]' then raise exception 'Falta el diseño'; end if;
    return;
  end if;
  if needed=0 or mode is null or mode not in ('count','percent')
    or jsonb_typeof(groupset) is distinct from 'array' or jsonb_array_length(groupset)=0
    or jsonb_typeof(plan->'swaps') is distinct from 'array'
    or exists(select from jsonb_array_elements(groupset) g where
      jsonb_typeof(g->'id') is distinct from 'string' or btrim(g->>'id')=''
      or coalesce(g->>'kind','') not in ('control','contact','benefit')
      or jsonb_typeof(g->'value') is distinct from 'number'
      or (g->>'value')::numeric < 0
      or (g->>'value')::numeric <> round((g->>'value')::numeric,case when mode='count' then 0 else 2 end))
    or jsonb_array_length(groupset)<>(select count(distinct g->>'id') from jsonb_array_elements(groupset) g)
    or (select sum((g->>'value')::numeric) from jsonb_array_elements(groupset) g)
       <> (case when mode='count' then needed else 100 end)
  then raise exception 'Revisa las modalidades y cuotas'; end if;
  foreach proposal in array array[original,assignments] loop
    if jsonb_array_length(proposal)<>needed
      or (select count(distinct a->>'clientId') from jsonb_array_elements(proposal) a)<>needed
      or exists(select from jsonb_array_elements(proposal) a where
        jsonb_typeof(a->'clientId') is distinct from 'number'
        or not (final_ids ? (a->>'clientId'))
        or jsonb_typeof(a->'groupId') is distinct from 'string'
        or (a->>'groupId') not in (select g->>'id' from jsonb_array_elements(groupset) g))
    then raise exception 'Cada elegible debe pertenecer a un único grupo'; end if;
  end loop;
  if exists(
    with shares as (
      select g->>'id' as gid, (g->>'value')::numeric *
        case when mode='percent' then needed::numeric/100 else 1 end as portion
      from jsonb_array_elements(groupset) g
    ), quotas as (
      select gid, floor(portion) + (row_number() over(order by portion-floor(portion) desc,gid collate "C")
        <= needed-sum(floor(portion)) over())::integer as target from shares
    ), actual as (
      select a->>'groupId' as gid,count(*) as amount from jsonb_array_elements(original) a group by 1
    ) select from quotas q left join actual using(gid) where coalesce(amount,0)<>target
  ) then raise exception 'El reparto no coincide con las cuotas'; end if;

  select jsonb_object_agg(a->>'clientId',a->'groupId') into result_map from jsonb_array_elements(original) a;
  for pair in select value from jsonb_array_elements(plan->'swaps') loop
    l:=pair->>'left'; r:=pair->>'right';
    if nullif(btrim(pair->>'reason'),'') is null or result_map->l is null or result_map->r is null
       or result_map->l=result_map->r then raise exception 'Revisa la justificación del intercambio'; end if;
    result_map:=result_map||jsonb_build_object(l,result_map->r,r,result_map->l);
  end loop;
  if result_map is distinct from (select jsonb_object_agg(a->>'clientId',a->'groupId') from jsonb_array_elements(assignments) a)
  then raise exception 'El reparto final no coincide con los intercambios'; end if;
end;
$check$;
revoke all on function app_private.crm_group_check_v1(jsonb,jsonb,jsonb,jsonb,jsonb)
  from public,anon,authenticated,service_role;

create function app_private.crm_play_group_draft_v1(p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='America/Caracas' as $api$
declare
  actor uuid:=(p_request->>'actorId')::uuid;
  requested text:=p_request->>'op';
  target uuid:=(p_request->>'id')::uuid;
  rec app_private.crm_group_history_v1%rowtype;
  cut app_private.crm_group_cuts_v1%rowtype;
  compatible bigint[];
  data jsonb;
  rules jsonb;
  begins timestamptz;
  ends timestamptz;
  purchase_window integer;
  overlap_mode text;
  visible_exclusions jsonb;
begin
  perform from app_private.crm_group_switch_v1 where enabled for share;
  if not found then raise exception 'Diseño de grupos inactivo' using errcode='42501'; end if;
  perform from public.profiles p join public.user_roles r on p.id=r.user_id
    where p.id=actor and p.is_active and r.role='admin' for share of p,r;
  if not found or requested is null or requested not in ('list','get','preview','save') then
    raise exception 'Se requiere Administración' using errcode='42501'; end if;
  if requested='list' then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'version',v.version,
      'name',c.source->'definition'->>'name') order by v.recorded_at desc,v.id),'[]')
    into data from (select distinct on (h.id) h.id,h.version,h.cut_id,h.recorded_at
                    from app_private.crm_group_history_v1 h order by h.id,h.version desc) v
      join app_private.crm_group_cuts_v1 c using(cut_id);
    return data;
  end if;

  if target is null then
    if requested<>'preview' or (p_request->>'version') is not null then
      raise exception 'Falta el identificador del borrador'; end if;
    rec.id:=gen_random_uuid(); rec.seed:=gen_random_uuid(); rec.version:=0; rec.excluded:='[]';
  else
    -- Serialize updates against the first immutable revision. The next statement
    -- reads the latest version after the lock (READ COMMITTED). PK also fences races.
    if requested<>'get' then
      perform from app_private.crm_group_history_v1 where id=target and version=1 for update;
    end if;
    select * into rec from app_private.crm_group_history_v1 h where h.id=target order by h.version desc limit 1;
    if not found then raise exception 'No existe el borrador'; end if;
    if requested<>'get' and rec.version is distinct from (p_request->>'version')::integer then
      raise exception 'Otra sesión actualizó el borrador. Ábrelo de nuevo.' using errcode='40001';
    end if;
    select * into strict cut from app_private.crm_group_cuts_v1 c where c.cut_id=rec.cut_id;
  end if;

  if requested='preview' then
    rules:=p_request->'rules_snapshot';
    begins:=(p_request->>'starts_at')::timestamptz;
    ends:=(p_request->>'ends_at')::timestamptz;
    purchase_window:=(p_request->>'metric_window')::integer;
    overlap_mode:=p_request->>'overlap_policy';
    if jsonb_typeof(p_request->'definition') is distinct from 'object'
      or nullif(btrim(p_request->'definition'->>'name'),'') is null
      or coalesce(p_request->'definition'->>'brand','vivo') not in ('vivo','muerdeme')
      or jsonb_typeof(rules) is distinct from 'object'
      or rules->>'play_type'='anniversary' or p_request->'definition'->>'kind'='anniversary'
      or jsonb_typeof(rules->'included_advisor_ids') is distinct from 'array'
      or jsonb_typeof(coalesce(rules->'excluded_client_ids','[]')) is distinct from 'array'
      or begins is null or ends is null or begins>=ends or not isfinite(begins) or not isfinite(ends)
      or purchase_window is null or purchase_window not between 2 and 50
      or overlap_mode is null or overlap_mode not in ('exclusive','selected_compatible')
    then raise exception 'Revisa filtros, período y modalidad'; end if;
    select coalesce(array_agg(value::bigint),'{}') into compatible
      from jsonb_array_elements_text(coalesce(p_request->'compatible_play_ids','[]'));
    if array_position(compatible,null) is not null then raise exception 'Compatibilidad inválida'; end if;
    data:=app_private.crm_group_candidates_v1(rules,begins,ends,purchase_window,overlap_mode,compatible);
    insert into app_private.crm_group_cuts_v1(source,audience) values(jsonb_build_object(
      'definition',p_request->'definition','rules_snapshot',rules,'starts_at',begins,'ends_at',ends,
      'metric_window',purchase_window,'overlap_policy',overlap_mode,'compatible_play_ids',compatible
    ),data) returning * into cut;
    rec.cut_id:=cut.cut_id;
    rec.plan:=null; rec.original:='[]'; rec.assignments:='[]';
    -- Manual removals survive refresh even when a person temporarily drops
    -- out of the filter. Only an explicit save can change them.
  elsif requested='save' then
    if exists (
      select value from jsonb_array_elements(p_request->'excluded')
      except select a->'clientId' from jsonb_array_elements(cut.audience) a
    ) then raise exception 'Exclusión ajena a este corte'; end if;
    select (p_request->'excluded')||coalesce(jsonb_agg(e),'[]') into rec.excluded
    from jsonb_array_elements(rec.excluded) e
    where e not in (select a->'clientId' from jsonb_array_elements(cut.audience) a);
    rec.plan:=nullif(p_request->'plan','null'::jsonb);
    rec.original:=coalesce(p_request->'original','[]');
    rec.assignments:=coalesce(p_request->'assignments','[]');
    perform app_private.crm_group_check_v1(cut.audience,rec.excluded,rec.plan,rec.original,rec.assignments);
  end if;
  if requested<>'get' then
    insert into app_private.crm_group_history_v1(id,version,cut_id,seed,actor_id,op,excluded,plan,original,assignments)
    values(rec.id,rec.version+1,rec.cut_id,rec.seed,actor,requested,rec.excluded,rec.plan,rec.original,rec.assignments)
    returning * into rec;
  end if;
  -- Hydrate names for the active administrator only. Never duplicate names,
  -- phone numbers or details of orders in immutable history.
  select coalesce(jsonb_agg(a||jsonb_build_object(
      'clientName',coalesce(c.full_name,'Cliente'),'advisorName',coalesce(p.full_name,'Asesor')
    ) order by (a->>'clientId')::bigint),'[]') into data
    from jsonb_array_elements(cut.audience) a
    left join public.clients c on c.id=(a->>'clientId')::bigint
    left join public.profiles p on p.id=(a->>'advisorId')::uuid;
  select coalesce(jsonb_agg(e order by pos),'[]') into visible_exclusions
    from jsonb_array_elements(rec.excluded) with ordinality as x(e,pos)
    where e in (select a->'clientId' from jsonb_array_elements(cut.audience) a);
  return jsonb_build_object('id',rec.id,'version',rec.version,'definition',cut.source->'definition',
    'seed',rec.seed,'audience',data,'excluded',visible_exclusions,'plan',rec.plan,
    'original',rec.original,'assignments',rec.assignments,'generatedAt',cut.generated_at);
end;
$api$;
create function public.crm_play_group_draft_v1(p_request jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_play_group_draft_v1(p_request)';
revoke all on function public.crm_play_group_draft_v1(jsonb),app_private.crm_play_group_draft_v1(jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.crm_play_group_draft_v1(jsonb),app_private.crm_play_group_draft_v1(jsonb)
  to service_role;
commit;
