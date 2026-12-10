-- Use real deliveries. A normal sale of Dondys can carry a historical gift tag,
-- and a redeemed delivery coupon may be missing from those tags.
create or replace function app_private.crm_received_gift_last_month_v1(
  p_client_id bigint, p_starts_at timestamptz
) returns boolean language sql stable set search_path='' as $gift$
  with period as (
    select date_trunc('month',p_starts_at at time zone 'America/Caracas') as month_start
  )
  select exists (
    select 1 from public.orders o cross join period w
    where o.client_id=p_client_id and o.status='delivered'
      and (
        exists (select 1 from public.crm_play_redemptions r where r.order_id=o.id and r.status='redeemed'
          and r.redeemed_at >= (w.month_start-interval '1 month') at time zone 'America/Caracas'
          and r.redeemed_at < w.month_start at time zone 'America/Caracas')
        or (
          exists (select 1 from public.order_items i join public.products pr on pr.id=i.product_id
            where i.order_id=o.id and (i.reward_amount_usd>0 or (pr.type='gambit' and i.line_total_usd=0
              and coalesce(i.line_total_bs_snapshot,0)=0)))
          and exists (select 1 from public.order_events e where e.order_id=o.id and e.event='delivered'
            and e.created_at >= (w.month_start-interval '1 month') at time zone 'America/Caracas'
            and e.created_at < w.month_start at time zone 'America/Caracas')
        )
      )
  );
$gift$;
revoke all on function app_private.crm_received_gift_last_month_v1(bigint,timestamptz) from public, anon, authenticated;

do $migration$
declare
  fn regprocedure;
  definition text;
  anchor text;
begin
  -- Apply to automatic selection. The audited manual inclusion action remains
  -- available for explicitly approved exceptions.
  foreach fn in array array['public.crm_rebuild_play_members_v1(bigint)'::regprocedure,
    'app_private.crm_revision_candidates_v1(bigint,jsonb)'::regprocedure] loop
    definition := pg_get_functiondef(fn);
    anchor := 'and not app_private.crm_had_excluded_offer_v1(metric.client_id,play_row.starts_at,';
    if strpos(definition,anchor)=0 then raise exception 'Missing audience filter in %',fn; end if;
    execute replace(definition,anchor,$body$and (rules->>'exclude_previous_month_gifts' is distinct from 'true'
      or not app_private.crm_received_gift_last_month_v1(metric.client_id,play_row.starts_at))
    $body$ || anchor);
  end loop;

  definition := pg_get_functiondef('public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure);
  anchor := 'if p_rules->>''_previous_list_only''=''true'' then';
  if strpos(definition,anchor)=0 then raise exception 'Missing published cut option'; end if;
  -- Keep audited individual exceptions when the administrator reapplies
  -- the gift filter during a full audience refresh.
  definition := replace(definition,$match$m.benefit_status in ('reserved','redeemed')$match$,
    $replacement$m.benefit_status in ('reserved','redeemed')
      or (rules->>'exclude_previous_month_gifts'='true' and m.decision_snapshot->>'manual_inclusion'='true'
        and app_private.crm_received_gift_last_month_v1(m.client_id,play_row.starts_at))$replacement$);
  execute replace(definition,anchor,$body$if p_rules->>'_gift_filter_only'='true' then
    rules := play_row.rules_snapshot || jsonb_build_object('exclude_previous_month_gifts',true);
    select coalesce(jsonb_agg(jsonb_build_object('client_id',m.client_id) order by m.client_id),'[]'::jsonb)
    into candidates from public.crm_play_members m
    where m.play_id=p_play_id and m.workflow_status<>'removed'
      and (m.decision_snapshot->>'manual_inclusion'='true'
        or not app_private.crm_received_gift_last_month_v1(m.client_id,play_row.starts_at));
  elsif p_rules->>'_previous_list_only'='true' then$body$);

  -- Restore the audited insertion path for individual additions. Do not permit
  -- ordinary inserts, new redemptions or edits of frozen purchase history.
  definition := pg_get_functiondef('app_private.crm_play_member_guard_v1()'::regprocedure);
  anchor := 'if tg_op = ''INSERT'' and play_status <> ''draft'' and not (';
  if strpos(definition,anchor)=0 then raise exception 'Missing membership guard'; end if;
  execute replace(definition,anchor,$body$if tg_op='INSERT' and play_status in ('frozen','active','paused')
    and pg_catalog.current_setting('app.crm_play_amendment_context',true)='member_add'
    and new.decision_snapshot->>'manual_inclusion'='true'
    and new.workflow_status='pending' and new.benefit_status='available'
    and exists (
      select 1 from public.user_roles where user_id=auth.uid() and role='admin'
    ) then
    return new;
  end if;

  $body$ || anchor);
end;
$migration$;
