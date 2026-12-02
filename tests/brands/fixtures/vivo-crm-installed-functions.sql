-- Audited installed definitions, 2026-12-02. No customer records.
set check_function_bodies=off;
CREATE OR REPLACE FUNCTION public.crm_master_client_profile_v1(p_client_id bigint, p_purchase_window integer DEFAULT 6, p_recent_limit integer DEFAULT 5, p_as_of timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  caller_id uuid := auth.uid();
  result jsonb;
begin
  if caller_id is null or not public.is_master_or_admin() then
    raise exception 'Master or admin access is required for the client commercial profile'
      using errcode = '42501';
  end if;

  if p_client_id is null or p_client_id <= 0 then
    raise exception 'A valid client id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.clients client_row
    where client_row.id = p_client_id
  ) then
    raise exception 'Client does not exist'
      using errcode = 'P0002';
  end if;

  with parameters as materialized (
    select
      greatest(2, least(coalesce(p_purchase_window, 6), 50))::integer
        as purchase_window,
      greatest(1, least(coalesce(p_recent_limit, 5), 20))::integer
        as recent_limit,
      coalesce(p_as_of, pg_catalog.now()) as as_of,
      (coalesce(p_as_of, pg_catalog.now()) at time zone 'America/Caracas')::date
        as as_of_date
  ),
  eligible_facts as materialized (
    select fact.*
    from public.commercial_order_facts fact
    cross join parameters
    where fact.client_id = p_client_id
      and fact.purchased_at <= parameters.as_of
  ),
  purchase_facts as materialized (
    select fact.*
    from eligible_facts fact
    where fact.event_kind = 'purchase'
      and fact.net_total_usd > 0
  ),
  ranked_purchases as materialized (
    select
      fact.*,
      pg_catalog.row_number() over (
        order by fact.purchased_at desc, fact.fact_key desc
      ) as purchase_rank
    from purchase_facts fact
  ),
  purchase_metrics as materialized (
    select
      min((fact.purchased_at at time zone 'America/Caracas')::date)
        as first_purchase_on,
      max((fact.purchased_at at time zone 'America/Caracas')::date)
        as last_purchase_on,
      count(*)::bigint as purchase_count,
      coalesce(pg_catalog.round(sum(fact.net_total_usd), 2), 0::numeric)
        as net_revenue_usd,
      pg_catalog.round(avg(fact.net_total_usd), 2) as average_ticket_usd,
      (array_agg(
        fact.attributed_advisor_id
        order by fact.purchased_at desc, fact.fact_key desc
      ) filter (where fact.attributed_advisor_id is not null))[1]
        as last_advisor_id,
      (array_agg(
        fact.advisor_name_snapshot
        order by fact.purchased_at desc, fact.fact_key desc
      ) filter (
        where nullif(pg_catalog.btrim(fact.advisor_name_snapshot), '') is not null
      ))[1] as last_advisor_name_snapshot,
      count(*) filter (where fact.fact_origin = 'historical')::bigint
        as historical_purchase_count,
      count(*) filter (where fact.fact_origin = 'live')::bigint
        as live_purchase_count,
      coalesce(pg_catalog.round(sum(fact.net_total_usd) filter (
        where fact.fact_origin = 'historical'
      ), 2), 0::numeric) as historical_revenue_usd,
      coalesce(pg_catalog.round(sum(fact.net_total_usd) filter (
        where fact.fact_origin = 'live'
      ), 2), 0::numeric) as live_revenue_usd
    from purchase_facts fact
  ),
  recent_dates as materialized (
    select
      (fact.purchased_at at time zone 'America/Caracas')::date as purchase_on,
      lead((fact.purchased_at at time zone 'America/Caracas')::date) over (
        order by fact.purchased_at desc, fact.fact_key desc
      ) as prior_purchase_on
    from ranked_purchases fact
    cross join parameters
    where fact.purchase_rank <= parameters.purchase_window
  ),
  cadence as materialized (
    select
      pg_catalog.round(avg((recent.purchase_on - recent.prior_purchase_on)::numeric), 2)
        as cadence_days
    from recent_dates recent
    where recent.prior_purchase_on is not null
  ),
  gift_metrics as materialized (
    select
      max((fact.purchased_at at time zone 'America/Caracas')::date) filter (
        where fact.event_kind = 'gift_only'
          or cardinality(fact.gift_tags) > 0
      ) as last_gift_on,
      count(*) filter (
        where fact.event_kind = 'gift_only'
          or cardinality(fact.gift_tags) > 0
      )::bigint as gift_event_count
    from eligible_facts fact
  ),
  channel_metrics as materialized (
    select
      coalesce(bool_or(fact.fulfillment = 'pickup'), false) as used_pickup,
      coalesce(bool_or(fact.fulfillment = 'delivery'), false) as used_delivery
    from eligible_facts fact
  ),
  recent_activity as materialized (
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'fact_key', recent.fact_key,
          'origin', recent.fact_origin,
          'source_control', recent.source_control,
          'purchased_at', recent.purchased_at,
          'event_kind', recent.event_kind,
          'net_total_usd', recent.net_total_usd,
          'fulfillment', recent.fulfillment,
          'advisor_name', recent.advisor_name_snapshot,
          'has_gift', (
            recent.event_kind = 'gift_only'
            or cardinality(recent.gift_tags) > 0
          )
        )
        order by recent.purchased_at desc, recent.fact_key desc
      ),
      '[]'::jsonb
    ) as items
    from (
      select fact.*
      from eligible_facts fact
      cross join parameters
      order by fact.purchased_at desc, fact.fact_key desc
      limit (select recent_limit from parameters)
    ) recent
  ),
  pending_orders as materialized (
    select
      count(*)::bigint as total_count,
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pending.id,
            'order_number', pending.order_number,
            'status', pending.status,
            'created_at', pending.created_at,
            'scheduled_date', pending.scheduled_date,
            'total_usd', pending.total_usd,
            'fulfillment', pending.fulfillment,
            'advisor_name', pending.advisor_name
          )
          order by pending.created_at desc, pending.id desc
        )
        from (
          select
            order_row.id,
            order_row.order_number,
            order_row.status::text as status,
            order_row.created_at,
            case
              when order_row.extra_fields #>> '{schedule,date}'
                ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                then order_row.extra_fields #>> '{schedule,date}'
              else null
            end as scheduled_date,
            pg_catalog.round(order_row.total_usd, 2) as total_usd,
            order_row.fulfillment::text as fulfillment,
            advisor_profile.full_name as advisor_name
          from public.orders order_row
          left join public.profiles advisor_profile
            on advisor_profile.id = order_row.attributed_advisor_id
          where order_row.client_id = p_client_id
            and order_row.status not in ('delivered', 'cancelled')
          order by order_row.created_at desc, order_row.id desc
          limit (select recent_limit from parameters)
        ) pending
      ), '[]'::jsonb) as items
    from public.orders order_count
    where order_count.client_id = p_client_id
      and order_count.status not in ('delivered', 'cancelled')
  )
  select pg_catalog.jsonb_build_object(
    'client_id', p_client_id,
    'generated_at', parameters.as_of,
    'purchase_window', parameters.purchase_window,
    'metrics', pg_catalog.jsonb_build_object(
      'first_purchase_on', purchase_metric.first_purchase_on,
      'last_purchase_on', purchase_metric.last_purchase_on,
      'purchase_count', purchase_metric.purchase_count,
      'net_revenue_usd', purchase_metric.net_revenue_usd,
      'average_ticket_usd', purchase_metric.average_ticket_usd,
      'cadence_days', cadence_metric.cadence_days,
      'last_advisor_id', purchase_metric.last_advisor_id,
      'last_advisor_name', purchase_metric.last_advisor_name_snapshot,
      'last_gift_on', gift_metric.last_gift_on,
      'gift_event_count', gift_metric.gift_event_count,
      'days_since_last_purchase', case
        when purchase_metric.last_purchase_on is null then null
        else (parameters.as_of_date - purchase_metric.last_purchase_on)::integer
      end,
      'used_pickup', channel_metric.used_pickup,
      'used_delivery', channel_metric.used_delivery,
      'historical_purchase_count', purchase_metric.historical_purchase_count,
      'live_purchase_count', purchase_metric.live_purchase_count,
      'historical_revenue_usd', purchase_metric.historical_revenue_usd,
      'live_revenue_usd', purchase_metric.live_revenue_usd
    ),
    'classification', pg_catalog.jsonb_build_object(
      'is_new_client', (
        purchase_metric.first_purchase_on is not null
        and (parameters.as_of_date - purchase_metric.first_purchase_on) between 0 and 30
      ),
      'needs_contact', (
        purchase_metric.last_purchase_on is null
        or (parameters.as_of_date - purchase_metric.last_purchase_on) >= 60
      ),
      'outside_rhythm', (
        cadence_metric.cadence_days is not null
        and cadence_metric.cadence_days > 0
        and purchase_metric.last_purchase_on is not null
        and (parameters.as_of_date - purchase_metric.last_purchase_on)
          > cadence_metric.cadence_days
      )
    ),
    'recent_activity', recent.items,
    'pending_order_count', pending.total_count,
    'pending_orders', pending.items
  )
  into result
  from parameters
  cross join purchase_metrics purchase_metric
  cross join cadence cadence_metric
  cross join gift_metrics gift_metric
  cross join channel_metrics channel_metric
  cross join recent_activity recent
  cross join pending_orders pending;

  return result;
