-- Version aligned with the migration applied through Supabase MCP.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Reuse immutable certificates, never browser prices or another order's receipt.
create function app_private.muerdeme_preserved_quote_v1(p_order_id bigint,p_certificate_id uuid,p_quote jsonb,p_reattach boolean default false)
returns jsonb language sql stable security invoker set search_path='' as $f$
 select c.quote from app_private.muerdeme_inventory_certificates c
 where (select app_private.muerdeme_order_reader_v1()) and c.id=p_certificate_id and c.order_id=p_order_id
   and c.quote=p_quote and c.snapshot->>'status'='ready'
   and (exists(select 1 from public.order_items i where i.id=c.order_item_id and i.order_id=c.order_id
     and i.product_id=(c.quote->>'productId')::bigint)
     -- The shared atomic writer may delete and recreate rows. Only a certificate
     -- detached in THIS transaction can move; older retired certificates cannot.
     or (p_reattach and c.order_item_id is null and c.xmin::text=pg_current_xact_id_if_assigned()::text));
$f$;
revoke all on function app_private.muerdeme_preserved_quote_v1(bigint,uuid,jsonb,boolean) from public,anon,service_role;
grant execute on function app_private.muerdeme_preserved_quote_v1(bigint,uuid,jsonb,boolean) to authenticated;

create or replace function public.muerdeme_inventory_preview_v1(p_selection jsonb,p_revisions jsonb,p_order_id bigint default null,p_certificate_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $f$
declare q jsonb;s jsonb;onhand jsonb;preserved boolean:=false;
begin
 if p_order_id is not null and p_certificate_id is not null then
   select c.quote into q from app_private.muerdeme_inventory_certificates c
    where c.id=p_certificate_id and c.order_id=p_order_id and c.quote->'selection'=p_selection and c.quote->'revisions'=p_revisions;
   q:=app_private.muerdeme_preserved_quote_v1(p_order_id,p_certificate_id,q,false);
   if q is not null then
     select snapshot into s from app_private.muerdeme_inventory_certificates where id=p_certificate_id;
     preserved:=true;
   end if;
 end if;
 if q is null then q:=public.muerdeme_order_quote_v1(p_selection,p_revisions);end if;
 if s is null then s:=app_private.muerdeme_inventory_snapshot_v1(q);end if;
 select coalesce(jsonb_agg(jsonb_build_object('inventoryItemId',i.id,'currentStock',i.current_stock_units)order by i.id),'[]'::jsonb)into onhand
  from public.inventory_items i where exists(select 1 from jsonb_array_elements(s->'lines')a where(a->>'inventoryItemId')::bigint=i.id);
 return jsonb_build_object('snapshot',s,'onHand',onhand,'quote',q,'preserved',preserved);
end;
$f$;

do $install$
declare definition text; anchor text:='v_canonical:=public.muerdeme_order_quote_v1(v_quote->''selection'',v_quote->''revisions'');';
begin
 definition:=pg_get_functiondef('app_private.muerdeme_order_item_guard_v1()'::regprocedure);
 if position(anchor in definition)=0 then raise exception 'Muérdeme commercial guard changed; review before installation';end if;
 definition:=replace(definition,anchor,$replacement$
  v_canonical:=app_private.muerdeme_preserved_quote_v1(new.order_id,
    (select (substring(a from 17)::jsonb->>'certificateId')::uuid from regexp_split_to_table(coalesce(new.notes,''),E'\n')a where a like '@muerdeme-stock|%' limit 1),v_quote,true);
  if v_canonical is null then v_canonical:=public.muerdeme_order_quote_v1(v_quote->'selection',v_quote->'revisions');end if;
 $replacement$);
 execute definition;
end;
$install$;
commit;
