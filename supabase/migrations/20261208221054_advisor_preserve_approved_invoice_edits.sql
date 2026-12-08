-- Keep the canonical atomic editor and all of its ownership/status/version checks.
-- Advisors can retain exact approved lines, not negotiate, copy, remove or resize
-- them. No table, column, grant, price backfill or commission recalculation.
set local lock_timeout = '5s';

do $migration$
declare
  definition text := replace(pg_get_functiondef(
    'app_private.update_order_core_atomic_v1(bigint,timestamptz,jsonb,jsonb)'::regprocedure
  ), chr(13), '');
  anchor text := E'  if v_is_master and not v_is_admin then\n    select coalesce(pg_catalog.array_agg(item.id), array[]::bigint[])\n    into v_preserved_approved_ids';
  approval_guard text := E'      and item.admin_price_override_usd is not null\n      and item.crm_play_member_id is null';
begin
  if position('Advisor exact approved-line retention' in definition) > 0 then
    raise exception 'Advisor approval retention already installed; inspect before replacing it.';
  end if;
  if position(anchor in definition) = 0 or position(approval_guard in definition) = 0 then
    raise exception 'Atomic approved-price guard changed; review before applying.';
  end if;
  definition := replace(definition, anchor,
    E'  -- Advisor exact approved-line retention; ownership/status checked above.\n  if not v_is_master and v_order.extra_fields ? ''event_budget'' then\n    v_extra := jsonb_set(v_extra, ''{event_budget}'', v_order.extra_fields->''event_budget'');\n  end if;\n  if not v_is_admin then\n    select coalesce(pg_catalog.array_agg(item.id), array[]::bigint[])\n    into v_preserved_approved_ids');
  definition := replace(definition, approval_guard, approval_guard || $guard$
      and (v_is_master or (
        v_order.attributed_advisor_id = v_uid
        and v_order.status::text in ('created','queued')
        and not coalesce(v_order.is_price_locked, false)
        and item.qty = (incoming.value ->> 'qty')::numeric
        and (to_jsonb(item)->>'reward_grant_id') is not distinct from (incoming.value->>'reward_grant_id')
        and (to_jsonb(item)->>'reward_purpose') is not distinct from (incoming.value->>'reward_purpose')
        and coalesce((to_jsonb(item)->>'reward_amount_usd')::numeric,0)
          = coalesce((incoming.value->>'reward_amount_usd')::numeric,0)
      ))$guard$);
  execute definition;
end;
$migration$;