end;
$function$
;
CREATE OR REPLACE FUNCTION app_private.crm_clients_with_products_v1(p_rules jsonb, p_as_of timestamp with time zone)
 RETURNS TABLE(client_id bigint, matched_product_ids bigint[])
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare ids bigint[] := app_private.crm_purchased_product_ids_v1(p_rules);
begin
  if cardinality(ids)=0 then return; end if;
  if coalesce(p_rules->>'purchased_product_scope','any_purchase')='latest_delivery' then
    return query
    with last_delivery as materialized (
      -- Choose the last delivery BEFORE matching products. A newer delivery with
      -- no selected product excludes the client; pickup never replaces delivery.
      select distinct on (f.client_id) f.client_id,f.fact_origin,f.source_record_id
      from public.commercial_order_facts f
      where f.fulfillment='delivery' and f.event_kind='purchase'
        and f.net_total_usd>0 and f.purchased_at<=p_as_of
      -- Deterministic ties: live wins over historical, then highest source ID.
      order by f.client_id,f.purchased_at desc,f.fact_origin desc,f.source_record_id desc
    ), lines as materialized (
      select 'historical'::text origin,i.historical_order_id order_id,i.product_id
      from public.historical_order_items i where i.product_id=any(ids) and i.quantity>0
      union all
      select 'live'::text,i.order_id,i.product_id from public.order_items i where i.product_id=any(ids) and i.qty>0
    )
    select d.client_id,array_agg(distinct l.product_id)
    from last_delivery d join lines l on l.origin=d.fact_origin and l.order_id=d.source_record_id
    group by d.client_id
    having coalesce(p_rules->>'purchased_product_mode','any')='any' or count(distinct l.product_id)=cardinality(ids);
    return;
  end if;
  return query
  with lines as materialized (
    select 'historical'::text origin,i.historical_order_id order_id,i.product_id
    from public.historical_order_items i where i.product_id=any(ids) and i.quantity>0
    union all
    select 'live'::text,i.order_id,i.product_id from public.order_items i where i.product_id=any(ids) and i.qty>0
  )
  select f.client_id,array_agg(distinct l.product_id)
  from lines l join public.commercial_order_facts f on f.fact_origin=l.origin and f.source_record_id=l.order_id
  where f.event_kind='purchase' and f.net_total_usd>0 and f.purchased_at<=p_as_of
  group by f.client_id
  having coalesce(p_rules->>'purchased_product_mode','any')='any' or count(distinct l.product_id)=cardinality(ids);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_client_metrics_v1(p_purchase_window integer DEFAULT 6, p_as_of timestamp with time zone DEFAULT now())
 RETURNS TABLE(client_id bigint, first_purchase_on date, last_purchase_on date, purchase_count bigint, net_revenue_usd numeric, average_ticket_usd numeric, cadence_days numeric, cadence_window_used integer, last_advisor_id uuid, last_advisor_name_snapshot text, last_gift_on date, days_since_last_purchase integer, used_pickup boolean, used_delivery boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with parameters as materialized (
    select
      greatest(2, least(coalesce(p_purchase_window, 6), 50))::integer
        as purchase_window,
      coalesce(p_as_of, pg_catalog.now()) as as_of
  ),
  eligible_facts as materialized (
    select fact.*
    from public.commercial_order_facts fact
    cross join parameters
    where fact.purchased_at <= parameters.as_of
  ),
  purchase_facts as materialized (
    select fact.*
    from eligible_facts fact
    where fact.event_kind = 'purchase'
      and fact.net_total_usd > 0
  ),
  ranked_facts as materialized (
    select
      fact.*,
      pg_catalog.row_number() over (
        partition by fact.client_id
        order by fact.purchased_at desc, fact.fact_key desc
      ) as purchase_rank
    from purchase_facts fact
  ),
  all_metrics as materialized (
    select
      fact.client_id,
      min((fact.purchased_at at time zone 'America/Caracas')::date) as first_purchase_on,
      max((fact.purchased_at at time zone 'America/Caracas')::date) as last_purchase_on,
      count(*) as purchase_count,
      round(sum(fact.net_total_usd), 2) as net_revenue_usd,
      round(avg(fact.net_total_usd), 2) as average_ticket_usd,
      (array_agg(fact.attributed_advisor_id order by fact.purchased_at desc, fact.fact_key desc)
        filter (where fact.attributed_advisor_id is not null))[1] as last_advisor_id,
      (array_agg(fact.advisor_name_snapshot order by fact.purchased_at desc, fact.fact_key desc)
        filter (where nullif(btrim(fact.advisor_name_snapshot), '') is not null))[1]
        as last_advisor_name_snapshot
    from purchase_facts fact
    group by fact.client_id
  ),
  gift_metrics as materialized (
    select
      fact.client_id,
      max((fact.purchased_at at time zone 'America/Caracas')::date) as last_gift_on
    from eligible_facts fact
    where fact.event_kind = 'gift_only'
      or cardinality(fact.gift_tags) > 0
    group by fact.client_id
  ),
  channel_metrics as materialized (
    select
      fact.client_id,
      bool_or(fact.fulfillment = 'pickup') as used_pickup,
      bool_or(fact.fulfillment = 'delivery') as used_delivery
    from eligible_facts fact
    group by fact.client_id
  ),
  recent_dates as materialized (
    select
      fact.client_id,
      (fact.purchased_at at time zone 'America/Caracas')::date as purchase_on,
      lead((fact.purchased_at at time zone 'America/Caracas')::date) over (
        partition by fact.client_id
        order by fact.purchased_at desc, fact.fact_key desc
      ) as prior_purchase_on
    from ranked_facts fact
    cross join parameters
    where fact.purchase_rank <= parameters.purchase_window
  ),
  cadence as materialized (
    select
      recent.client_id,
      round(avg((recent.purchase_on - recent.prior_purchase_on)::numeric), 2) as cadence_days
    from recent_dates recent
    where recent.prior_purchase_on is not null
    group by recent.client_id
  )
  select
    metric.client_id,
    metric.first_purchase_on,
    metric.last_purchase_on,
    metric.purchase_count,
    metric.net_revenue_usd,
    metric.average_ticket_usd,
    cadence.cadence_days,
    parameters.purchase_window as cadence_window_used,
    metric.last_advisor_id,
    metric.last_advisor_name_snapshot,
    gift_metric.last_gift_on,
    ((parameters.as_of at time zone 'America/Caracas')::date - metric.last_purchase_on)::integer
      as days_since_last_purchase,
    channel_metric.used_pickup,
    channel_metric.used_delivery
  from all_metrics metric
  cross join parameters
  left join cadence on cadence.client_id = metric.client_id
  left join gift_metrics gift_metric on gift_metric.client_id = metric.client_id
  left join channel_metrics channel_metric on channel_metric.client_id = metric.client_id;
$function$
;
CREATE OR REPLACE FUNCTION public.advisor_goal_commercial_metrics_v1(p_from date, p_to date)
 RETURNS TABLE(period_key text, period_from date, period_to date, period_year integer, period_month integer, period_half integer, advisor_user_id uuid, advisor_name text, billing_usd numeric, closures_count bigint, new_own_clients_count bigint, new_assigned_clients_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with parameters as materialized (
    select
      coalesce(p_from, date '2023-01-01') as date_from,
      coalesce(p_to, (pg_catalog.now() at time zone 'America/Caracas')::date) as date_to
  ),
  months as materialized (
    select month_start::date
    from parameters,
      pg_catalog.generate_series(
        pg_catalog.date_trunc('month', parameters.date_from::timestamp),
        pg_catalog.date_trunc('month', parameters.date_to::timestamp),
        interval '1 month'
      ) month_start
    where parameters.date_from <= parameters.date_to
      and parameters.date_to - parameters.date_from <= 3660
  ),
  periods as materialized (
    select
      pg_catalog.to_char(month_row.month_start, 'YYYY-MM') || '-1' as period_key,
      month_row.month_start as period_from,
      (month_row.month_start + 14) as period_to,
      extract(year from month_row.month_start)::integer as period_year,
      extract(month from month_row.month_start)::integer as period_month,
      1::integer as period_half
    from months month_row

    union all

    select
      pg_catalog.to_char(month_row.month_start, 'YYYY-MM') || '-2' as period_key,
      (month_row.month_start + 15) as period_from,
      (month_row.month_start + interval '1 month - 1 day')::date as period_to,
      extract(year from month_row.month_start)::integer as period_year,
      extract(month from month_row.month_start)::integer as period_month,
      2::integer as period_half
    from months month_row
  ),
  active_advisors as materialized (
    select profile.id, profile.full_name
    from public.profiles profile
    where profile.is_active = true
      and coalesce(profile.receives_commissions, false) = true
      and (
        (select public.is_master_or_admin())
        or coalesce((select auth.role()), '') = 'service_role'
        or current_user = 'postgres'
      )
  ),
  purchase_facts as materialized (
    select
      fact.fact_key,
      fact.client_id,
      fact.attributed_advisor_id,
      (fact.purchased_at at time zone 'America/Caracas')::date as purchased_on,
      fact.net_total_usd,
      pg_catalog.row_number() over (
        partition by fact.client_id
        order by fact.purchased_at, fact.fact_key
      ) as client_purchase_rank
    from public.commercial_order_facts fact
    cross join parameters
    where fact.event_kind = 'purchase'
      and fact.net_total_usd > 0
      and (fact.purchased_at at time zone 'America/Caracas')::date <= parameters.date_to
  ),
  advisor_activity_start as materialized (
    select
      fact.attributed_advisor_id as advisor_user_id,
      min(fact.purchased_on) as first_purchase_on
    from purchase_facts fact
    where fact.attributed_advisor_id is not null
    group by fact.attributed_advisor_id
  ),
  period_advisors as materialized (
    select period.*, advisor.id as advisor_user_id, advisor.full_name as advisor_name
    from periods period
    cross join active_advisors advisor
    join advisor_activity_start activity
      on activity.advisor_user_id = advisor.id
     and period.period_to >= activity.first_purchase_on
    cross join parameters
    where period.period_from <= parameters.date_to
      and period.period_to >= parameters.date_from
  )
  select
    period_advisor.period_key,
    period_advisor.period_from,
    period_advisor.period_to,
    period_advisor.period_year,
    period_advisor.period_month,
    period_advisor.period_half,
    period_advisor.advisor_user_id,
    period_advisor.advisor_name,
    round(coalesce(sum(fact.net_total_usd), 0), 2) as billing_usd,
    count(fact.fact_key) as closures_count,
    count(distinct fact.client_id) filter (
      where fact.client_purchase_rank = 1 and client.client_type = 'own'
    ) as new_own_clients_count,
    count(distinct fact.client_id) filter (
      where fact.client_purchase_rank = 1 and client.client_type = 'assigned'
    ) as new_assigned_clients_count
  from period_advisors period_advisor
  left join purchase_facts fact
    on fact.attributed_advisor_id = period_advisor.advisor_user_id
   and fact.purchased_on between period_advisor.period_from and period_advisor.period_to
  left join public.clients client on client.id = fact.client_id
  group by
    period_advisor.period_key,
    period_advisor.period_from,
    period_advisor.period_to,
    period_advisor.period_year,
    period_advisor.period_month,
    period_advisor.period_half,
    period_advisor.advisor_user_id,
    period_advisor.advisor_name
  order by period_advisor.period_from, period_advisor.advisor_name;
$function$
;
CREATE OR REPLACE FUNCTION public.advisor_goal_current_commercial_metric_v1(p_from date, p_to date)
 RETURNS TABLE(period_from date, period_to date, advisor_user_id uuid, billing_usd numeric, closures_count bigint, new_own_clients_count bigint, new_assigned_clients_count bigint, observed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with caller as materialized (
    select profile.id
    from public.profiles profile
    where profile.id = (select auth.uid())
      and profile.is_active = true
      and coalesce(profile.receives_commissions, false) = true
      and p_from is not null
      and p_to is not null
      and p_from <= p_to
      and p_to - p_from <= 31
  ),
  current_facts as materialized (
    select
      fact.fact_key,
      fact.client_id,
      fact.attributed_advisor_id,
      fact.purchased_at,
      fact.net_total_usd
    from public.commercial_order_facts fact
    join caller on caller.id = fact.attributed_advisor_id
    where fact.event_kind = 'purchase'
      and fact.net_total_usd > 0
      and (fact.purchased_at at time zone 'America/Caracas')::date
        between p_from and p_to
  ),
  first_client_facts as materialized (
    select distinct on (fact.client_id)
      fact.client_id,
      fact.fact_key
    from public.commercial_order_facts fact
    where fact.event_kind = 'purchase'
      and fact.net_total_usd > 0
      and fact.client_id in (select current_fact.client_id from current_facts current_fact)
    order by fact.client_id, fact.purchased_at, fact.fact_key
  )
  select
    p_from as period_from,
    p_to as period_to,
    caller.id as advisor_user_id,
    round(coalesce(sum(current_fact.net_total_usd), 0), 2) as billing_usd,
    count(current_fact.fact_key) as closures_count,
    count(distinct current_fact.client_id) filter (
      where first_fact.fact_key = current_fact.fact_key
        and client.client_type = 'own'
    ) as new_own_clients_count,
    count(distinct current_fact.client_id) filter (
      where first_fact.fact_key = current_fact.fact_key
        and client.client_type = 'assigned'
    ) as new_assigned_clients_count,
    pg_catalog.now() as observed_at
  from caller
  left join current_facts current_fact on true
  left join first_client_facts first_fact on first_fact.client_id = current_fact.client_id
  left join public.clients client on client.id = current_fact.client_id
  group by caller.id;
$function$
;
CREATE OR REPLACE FUNCTION public.admin_award_evaluation_preview_v1(p_month date, p_advisor uuid DEFAULT NULL::uuid, p_category text DEFAULT NULL::text, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_result jsonb; v_next date; v_cohort date; v_previous date; v_base date;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Solo el administrador puede evaluar los reconocimientos.' using errcode='42501';
  end if;
  if p_month is null or p_month <> date_trunc('month',p_month)::date
     or p_month < date '2026-01-01'
     or p_month > date_trunc('month',now() at time zone 'America/Caracas')::date
     or p_offset is null or p_offset < 0 or p_offset > 100000
     or (p_category is not null and p_category not in ('alchemist','influential','strategic'))
     or (p_advisor is null) <> (p_category is null) then
    raise exception 'Período o consulta de detalle inválidos.' using errcode='22023';
  end if;
  v_next := (p_month + interval '1 month')::date;
  v_previous := (p_month - interval '1 month')::date;
  v_cohort := (p_month - interval '2 months')::date;
  v_base := (p_month - interval '3 months')::date;
  with advisors as materialized (
    -- Same population as the calibration. Current eligibility is NOT historical staffing.
    select id,full_name from public.profiles where is_active and receives_commissions
  ), ordinary_advisors as materialized (
    select distinct r.user_id from public.user_roles r where r.role::text='advisor'
    and not exists(select 1 from public.user_roles mr where mr.user_id=r.user_id and mr.role::text='master')
  ), company_profiles as materialized (
    select distinct r.user_id from public.user_roles r join public.profiles p on p.id=r.user_id
    where r.role::text in ('master','counter') and not p.receives_commissions
  ), facts as materialized (
    select f.fact_key,f.fact_origin,f.source_record_id,f.source_control,f.client_id,f.purchased_at,
      f.attributed_advisor_id,f.advisor_name_snapshot,f.net_total_usd,
      (f.purchased_at at time zone 'America/Caracas')::date as purchased_on
    from public.commercial_order_facts f
    where f.event_kind='purchase' and f.net_total_usd>0
      and f.purchased_at < (v_next::timestamp at time zone 'America/Caracas')
  ), firsts as materialized (
    select distinct on(client_id) * from facts order by client_id,purchased_at,fact_key
  ), company_firsts as materialized (
    select f.* from firsts f left join public.orders o on f.fact_origin='live' and o.id=f.source_record_id
    left join company_profiles cp on cp.user_id=f.attributed_advisor_id
    where o.extra_fields#>>'{counter,attribution}'='counter' or cp.user_id is not null
      or (f.fact_origin='historical' and upper(trim(f.advisor_name_snapshot)) in ('MASTER','WALK-IN','WALK IN','WALKIN','MOSTRADOR','COUNTER'))
  ), advisor_purchases as materialized (
    select f.* from facts f left join ordinary_advisors a on a.user_id=f.attributed_advisor_id
    where a.user_id is not null or (f.fact_origin='historical' and nullif(trim(f.advisor_name_snapshot),'') is not null
      and upper(trim(f.advisor_name_snapshot)) not in ('MASTER','WALK-IN','WALK IN','WALKIN','MOSTRADOR','COUNTER'))
  ), transitions as materialized (
    select distinct on(c.client_id) c.client_id,f.fact_key,f.purchased_at,f.purchased_on,f.attributed_advisor_id
    from company_firsts c join advisor_purchases f on f.client_id=c.client_id and f.purchased_at>c.purchased_at
    order by c.client_id,f.purchased_at,f.fact_key
  ), ambiguous as materialized (
    select i.client_id from firsts i join facts f on f.client_id=i.client_id and f.purchased_at=i.purchased_at
    group by i.client_id having count(distinct f.attributed_advisor_id)>1
    union
    select t.client_id from transitions t join advisor_purchases f on f.client_id=t.client_id and f.purchased_at=t.purchased_at
    group by t.client_id having count(distinct f.attributed_advisor_id)>1
  ), cohorts as materialized (
    select c.id as client_id,c.full_name as client_name,
      case when c.client_type='assigned' then 'alchemist' else 'influential' end as category,
      case when c.client_type='assigned' then 'direct_assigned' else 'own' end as origin,
      f.fact_key as first_fact_key,f.purchased_at as activation_at,f.purchased_on as first_purchase_on,f.attributed_advisor_id as advisor_id
    from firsts f join public.clients c on c.id=f.client_id join advisors a on a.id=f.attributed_advisor_id
    where c.client_type in ('assigned','own')
      and not exists(select 1 from company_firsts cf where cf.client_id=c.id)
      and not exists(select 1 from ambiguous x where x.client_id=c.id)
    union all
    select c.id,c.full_name,'alchemist','company_to_advisor_inferred',t.fact_key,t.purchased_at,t.purchased_on,t.attributed_advisor_id
    from transitions t join public.clients c on c.id=t.client_id join advisors a on a.id=t.attributed_advisor_id
    where not exists(select 1 from ambiguous x where x.client_id=c.id)
  ), cohort_clients as materialized (
    select c.*,
      count(f.fact_key) filter(where f.purchased_on>=p_month) as period_orders,
      count(f.fact_key) filter(where f.purchased_on>=p_month and f.fact_key<>c.first_fact_key) as period_repeat_orders,
      coalesce(sum(f.net_total_usd) filter(where f.purchased_on>=p_month),0) as period_revenue,
      count(f.fact_key) filter(where f.purchased_on>=v_previous and f.purchased_on<p_month) as previous_month_orders
    from cohorts c left join facts f on f.client_id=c.client_id and f.attributed_advisor_id=c.advisor_id
      and f.purchased_at>=c.activation_at and f.purchased_on>=v_cohort
    where c.first_purchase_on>=v_cohort and c.first_purchase_on<v_next
    group by c.client_id,c.client_name,c.category,c.origin,c.first_fact_key,c.activation_at,c.first_purchase_on,c.advisor_id
  ), cohort_metrics as materialized (
    select a.id as advisor_id,a.full_name as advisor_name,k.category,
      count(c.client_id) filter(where c.first_purchase_on>=p_month) as incorporation,
      count(c.client_id) filter(where c.first_purchase_on>=p_month and c.origin='company_to_advisor_inferred') as inferred_new,
      count(c.client_id) filter(where c.first_purchase_on<p_month) as older_pool,
      count(c.client_id) filter(where c.first_purchase_on<p_month and c.period_orders>0) as older_returned,
      100.0*count(c.client_id) filter(where c.first_purchase_on<p_month and c.period_orders>0)
        /nullif(count(c.client_id) filter(where c.first_purchase_on<p_month),0) as return_pct,
      100.0*avg(case when c.first_purchase_on<v_previous then ((previous_month_orders>0)::int+(period_orders>0)::int)::numeric/2
        when c.first_purchase_on<p_month then (period_orders>0)::int::numeric else null end) as regularity_pct,
      coalesce(sum(c.period_repeat_orders),0) as repeat_orders,coalesce(sum(c.period_revenue),0) as revenue
    from advisors a cross join (values ('alchemist'),('influential')) k(category)
    left join cohort_clients c on c.advisor_id=a.id and c.category=k.category
    group by a.id,a.full_name,k.category
  ), owners as materialized (
    select distinct on(f.client_id) f.client_id,f.attributed_advisor_id as advisor_id
    from facts f join advisors a on a.id=f.attributed_advisor_id join firsts i on i.client_id=f.client_id
    where f.purchased_on<p_month and i.purchased_on<v_base
      and not exists(select 1 from ambiguous x where x.client_id=f.client_id)
    order by f.client_id,f.purchased_at desc,f.fact_key desc
  ), portfolio_clients as materialized (
    select o.client_id,c.full_name as client_name,o.advisor_id,
      max(f.purchased_on) filter(where f.purchased_on<p_month) as last_purchase_on,
      count(f.fact_key) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month) as current_orders,
      coalesce(sum(f.net_total_usd) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month),0) as current_revenue,
      coalesce(sum(f.net_total_usd) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=v_previous and f.purchased_on<p_month),0) as prior_revenue,
      count(distinct f.purchased_on) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month) as current_buy_days,
      count(f.fact_key) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=v_previous and f.purchased_on<p_month) as prior_orders
    from owners o join public.clients c on c.id=o.client_id join facts f on f.client_id=o.client_id
    group by o.client_id,c.full_name,o.advisor_id
  ), strategic_metrics as materialized (
    select a.id as advisor_id,a.full_name as advisor_name,
      count(c.client_id) as mature_portfolio,
      count(c.client_id) filter(where c.current_orders>0) as current_active,
      count(c.client_id) filter(where c.prior_orders>0) as prior_active,
      count(c.client_id) filter(where c.prior_orders>0 and c.current_orders>0) as retained,
      100.0*count(c.client_id) filter(where c.prior_orders>0 and c.current_orders>0)/nullif(count(c.client_id) filter(where c.prior_orders>0),0) as continuity_pct,
      count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180) as dormant_60_180,
      count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180 and c.current_orders>0) as reactivated_60_180,
      100.0*count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180 and c.current_orders>0)
        /nullif(count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180),0) as reactivation_pct,
      coalesce(sum(c.current_orders),0) as current_orders,coalesce(sum(c.prior_orders),0) as prior_orders,
      coalesce(sum(c.prior_revenue),0) as prior_revenue,coalesce(sum(c.current_revenue),0) as current_revenue,
      count(c.client_id) filter(where c.current_buy_days>=2) as multi_day_buyers,
      100.0*count(c.client_id) filter(where c.current_buy_days>=2)/nullif(count(c.client_id) filter(where c.current_orders>0),0) as multi_day_buyers_pct
    from advisors a left join portfolio_clients c on c.advisor_id=a.id group by a.id,a.full_name
  ), monthly as materialized (
    select date_trunc('month',f.purchased_at at time zone 'America/Caracas')::date as month_start,f.attributed_advisor_id as advisor_id,
      count(*) as orders,count(distinct f.client_id) as active_clients,sum(f.net_total_usd) as revenue
    from facts f join advisors a on a.id=f.attributed_advisor_id
    where extract(year from f.purchased_on)<extract(year from p_month) group by 1,2
  ), seasonal_samples as materialized (
    select extract(year from h.month_start)::int as year,h.advisor_id,
      p.orders as previous_orders,h.orders as current_orders,p.active_clients as previous_active,h.active_clients as current_active,
      p.revenue as previous_revenue,h.revenue as current_revenue
    from monthly h join monthly p on p.advisor_id=h.advisor_id and p.month_start=(h.month_start-interval '1 month')::date
    where extract(month from h.month_start)=extract(month from p_month) and p.orders>0 and p.revenue>0
  ), evidence as materialized (
    select c.client_id,c.client_name,c.advisor_id,c.category,to_jsonb(c) as metrics from cohort_clients c
    union all
    select c.client_id,c.client_name,c.advisor_id,'strategic',to_jsonb(c) from portfolio_clients c
  ), selected_evidence as materialized (
    select e.* from evidence e where e.advisor_id=p_advisor and e.category=p_category
  ), evidence_page as (
    select e.*,
      coalesce((select jsonb_agg(q) from (
        select f.fact_origin,f.source_record_id,f.source_control,f.purchased_on,f.net_total_usd
        from facts f where f.client_id=e.client_id and f.attributed_advisor_id=e.advisor_id
          and f.purchased_on>=case when e.category='strategic' then v_previous else v_cohort end
        order by f.purchased_at,f.fact_key limit 21
      ) q),'[]'::jsonb) as orders
    from selected_evidence e order by e.client_name,e.client_id limit 50 offset p_offset
  )
  select jsonb_build_object('period',p_month,'calculated_at',statement_timestamp(),'rule_version','awards-preview-v1',
    'cohort_metrics',coalesce((select jsonb_agg(c order by advisor_name,category) from cohort_metrics c),'[]'::jsonb),
    'strategic_metrics',coalesce((select jsonb_agg(c order by advisor_name) from strategic_metrics c),'[]'::jsonb),
    'seasonal_samples',coalesce((select jsonb_agg(s order by year,advisor_id) from seasonal_samples s),'[]'::jsonb),
    'ambiguous_clients',(select count(*) from ambiguous),
    'evidence_total',(select count(*) from selected_evidence),
    'evidence',coalesce((select jsonb_agg(e order by client_name,client_id) from evidence_page e),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$
;
CREATE OR REPLACE FUNCTION app_private.award_facts_capture_v2(p_month date, p_advisor uuid DEFAULT NULL::uuid, p_category text DEFAULT NULL::text, p_offset integer DEFAULT 0, p_full boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_result jsonb; v_next date; v_cohort date; v_previous date; v_base date;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Solo el administrador puede evaluar los reconocimientos.' using errcode='42501';
  end if;
  if p_month is null or p_month <> date_trunc('month',p_month)::date
     or p_month < date '2026-01-01'
     or p_month > date_trunc('month',now() at time zone 'America/Caracas')::date
     or p_offset is null or p_offset < 0 or p_offset > 100000
     or (p_category is not null and p_category not in ('alchemist','influential','strategic'))
     or (p_advisor is null) <> (p_category is null) then
    raise exception 'Período o consulta de detalle inválidos.' using errcode='22023';
  end if;
  v_next := (p_month + interval '1 month')::date;
  v_previous := (p_month - interval '1 month')::date;
  v_cohort := (p_month - interval '2 months')::date;
  v_base := (p_month - interval '3 months')::date;
  with advisors as materialized (
    -- Same population as the calibration. Current eligibility is NOT historical staffing.
    select id,full_name from public.profiles where is_active and receives_commissions
  ), ordinary_advisors as materialized (
    select distinct r.user_id from public.user_roles r where r.role::text='advisor'
    and not exists(select 1 from public.user_roles mr where mr.user_id=r.user_id and mr.role::text='master')
  ), company_profiles as materialized (
    select distinct r.user_id from public.user_roles r join public.profiles p on p.id=r.user_id
    where r.role::text in ('master','counter') and not p.receives_commissions
  ), facts as materialized (
    select f.fact_key,f.fact_origin,f.source_record_id,f.source_control,f.client_id,f.purchased_at,
      f.attributed_advisor_id,f.advisor_name_snapshot,f.net_total_usd,
      (f.purchased_at at time zone 'America/Caracas')::date as purchased_on
    from public.commercial_order_facts f
    where f.event_kind='purchase' and f.net_total_usd>0
      and f.purchased_at < (v_next::timestamp at time zone 'America/Caracas')
  ), firsts as materialized (
    select distinct on(client_id) * from facts order by client_id,purchased_at,fact_key
  ), company_firsts as materialized (
    select f.* from firsts f left join public.orders o on f.fact_origin='live' and o.id=f.source_record_id
    left join company_profiles cp on cp.user_id=f.attributed_advisor_id
    where o.extra_fields#>>'{counter,attribution}'='counter' or cp.user_id is not null
      or (f.fact_origin='historical' and upper(trim(f.advisor_name_snapshot)) in ('MASTER','WALK-IN','WALK IN','WALKIN','MOSTRADOR','COUNTER'))
  ), advisor_purchases as materialized (
    select f.* from facts f left join ordinary_advisors a on a.user_id=f.attributed_advisor_id
    where a.user_id is not null or (f.fact_origin='historical' and nullif(trim(f.advisor_name_snapshot),'') is not null
      and upper(trim(f.advisor_name_snapshot)) not in ('MASTER','WALK-IN','WALK IN','WALKIN','MOSTRADOR','COUNTER'))
  ), transitions as materialized (
    select distinct on(c.client_id) c.client_id,f.fact_key,f.purchased_at,f.purchased_on,f.attributed_advisor_id
    from company_firsts c join advisor_purchases f on f.client_id=c.client_id and f.purchased_at>c.purchased_at
    order by c.client_id,f.purchased_at,f.fact_key
  ), ambiguous as materialized (
    select i.client_id from firsts i join facts f on f.client_id=i.client_id and f.purchased_at=i.purchased_at
    group by i.client_id having count(distinct f.attributed_advisor_id)>1
    union
    select t.client_id from transitions t join advisor_purchases f on f.client_id=t.client_id and f.purchased_at=t.purchased_at
    group by t.client_id having count(distinct f.attributed_advisor_id)>1
  ), cohorts as materialized (
    select c.id as client_id,c.full_name as client_name,
      case when c.client_type='assigned' then 'alchemist' else 'influential' end as category,
      case when c.client_type='assigned' then 'direct_assigned' else 'own' end as origin,
      f.fact_key as first_fact_key,f.purchased_at as activation_at,f.purchased_on as first_purchase_on,f.attributed_advisor_id as advisor_id
    from firsts f join public.clients c on c.id=f.client_id join advisors a on a.id=f.attributed_advisor_id
    where c.client_type in ('assigned','own')
      and not exists(select 1 from company_firsts cf where cf.client_id=c.id)
      and not exists(select 1 from ambiguous x where x.client_id=c.id)
    union all
    select c.id,c.full_name,'alchemist','company_to_advisor_inferred',t.fact_key,t.purchased_at,t.purchased_on,t.attributed_advisor_id
    from transitions t join public.clients c on c.id=t.client_id join advisors a on a.id=t.attributed_advisor_id
    where not exists(select 1 from ambiguous x where x.client_id=c.id)
  ), cohort_clients as materialized (
    select c.*,
      count(f.fact_key) filter(where f.purchased_on>=p_month) as period_orders,
      count(f.fact_key) filter(where f.purchased_on>=p_month and f.fact_key<>c.first_fact_key) as period_repeat_orders,
      coalesce(sum(f.net_total_usd) filter(where f.purchased_on>=p_month),0) as period_revenue,
      count(f.fact_key) filter(where f.purchased_on>=v_previous and f.purchased_on<p_month) as previous_month_orders
    from cohorts c left join facts f on f.client_id=c.client_id and f.attributed_advisor_id=c.advisor_id
      and f.purchased_at>=c.activation_at and f.purchased_on>=v_cohort
    where c.first_purchase_on>=v_cohort and c.first_purchase_on<v_next
    group by c.client_id,c.client_name,c.category,c.origin,c.first_fact_key,c.activation_at,c.first_purchase_on,c.advisor_id
  ), cohort_metrics as materialized (
    select a.id as advisor_id,a.full_name as advisor_name,k.category,
      count(c.client_id) filter(where c.first_purchase_on>=p_month) as incorporation,
      count(c.client_id) filter(where c.first_purchase_on>=p_month and c.origin='company_to_advisor_inferred') as inferred_new,
      count(c.client_id) filter(where c.first_purchase_on<p_month) as older_pool,
      count(c.client_id) filter(where c.first_purchase_on<p_month and c.period_orders>0) as older_returned,
      100.0*count(c.client_id) filter(where c.first_purchase_on<p_month and c.period_orders>0)
        /nullif(count(c.client_id) filter(where c.first_purchase_on<p_month),0) as return_pct,
      100.0*avg(case when c.first_purchase_on<v_previous then ((previous_month_orders>0)::int+(period_orders>0)::int)::numeric/2
        when c.first_purchase_on<p_month then (period_orders>0)::int::numeric else null end) as regularity_pct,
      coalesce(sum(c.period_repeat_orders),0) as repeat_orders,coalesce(sum(c.period_revenue),0) as revenue
    from advisors a cross join (values ('alchemist'),('influential')) k(category)
    left join cohort_clients c on c.advisor_id=a.id and c.category=k.category
    group by a.id,a.full_name,k.category
  ), owners as materialized (
    select distinct on(f.client_id) f.client_id,f.attributed_advisor_id as advisor_id
    from facts f join advisors a on a.id=f.attributed_advisor_id join firsts i on i.client_id=f.client_id
    where f.purchased_on<p_month and i.purchased_on<v_base
      and not exists(select 1 from ambiguous x where x.client_id=f.client_id)
    order by f.client_id,f.purchased_at desc,f.fact_key desc
  ), portfolio_clients as materialized (
    select o.client_id,c.full_name as client_name,o.advisor_id,
      max(f.purchased_on) filter(where f.purchased_on<p_month) as last_purchase_on,
      count(f.fact_key) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month) as current_orders,
      coalesce(sum(f.net_total_usd) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month),0) as current_revenue,
      coalesce(sum(f.net_total_usd) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=v_previous and f.purchased_on<p_month),0) as prior_revenue,
      count(distinct f.purchased_on) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=p_month) as current_buy_days,
      count(f.fact_key) filter(where f.attributed_advisor_id=o.advisor_id and f.purchased_on>=v_previous and f.purchased_on<p_month) as prior_orders
    from owners o join public.clients c on c.id=o.client_id join facts f on f.client_id=o.client_id
    group by o.client_id,c.full_name,o.advisor_id
  ), strategic_metrics as materialized (
    select a.id as advisor_id,a.full_name as advisor_name,
      count(c.client_id) as mature_portfolio,
      count(c.client_id) filter(where c.current_orders>0) as current_active,
      count(c.client_id) filter(where c.prior_orders>0) as prior_active,
      count(c.client_id) filter(where c.prior_orders>0 and c.current_orders>0) as retained,
      100.0*count(c.client_id) filter(where c.prior_orders>0 and c.current_orders>0)/nullif(count(c.client_id) filter(where c.prior_orders>0),0) as continuity_pct,
      count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180) as dormant_60_180,
      count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180 and c.current_orders>0) as reactivated_60_180,
      100.0*count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180 and c.current_orders>0)
        /nullif(count(c.client_id) filter(where p_month-c.last_purchase_on between 60 and 180),0) as reactivation_pct,
      coalesce(sum(c.current_orders),0) as current_orders,coalesce(sum(c.prior_orders),0) as prior_orders,
      coalesce(sum(c.prior_revenue),0) as prior_revenue,coalesce(sum(c.current_revenue),0) as current_revenue,
      count(c.client_id) filter(where c.current_buy_days>=2) as multi_day_buyers,
      100.0*count(c.client_id) filter(where c.current_buy_days>=2)/nullif(count(c.client_id) filter(where c.current_orders>0),0) as multi_day_buyers_pct
    from advisors a left join portfolio_clients c on c.advisor_id=a.id group by a.id,a.full_name
  ), monthly as materialized (
    select date_trunc('month',f.purchased_at at time zone 'America/Caracas')::date as month_start,f.attributed_advisor_id as advisor_id,
      count(*) as orders,count(distinct f.client_id) as active_clients,sum(f.net_total_usd) as revenue
    from facts f join advisors a on a.id=f.attributed_advisor_id
    where extract(year from f.purchased_on)<extract(year from p_month) group by 1,2
  ), seasonal_samples as materialized (
    select extract(year from h.month_start)::int as year,h.advisor_id,
      p.orders as previous_orders,h.orders as current_orders,p.active_clients as previous_active,h.active_clients as current_active,
      p.revenue as previous_revenue,h.revenue as current_revenue
    from monthly h join monthly p on p.advisor_id=h.advisor_id and p.month_start=(h.month_start-interval '1 month')::date
    where extract(month from h.month_start)=extract(month from p_month) and p.orders>0 and p.revenue>0
  ), evidence as materialized (
    select c.client_id,c.client_name,c.advisor_id,c.category,to_jsonb(c) as metrics from cohort_clients c
    union all
    select c.client_id,c.client_name,c.advisor_id,'strategic',to_jsonb(c) from portfolio_clients c
  ), selected_evidence as materialized (
    select e.* from evidence e where p_full or (e.advisor_id=p_advisor and e.category=p_category)
  ), order_rows as (
    select e.category,e.advisor_id,e.client_id,f.fact_origin,f.source_record_id,f.source_control,f.purchased_on,f.net_total_usd,
      row_number() over(partition by e.category,e.advisor_id,e.client_id order by f.purchased_at,f.fact_key) as rn
    from selected_evidence e join facts f on f.client_id=e.client_id and f.attributed_advisor_id=e.advisor_id
      and f.purchased_on>=case when e.category='strategic' then v_previous else v_cohort end
  ), order_groups as (
    select category,advisor_id,client_id,jsonb_agg(to_jsonb(o)-'category'-'advisor_id'-'client_id'-'rn' order by rn) as orders
    from order_rows o where rn<=21 group by category,advisor_id,client_id
  ), evidence_page as (
    select e.*,coalesce(o.orders,'[]'::jsonb) as orders from selected_evidence e
    left join order_groups o using(category,advisor_id,client_id)
    order by e.client_name,e.client_id limit case when p_full then null else 50 end offset p_offset
  )
  select jsonb_build_object('period',p_month,'calculated_at',statement_timestamp(),'rule_version','awards-v2',
    'cohort_metrics',coalesce((select jsonb_agg(c order by advisor_name,category) from cohort_metrics c),'[]'::jsonb),
    'strategic_metrics',coalesce((select jsonb_agg(c order by advisor_name) from strategic_metrics c),'[]'::jsonb),
    'seasonal_samples',coalesce((select jsonb_agg(s order by year,advisor_id) from seasonal_samples s),'[]'::jsonb),
    'ambiguous_clients',(select count(*) from ambiguous),
    'evidence_total',(select count(*) from selected_evidence),
    'evidence',coalesce((select jsonb_agg(e order by client_name,client_id) from evidence_page e),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$
;
CREATE OR REPLACE FUNCTION app_private.crm_paid_products_subtotal_v1(p_order_id bigint)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select round(coalesce(sum(i.line_total_usd) filter (
    where i.crm_play_member_id is null and i.line_total_usd > 0
      and not app_private.crm_is_delivery_product_v1(p.name,p.sku)),0)
    * (1 - greatest(0,least(100,coalesce(nullif(o.extra_fields #>> '{pricing,discount_pct}','')::numeric,0)))/100),2)
  from public.orders o left join public.order_items i on i.order_id=o.id
  left join public.products p on p.id=i.product_id where o.id=p_order_id group by o.id;
$function$;
