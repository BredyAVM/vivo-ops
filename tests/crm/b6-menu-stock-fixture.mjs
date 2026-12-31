import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {user} from './b6-menu-fixture.mjs';

const home=new URL('../../',import.meta.url);
const read=f=>readFileSync(new URL(f,home),'utf8').replaceAll('\r','');
const fixture=n=>read('tests/brands/fixtures/inventory-'+n+'.sql');
function migration(prefix){
 const list=readdirSync(new URL('supabase/migrations/',home)).filter(n=>n.startsWith(prefix));
 assert.equal(list.length,1);
 return read('supabase/migrations/'+list[0]);
}
function part(sql,start,end){
 const i=sql.indexOf(start),j=sql.indexOf(end,i);
 assert.ok(i>=0&&j>i,start);
 return sql.slice(i,j);
}
function routine(prefix,name){
 const sql=migration(prefix),start=sql.indexOf('function app_private.'+name+'(');
 assert.ok(start>0);
 const body=sql.slice(sql.lastIndexOf('create ',start));
 const end=/as\s+(\$\w*\$)/i.exec(body)[1]+';';
 return part(body,'create ',end)+end;
}

// Equivalent to the B6 cycle stock setup, but use the certified MD diagnostics
// already installed by setupMenu instead of replacing them with the VIVO baseline.
export async function installMenuStock(db){
 assert.ok(db instanceof PGlite);
 const ledger=fixture('ledger-test-support');
 const ready=read('tests/inventory/ready-consumption.test.mts');
 await db.exec(`
   select set_config('request.jwt.claim.sub','${user(1)}',false);
   alter table orders add column sent_to_kitchen_by uuid;
   alter table public.clients add column if not exists fund_balance_usd numeric default 0,add column if not exists updated_at timestamptz;
   alter table crm_play_redemptions add column order_item_id bigint;
   create domain public.user_role as text;
   ${part(ledger,'create table public.inventory_planned_flows','create function app_private.inventory_item_is_initialized_v1')}
   alter table inventory_movements add column inventory_lot_id bigint;
   ${routine('20260807175917','inventory_apply_delta_v1')}
   ${routine('20260807175917','inventory_item_is_initialized_v1')}
   ${routine('20260807175917','inventory_guard_canonical_movement_v1')}
   create trigger inventory_guard_canonical_movement before insert or update or delete on inventory_movements
     for each row execute function app_private.inventory_guard_canonical_movement_v1();
   ${ledger.slice(ledger.indexOf('create function app_private.inventory_operation_result_v1'))}
   ${part(ready,'alter table public.inventory_items add column inventory_group','create function app_private.inventory_catalog_is_ready_v1')}
   ${part(ready,'create function app_private.inventory_record_order_issue_v1','insert into public.inventory_items')}
   alter table product_inventory_links add column deduction_stage text default 'kitchen';
   create table inventory_recipes(id bigint,output_inventory_item_id bigint,recipe_kind text,is_active boolean,output_quantity_units numeric);
   create table inventory_recipe_components(recipe_id bigint,input_inventory_item_id bigint,quantity_units numeric);
   alter table inventory_planned_flows add column capture_details jsonb default '{}';
   create table inventory_counts(id bigint primary key,parent_count_id bigint,count_kind text,status text);
   create table inventory_count_lines(inventory_count_id bigint,inventory_item_id bigint,movement_id bigint,line_status text);
   ${routine('20260808004429','inventory_item_has_accepted_opening_v1')}
   ${routine('20260809025321','inventory_catalog_is_ready_v1')}
   insert into inventory_items(id,name,unit_name,current_stock_units,inventory_group) values(116,'VIVO ensayo','UND',0,'raw');
   update inventory_items set current_stock_units=0,inventory_group=case when id=115 then 'beverages' else 'raw' end;
   select app_private.inventory_apply_delta_v1(gen_random_uuid(),id,'opening',100,'opening_balance',null,null,null,auth.uid(),null)
     from inventory_items;
   insert into inventory_counts values(1,null,'opening','accepted');
   insert into inventory_count_lines select 1,inventory_item_id,id,'accepted' from inventory_movements;
   update products set inventory_policy='direct',inventory_enabled=true where id=1;
   update product_inventory_links set deduction_stage='fulfillment' where product_id=222;
   insert into product_inventory_links values(1,116,1,1,'kitchen');
 `);
 for(const n of ['routes-existing','resolution-existing','commitment-existing','sale-existing'])await db.exec(fixture(n));
 await db.exec(read('tests/inventory/fixtures/capacity-base-existing.sql'));
 await db.exec('create function app_private.inventory_item_capacity_v1(bigint,timestamptz,bigint)returns jsonb language sql as $$select app_private.inventory_item_capacity_base_v1($1,$2,$3)$$;');
 for(const prefix of ['20261208193605','20261209145240','20261209150549','20261224133103'])await db.exec(migration(prefix));
 await db.exec(`create trigger inventory_order_sale_cutover_v1 after update of status on orders for each row execute function app_private.inventory_order_sale_cutover_trigger_v1();
  select set_config('request.jwt.claim.sub','${user(2)}',false);`);
}
