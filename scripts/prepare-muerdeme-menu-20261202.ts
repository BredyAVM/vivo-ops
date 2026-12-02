import { approvedMenu, approvedUntrackedRecipe } from './data/muerdeme-menu-20261202.ts';
import { parseMenuDocument } from '../src/lib/brands/menu-model.ts';

/** Generates SQL for an explicitly authorized, empty-catalogue import. No network
 * access. Default ROLLBACK; --commit only changes the generated transaction end.
 * Existing data must be reviewed instead of overwritten or duplicated. */
export function prepareApprovedMenuSql(actorId: string, commit = false): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) throw new Error('Provide the authorized active administrator UUID.');
  for (const entry of approvedMenu) parseMenuDocument(entry.document);
  const literal = (value: unknown) => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
  const fingerprint = `(select md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by t.id), '')) from public.products t
    where not exists(select 1 from app_private.commercial_product_brands b where b.product_id=t.id and b.brand_code='muerdeme'))
    || (select md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by t.id), '')) from public.inventory_items t)
    || (select md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by t.id), '')) from public.inventory_movements t)`;
  return `begin isolation level read committed;
select set_config('request.jwt.claim.sub','${actorId}',true);
select set_config('muerdeme_import.before',${fingerprint},true);
set local role authenticated;
do $load$
declare seed jsonb; refs jsonb := '{}'::jsonb; ref record; doc jsonb; saved jsonb; entry uuid; variant jsonb;
  selection jsonb; revisions jsonb; quote jsonb; preview jsonb; text_doc text;
begin
  perform pg_advisory_xact_lock(hashtextextended('muerdeme-menu-drafts:v1',0));
  if not app_private.commercial_foundation_is_admin_v1() then raise exception 'Active administrator required'; end if;
  if (select sales_enabled from app_private.commercial_brands where code='muerdeme') is distinct from false
    then raise exception 'Sales must remain OFF'; end if;
  if exists(select 1 from app_private.muerdeme_menu_entries) then raise exception 'Catalogue is no longer empty: review existing entries; do not repeat the import'; end if;
  for seed in select value from jsonb_array_elements(${literal(approvedMenu)}) loop
    text_doc := (seed->'document')::text;
    for ref in select key,value from jsonb_each_text(refs) loop text_doc := replace(text_doc,ref.key,ref.value); end loop;
    doc := text_doc::jsonb;
    saved := public.admin_muerdeme_menu_save_v2(null,0,doc,gen_random_uuid(),'Menú comercial aprobado el 02/12/2026. Ventas cerradas; sin inventario por decisión de Administración.');
    entry := (saved->>'entryId')::uuid;
    refs := refs || jsonb_build_object(seed->>'entryId',entry);
    for variant in select value from jsonb_array_elements(doc->'variants') loop
      perform public.admin_muerdeme_inventory_recipe_save_v1(entry,variant->>'key',1,0,${literal(approvedUntrackedRecipe)},gen_random_uuid());
    end loop;
  end loop;
  -- Verify every saleable variant against server prices and its physical preview.
  for seed in select jsonb_build_object('entryId',r.entry_id,'document',r.document)
    from app_private.muerdeme_menu_revisions r where r.document->>'kind'<>'extra' loop
    doc := seed->'document'; entry := (seed->>'entryId')::uuid;
    for variant in select value from jsonb_array_elements(doc->'variants') loop
      selection := jsonb_build_object('entryId',entry,'variantKey',variant->>'key','removed','[]'::jsonb,'extras','[]'::jsonb,'friesUpgrade',null,'slots','[]'::jsonb);
      revisions := jsonb_build_object(entry,1);
      if variant->'burger'->'includedFries'->>'entryId' is not null then
        revisions := revisions || jsonb_build_object(variant->'burger'->'includedFries'->>'entryId',1);
      end if;
      quote := public.muerdeme_order_quote_v1(selection,revisions);
      if (quote->>'unitUsd')::numeric<>(variant->>'priceUsd')::numeric then raise exception 'Price mismatch'; end if;
      preview := public.muerdeme_inventory_preview_v1(selection,revisions);
      if preview->'snapshot'->>'status'<>'ready' or preview->'snapshot'->'lines'<>'[]'::jsonb then raise exception 'Unexpected inventory consumption'; end if;
      if doc->>'kind'='burger' then
        selection := jsonb_set(selection,'{extras}',(select jsonb_agg(jsonb_build_object('entryId',value->>'entryId','variantKey',value->>'variantKey','quantity',1)) from jsonb_array_elements(variant->'burger'->'extras')));
        for ref in select value->>'entryId' as id from jsonb_array_elements(variant->'burger'->'extras') loop revisions := revisions || jsonb_build_object(ref.id,1); end loop;
        quote := public.muerdeme_order_quote_v1(selection,revisions);
        if (quote->>'unitUsd')::numeric<>(variant->>'priceUsd')::numeric+2 then raise exception 'Extra price mismatch'; end if;
        preview := public.muerdeme_inventory_preview_v1(selection,revisions);
        if preview->'snapshot'->>'status'<>'ready' or preview->'snapshot'->'lines'<>'[]'::jsonb then raise exception 'Extras unexpectedly consume inventory'; end if;
      end if;
    end loop;
  end loop;
  if (select count(*) from app_private.muerdeme_menu_entries)<>8
    or (select count(*) from app_private.muerdeme_inventory_recipe_revisions where document->>'mode'='untracked')<>23
    or (select count(*) from app_private.muerdeme_menu_order_products)<>6
    or exists(select 1 from public.products p join app_private.muerdeme_menu_order_products m on m.product_id=p.id where p.is_active or p.inventory_enabled)
    then raise exception 'Unexpected import result'; end if;
end $load$;
reset role;
do $verify$ begin
  if current_setting('muerdeme_import.before') is distinct from (${fingerprint}) then raise exception 'VIVO or inventory changed during import; rolled back'; end if;
end $verify$;
select jsonb_build_object('salesEnabled',(select sales_enabled from app_private.commercial_brands where code='muerdeme'),
  'entries',(select count(*) from app_private.muerdeme_menu_entries),
  'untrackedRecipes',(select count(*) from app_private.muerdeme_inventory_recipe_revisions),
  'verifiedPrices',41,'existingProductsAndInventoryUnchanged',true) as result;
${commit ? 'commit' : 'rollback'};`;
}
