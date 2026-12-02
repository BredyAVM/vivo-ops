-- Block 14: derived VIVO scope, not another ledger or customer catalogue.
-- Applied version aligned with the production migration history.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- Keep every existing field, row and permission of the shared facts source.
-- One computed column lets its existing readers use the same visibility for
-- both scopes, without an advisor's item RLS hiding another operator's brand.
-- No table column, financial writer or historical record is changed.
do $scope$
declare definition text;
begin
  definition := pg_get_viewdef('public.commercial_order_facts'::regclass,true);
  if definition like '%vivo_scope%' then
    raise exception 'Commercial facts scope is already installed; review before replacing.';
  end if;
  execute 'create or replace view public.commercial_order_facts as select f.*, '
    || $sql$
    case when f.fact_origin='live' and exists (
      select 1 from public.order_items mi join public.products mp on mp.id=mi.product_id
      where mi.order_id=f.source_record_id and mp.extra_fields->>'commercial_brand'='muerdeme'
    ) then (
      select jsonb_build_object(
        'net', round(coalesce(sum(greatest(i.line_total_usd,0)) filter (
          where coalesce(p.extra_fields->>'commercial_brand','vivo')<>'muerdeme'
            and not (coalesce(p.name,'') ilike '%delivery%' or coalesce(p.sku,'') ~* '(^|_)DEL(IV)?(_|$)')
        ),0) * least(1,greatest(0,f.net_total_usd/nullif(sum(greatest(i.line_total_usd,0)),0))),2),
        'gifts', to_jsonb(array_remove(array[
          case when bool_or(coalesce(p.extra_fields->>'commercial_brand','vivo')<>'muerdeme' and (
            p.type::text='gambit' or i.crm_play_member_id is not null
            or i.reward_grant_id is not null and i.reward_purpose='customer_gift'
              and exists(select 1 from public.advisor_reward_uses u where u.order_item_id=i.id and u.status='used')
            or lower(i.product_name_snapshot) ~ '(obsequio|regalo|premio|degustaci|donativo|(^|[^a-z0-9])(obs|obsq)([^a-z0-9]|$))'
          )) then 'obsequio'::text end,
          case when bool_or(coalesce(p.extra_fields->>'commercial_brand','vivo')<>'muerdeme'
            and lower(i.product_name_snapshot) like '%dondy%') then 'dondys'::text end
        ],null))
      ) from public.order_items i left join public.products p on p.id=i.product_id
      where i.order_id=f.source_record_id
    ) else null::jsonb end as vivo_scope
    from (
    $sql$ || regexp_replace(definition,';\s*$','') || ') f';
end;
$scope$;

create view public.commercial_vivo_order_facts
with (security_invoker=true) as
select fact_key,fact_origin,source_record_id,source_control,client_id,purchased_at,
  attributed_advisor_id,advisor_name_snapshot,fulfillment,
  case when vivo_scope is null then event_kind
    when coalesce((vivo_scope->>'net')::numeric,0)>0 then 'purchase'::text else 'gift_only'::text end as event_kind,
  case when vivo_scope is null then net_total_usd else coalesce((vivo_scope->>'net')::numeric,0) end as net_total_usd,
  case when vivo_scope is null then gift_tags
    else array(select jsonb_array_elements_text(vivo_scope->'gifts')) end as gift_tags
from public.commercial_order_facts
where vivo_scope is null or coalesce((vivo_scope->>'net')::numeric,0)>0
  or jsonb_array_length(vivo_scope->'gifts')>0;
revoke all on public.commercial_vivo_order_facts from public,anon,authenticated,service_role;
grant select on public.commercial_vivo_order_facts to authenticated,service_role;
comment on view public.commercial_vivo_order_facts is
  'VIVO CRM/goals only. Shared facts and invoices remain intact. Historical/VIVO-only unchanged; mixed uses VIVO merchandise at the saved order discount ratio, excluding shared delivery/tax. Included combo drinks are not separate VIVO sales.';

-- Audited consumers only; retain signatures, authorization and ACLs.
do $consumers$
declare signature text; definition text;
begin
  foreach signature in array array[
    'public.crm_client_metrics_v1(integer,timestamptz)',
    'public.crm_master_client_profile_v1(bigint,integer,integer,timestamptz)',
    'app_private.crm_clients_with_products_v1(jsonb,timestamptz)',
    'public.advisor_goal_commercial_metrics_v1(date,date)',
    'public.advisor_goal_current_commercial_metric_v1(date,date)',
    'public.admin_award_evaluation_preview_v1(date,uuid,text,integer)',
    'app_private.award_facts_capture_v2(date,uuid,text,integer,boolean)'
  ] loop
    definition:=pg_get_functiondef(signature::regprocedure);
    if strpos(definition,'public.commercial_order_facts')=0 then
      raise exception 'Audited consumer changed: %',signature;
    end if;
    definition:=replace(definition,'public.commercial_order_facts','public.commercial_vivo_order_facts');
    if signature like '%crm_clients_with_products%' then
      if strpos(definition,'where i.product_id=any(ids) and i.qty>0')=0 then
        raise exception 'Purchased-product filter changed';
      end if;
      definition:=replace(definition,'where i.product_id=any(ids) and i.qty>0',
        $q$where i.product_id=any(ids) and i.qty>0 and not exists(select 1 from public.products bp where bp.id=i.product_id and bp.extra_fields->>'commercial_brand'='muerdeme')$q$);
    end if;
    execute definition;
  end loop;
end;
$consumers$;

-- Existing fast CRM follow-up source: same columns and permissions.
create or replace view app_private.crm_live_purchase_facts_v1
with (security_invoker=true) as
select f.client_id,f.fact_origin,f.event_kind,f.purchased_at,f.net_total_usd,
  o.created_at as recorded_at,o.id as order_id
from public.commercial_vivo_order_facts f
join public.orders o on f.fact_origin='live' and o.id=f.source_record_id
where f.event_kind='purchase' and f.net_total_usd>0;

-- Existing VIVO campaign minimum excludes Muérdeme, including fries/extras.
do $minimum$
declare definition text;
begin
  definition:=pg_get_functiondef('app_private.crm_paid_products_subtotal_v1(bigint)'::regprocedure);
  if strpos(definition,'where i.crm_play_member_id is null and i.line_total_usd > 0')=0 then
    raise exception 'CRM minimum no longer matches the audited definition';
  end if;
  execute replace(definition,'where i.crm_play_member_id is null and i.line_total_usd > 0',
    $q$where i.crm_play_member_id is null and i.line_total_usd > 0
      and coalesce(p.extra_fields->>'commercial_brand','vivo')<>'muerdeme'$q$);
end;
$minimum$;
commit;
