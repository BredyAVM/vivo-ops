-- Configurable menu adapters stay hidden from the ordinary VIVO catalog.
-- Their active menu revision, price, individual selection and campaign are
-- certified by the mandatory Muérdeme guard later in this same INSERT/UPDATE.
-- Do not reactivate the adapters or weaken the ordinary inactive-product rule.
begin;
set local lock_timeout='5s';

do $migration$
declare
  definition text;
  anchor text := 'not coalesce(product_row.is_active, false)';
  replacement text := $rule$not coalesce(product_row.is_active, false)
    and not (
      -- muerdeme_configured_adapter_v1: a marker alone never authorizes a price.
      caller_id is not null
      and product_row.extra_fields->>'commercial_brand'='muerdeme'
      and new.crm_play_member_id is null and new.crm_play_benefit_id is null
      and new.crm_play_benefit_upgrade_id is null and new.reward_grant_id is null
      and position('@muerdeme|' in coalesce(new.notes,''))>0
      and exists(select 1 from app_private.muerdeme_menu_order_products link
        where link.product_id=new.product_id)
    )$rule$;
begin
  if not exists(select 1 from pg_trigger
    where tgrelid='public.order_items'::regclass
      and tgname='zzz_muerdeme_order_item_guard' and tgenabled='O'
      and tgfoid='app_private.muerdeme_order_item_guard_v1()'::regprocedure) then
    raise exception 'Canonical Muérdeme item guard must be active';
  end if;
  definition:=pg_get_functiondef('app_private.crm_order_item_guard_v1()'::regprocedure);
  if strpos(definition,anchor)=0 or strpos(definition,'muerdeme_configured_adapter_v1')>0
    or (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 then
    raise exception 'CRM inactive-product implementation changed; audit before installing';
  end if;
  execute replace(definition,anchor,replacement);
end;
$migration$;
commit;
