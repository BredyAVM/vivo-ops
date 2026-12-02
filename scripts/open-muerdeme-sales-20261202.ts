import { approvedMenu } from './data/muerdeme-menu-20261202.ts';

/** One-time, operator-reviewed launch SQL, not a schema migration or application
 * endpoint. No network access; rolls back unless the caller explicitly commits.
 * The database operator needs authority to update the private brand gate.
 * All customer-facing reads/quotes run as authenticated, never as service_role.
 */
export function openMuerdemeSalesSql(actors: { admin: string; advisor: string; master: string; counter: string }, commit = false): string {
  for (const actor of Object.values(actors)) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)) throw new Error('Provide verified active role UUIDs.');
  }
  if (Object.keys(actors).sort().join(',') !== 'admin,advisor,counter,master') throw new Error('All four sales roles are required.');
  const literal = (value: unknown) => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
  const fingerprint = `(select md5(coalesce(string_agg(to_jsonb(p)::text,'|' order by p.id),'')) from public.products p)
    || (select md5(coalesce(string_agg(to_jsonb(i)::text,'|' order by i.id),'')) from public.inventory_items i)
    || (select count(*)::text from public.orders) || ':' || (select count(*)::text from public.order_items)
    || ':' || (select count(*)::text from public.payment_reports) || ':' || (select count(*)::text from public.inventory_movements)`;
  return `begin isolation level repeatable read;
set local lock_timeout='5s';
set local statement_timeout='30s';
select set_config('request.jwt.claim.sub','${actors.admin}',true);
select set_config('muerdeme_open.before',${fingerprint},true);
select code from app_private.commercial_brands where code='muerdeme' for update;
do $preflight$
declare seed jsonb; actual jsonb; doc text; refs jsonb:='{}'; ref record; policy record;
begin
  if app_private.commercial_foundation_is_admin_v1() is not true then raise exception 'Active administrator required'; end if;
  if (select sales_enabled from app_private.commercial_brands where code='muerdeme') is distinct from false then
    raise exception 'One-time opening requires sales OFF; review current state instead of replaying'; end if;
  if (select count(*) from app_private.muerdeme_menu_entries)<>8
    or (select count(*) from app_private.muerdeme_menu_revisions)<>8
    or (select count(*) from app_private.muerdeme_menu_order_products)<>6
    or (select count(*) from app_private.muerdeme_inventory_recipe_revisions)<>23 then
    raise exception 'Catalogue changed since approval; audit again'; end if;
  -- Resolve actual IDs by the approved unique names; do not copy IDs from another project.
  for seed in select value from jsonb_array_elements(${literal(approvedMenu)}) loop
    select jsonb_build_object('id',entry_id,'document',document) into strict actual
      from app_private.muerdeme_menu_revisions where document->>'name'=seed->'document'->>'name' and revision=1;
    refs:=refs||jsonb_build_object(seed->>'entryId',actual->>'id');
  end loop;
  for seed in select value from jsonb_array_elements(${literal(approvedMenu)}) loop
    doc:=(seed->'document')::text;
    for ref in select key,value from jsonb_each_text(refs) loop doc:=replace(doc,ref.key,ref.value); end loop;
    if not exists(select 1 from app_private.muerdeme_menu_revisions where entry_id=(refs->>(seed->>'entryId'))::uuid
      and revision=1 and document=doc::jsonb) then raise exception 'Approved menu mismatch'; end if;
  end loop;
  if exists(select 1 from app_private.muerdeme_inventory_recipe_revisions where document->>'mode' is distinct from 'untracked'
    or document->'lines' is distinct from '[]'::jsonb or menu_revision<>1 or revision<>1) then raise exception 'Unexpected physical inventory recipe'; end if;
  if exists(select 1 from public.products p join app_private.muerdeme_menu_order_products m on m.product_id=p.id
    where p.is_active or p.inventory_enabled or p.inventory_policy<>'none' or p.commission_mode<>'fixed_item' or p.commission_value<>0)
    then raise exception 'Unsafe generic catalogue adapter'; end if;
  select * into strict policy from app_private.commercial_incentive_policy_revisions where brand_code='muerdeme' order by revision desc limit 1;
  if policy.revision<>1 or policy.first_order_usd<>0.30 or policy.recurrent_order_usd<>0.20 or policy.requires_burger is not true then
    raise exception 'Incentive policy differs from approved launch'; end if;
end $preflight$;
-- Only this flag changes. It is invisible to other sessions until COMMIT.
update app_private.commercial_brands set sales_enabled=true where code='muerdeme' and sales_enabled=false;
set local role authenticated;
do $roles$
declare actor record; result jsonb; row jsonb; graph jsonb; entry jsonb; variant jsonb; revisions jsonb;
  selection jsonb; quote jsonb; preview jsonb; cases integer;
begin
  for actor in select key,value from jsonb_each_text(${literal(actors)}) loop
    perform set_config('request.jwt.claim.sub',actor.value,true);
    if public.has_role(actor.key) is not true then raise exception 'Actor lacks requested role: %',actor.key; end if;
    result:=public.muerdeme_order_menu_search_v1('',null,1);
    if result->'salesEnabled' is distinct from 'true'::jsonb or jsonb_array_length(result->'rows')<>6 then raise exception 'Menu not visible for %',actor.key; end if;
    cases:=0;
    for row in select value from jsonb_array_elements(result->'rows') loop
      graph:=public.muerdeme_order_menu_graph_v1((row->>'entryId')::uuid);
      select value into strict entry from jsonb_array_elements(graph->'entries') where value->>'entryId'=row->>'entryId';
      for variant in select value from jsonb_array_elements(entry->'document'->'variants') loop
        revisions:=jsonb_build_object(row->>'entryId',1);
        if variant->'burger'->'includedFries'->>'entryId' is not null then
          revisions:=revisions||jsonb_build_object(variant->'burger'->'includedFries'->>'entryId',1);
        end if;
        selection:=jsonb_build_object('entryId',row->>'entryId','variantKey',variant->>'key','removed','[]'::jsonb,'extras','[]'::jsonb,'friesUpgrade',null,'slots','[]'::jsonb);
        quote:=public.muerdeme_order_quote_v1(selection,revisions);
        if (quote->>'unitUsd')::numeric is distinct from (variant->>'priceUsd')::numeric then raise exception 'Price mismatch for %',actor.key; end if;
        preview:=public.muerdeme_inventory_preview_v1(selection,revisions);
        if preview->'snapshot'->>'status' is distinct from 'ready' or preview->'snapshot'->'lines' is distinct from '[]'::jsonb then raise exception 'Unexpected stock preview'; end if;
        cases:=cases+1;
        if entry->'document'->>'kind'='burger' then
          revisions:=revisions||(select jsonb_object_agg(value->>'entryId',1) from jsonb_array_elements(variant->'burger'->'extras'));
          selection:=jsonb_set(selection,'{extras}',(select jsonb_agg(jsonb_build_object('entryId',value->>'entryId','variantKey',value->>'variantKey','quantity',1)) from jsonb_array_elements(variant->'burger'->'extras')));
          selection:=jsonb_set(selection,'{removed}',coalesce((select jsonb_agg(value->>'key') from jsonb_array_elements(variant->'burger'->'ingredients') where value->'removable'='true'::jsonb),'[]'::jsonb));
          quote:=public.muerdeme_order_quote_v1(selection,revisions);
          if (quote->>'unitUsd')::numeric is distinct from (variant->>'priceUsd')::numeric+2 then raise exception 'Extra/removal price mismatch'; end if;
          preview:=public.muerdeme_inventory_preview_v1(selection,revisions);
          if preview->'snapshot'->>'status' is distinct from 'ready' or preview->'snapshot'->'lines' is distinct from '[]'::jsonb then raise exception 'Extras consume stock'; end if;
          cases:=cases+1;
        end if;
      end loop;
    end loop;
    if cases<>41 then raise exception 'Incomplete role verification'; end if;
  end loop;
end $roles$;
reset role;
do $unchanged$ begin
  if current_setting('muerdeme_open.before') is distinct from (${fingerprint}) then raise exception 'Unexpected catalogue, stock or commercial writes'; end if;
end $unchanged$;
select jsonb_build_object('salesEnabled',true,'rolesVerified',4,'priceAndStockChecks',164,
  'saleableEntries',6,'newTestOrders',0,'newTestPayments',0,'inventoryUnchanged',true,'committed',${commit}) as result;
${commit ? 'commit' : 'rollback'};`;
}
