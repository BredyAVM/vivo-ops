import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const migration = 'supabase/migrations/20261208193605_inventory_raw_consumption_on_ready_v1.sql';
const admin = '00000000-0000-4000-8000-000000000001';
const advisor = '00000000-0000-4000-8000-000000000002';
test('raw consumption at ready and physical exit share one authoritative movement ledger', async t => {
  const db = new PGlite();
  try {
    for (const name of ['foundation-schema','inventory-menu-schema','inventory-ledger-test-support','inventory-diagnostics-baseline','inventory-routes-existing','inventory-resolution-existing','inventory-commitment-existing','inventory-sale-existing']) {
      await db.exec(readFileSync(`tests/brands/fixtures/${name}.sql`, 'utf8'));
    }
    await db.exec(`grant usage on schema app_private to authenticated;
      alter table public.inventory_items add column inventory_group text default 'other';
      alter table public.inventory_planned_flows add column resolved_by_user_id uuid,add column resolved_at timestamptz,add column updated_at timestamptz;
      create unique index test_operation_line on public.inventory_movements(operation_id,inventory_item_id,movement_type,coalesce(reversal_of_movement_id,0)) where operation_id is not null;
      create table public.test_inventory_issues(order_id bigint,kind text,stage text,payload jsonb,resolved boolean default false);
      create function app_private.inventory_catalog_is_ready_v1()returns boolean language sql as $$select true$$;
      create function app_private.inventory_record_order_issue_v1(bigint,text,text,text,text,text,uuid,jsonb)returns void language sql as $$insert into public.test_inventory_issues(order_id,kind,stage,payload)values($1,$2,$3,$8)$$;
      create function app_private.inventory_resolve_order_issue_v1(bigint,text,text,bigint,text)returns void language sql as $$update public.test_inventory_issues set resolved=true where order_id=$1 and kind=$2$$;
      insert into public.inventory_items(id,name,unit_name,current_stock_units,inventory_group) values(1,'Crudo','UND',200,'raw'),(2,'Bebida','UND',20,'beverages'),(3,'Salsa','UND',10,'sauces'),(4,'Prefrito','servicio',10,'prefried');
      update public.products set inventory_enabled=true,inventory_policy='direct',inventory_configuration_status='ready';
      insert into public.product_inventory_links values(1,1,1,25),(2,2,1,1),(3,3,1,1),(4,4,1,1);
      insert into public.product_components values(5,1,2,'fixed',false,true),(5,2,1,'fixed',false,true);
      update public.products set inventory_policy='components' where id=5;
      delete from public.order_items;delete from public.orders;`);
    await db.exec(readFileSync(migration,'utf8'));
    await db.exec(`create trigger inventory_order_sale_cutover_v1 after update of status on public.orders for each row execute function app_private.inventory_order_sale_cutover_trigger_v1();`);
    const one = async <T = unknown>(sql: string,args: unknown[] = []) => (await db.query<{v:T}>(sql,args)).rows[0]?.v;
    const auth = async (who=admin,role='authenticated') => { await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[who]);await db.exec('set role '+role); };
    let seq=100;
    const order = async (fulfillment='delivery',lines=[[1,2],[2,2],[3,1]]) => {
      await auth(); const id=++seq;
      await db.query(`insert into public.orders(id,client_id,status,fulfillment,source,created_by_user_id,last_modified_by)values($1,1,'in_kitchen',$2,'advisor',$3,$3)`,[id,fulfillment,admin]);
      for(const [product,qty] of lines) await db.query('insert into public.order_items(id,order_id,product_id,qty)values($1,$2,$3,$4)',[++seq,id,product,qty]);
      await db.exec('reset role');await one('select app_private.inventory_materialize_order_commitment_v1($1,$2)as v',[id,admin]);await auth();return id;
    };
    const state = (id:number,status:string) => db.query('update public.orders set status=$2 where id=$1',[id,status]);
    const stock = async (id=1) => Number(await one('select current_stock_units as v from public.inventory_items where id=$1',[id]));
    const consumption = async (id:number,item=1) => {await db.exec('reset role');const n=Number(await one("select coalesce(-sum(quantity_units),0)as v from public.inventory_movements where order_id=$1 and inventory_item_id=$2 and movement_type='sale_out'",[id,item]));await auth();return n;};
    await t.test('ready consumes raw only; a physical count followed by dispatch/delivery never consumes it twice',async()=>{
      const id=await order();await state(id,'ready');assert.equal(await stock(),150);assert.equal(await stock(2),20);assert.equal(await stock(3),10);
      await db.exec('reset role');assert.equal(await one("select count(*)::int as v from public.inventory_planned_flows where order_id=$1 and inventory_item_id=1 and status='active'",[id]),0);
      await one('select app_private.inventory_materialize_order_commitment_v1($1,$2)as v',[id,admin]);
      assert.equal(await one("select count(*)::int as v from public.inventory_planned_flows where order_id=$1 and inventory_item_id=1 and status='active'",[id]),0);
      // New physical count: a count reset must not erase the order's consumption.
      await db.query('update public.inventory_items set current_stock_units=150 where id=1');await auth();
      await state(id,'out_for_delivery');assert.equal(await stock(),150);assert.equal(await stock(2),18);assert.equal(await stock(3),9);
      await state(id,'delivered');assert.equal(await stock(),150);assert.equal(await consumption(id),50);assert.equal(await consumption(id,2),2);
    });
    await t.test('pickup retains beverages until delivered and ready retries write no duplicate movements',async()=>{
      const id=await order('pickup');const raw=await stock(),drinks=await stock(2);
      await state(id,'ready');await state(id,'ready');await state(id,'in_kitchen');await state(id,'ready');
      assert.equal(await stock(),raw-50);assert.equal(await stock(2),drinks);
      await state(id,'delivered');assert.equal(await stock(),raw-50);assert.equal(await stock(2),drinks-2);
    });
    await t.test('a positive amendment consumes only the additional raw units at the next ready',async()=>{
      const id=await order('pickup',[[1,1]]);await state(id,'ready');
      await state(id,'in_kitchen');await db.query('update public.order_items set qty=2 where order_id=$1',[id]);
      await db.exec('reset role');await one('select app_private.inventory_materialize_order_commitment_v1($1,$2)as v',[id,admin]);await auth();
      await state(id,'ready');assert.equal(await consumption(id),50);await state(id,'delivered');assert.equal(await consumption(id),50);
    });
    await t.test('cancelled prepared orders never return cooked product to raw inventory',async()=>{
      const id=await order('pickup',[[1,1]]);await state(id,'ready');const raw=await stock();await state(id,'cancelled');assert.equal(await stock(),raw);
      await state(id,'in_kitchen');await state(id,'ready');assert.equal(await stock(),raw);assert.equal(await consumption(id),25);
    });
    await t.test('skipping ready still consumes once at exit and later status regression cannot double it',async()=>{
      const id=await order('delivery',[[1,1],[2,1]]);await state(id,'out_for_delivery');await state(id,'delivered');assert.equal(await consumption(id),25);
      await state(id,'ready');assert.equal(await consumption(id),25);
    });
    await t.test('already-ready orders at cutover retain the exit fallback without a historical backfill',async()=>{
      const id=await order('pickup',[[1,1],[2,1]]);
      await db.exec('reset role');
      await db.exec('alter table public.orders disable trigger inventory_order_sale_cutover_v1');
      await state(id,'ready');
      await db.exec('alter table public.orders enable trigger inventory_order_sale_cutover_v1');
      await auth();assert.equal(await consumption(id),0);
      await state(id,'delivered');assert.equal(await consumption(id),25);assert.equal(await consumption(id,2),1);
      await state(id,'in_kitchen');await state(id,'delivered');assert.equal(await consumption(id),25);
    });
    await t.test('combos decompose raw and drink; prefried/sauce stock keeps physical-exit timing',async()=>{
      const id=await order('delivery',[[5,1],[4,1]]);await state(id,'ready');assert.equal(await consumption(id),50);assert.equal(await consumption(id,2),0);assert.equal(await consumption(id,4),0);
      await state(id,'out_for_delivery');assert.equal(await consumption(id),50);assert.equal(await consumption(id,2),1);assert.equal(await consumption(id,4),1);
    });
    await t.test('shortage allows negative raw stock, and an invalid configuration alerts without blocking ready',async()=>{
      const id=await order('pickup',[[1,100]]);await state(id,'ready');assert.ok(await stock()<0);assert.equal(await consumption(id),2500);
      const bad=await order('pickup',[[1,1]]);await db.exec('reset role');await db.exec('update public.inventory_items set is_active=false where id=1');await auth();
      await state(bad,'ready');assert.equal(await consumption(bad),0);
      await db.exec('reset role');assert.equal(await one("select count(*)::int as v from public.test_inventory_issues where order_id=$1 and stage='order_prepared' and not resolved",[bad]),1);
      await db.exec('update public.inventory_items set is_active=true where id=1');await auth();await state(bad,'delivered');assert.equal(await consumption(bad),25);
      await db.exec('reset role');assert.equal(await one('select count(*)::int as v from public.test_inventory_issues where order_id=$1 and not resolved',[bad]),0);
    });
    await t.test('advisor/anonymous direct consumption is forbidden; payment records remain unchanged',async()=>{
      const id=await order('pickup',[[1,1]]);await state(id,'ready');await auth(advisor);
      await assert.rejects(()=>one('select public.inventory_commit_order_sale_v1($1,$2,null)as v',[randomUUID(),id]),/Solo/);
      await auth('', 'anon');await assert.rejects(()=>one('select public.inventory_commit_order_sale_v1($1,$2,null)as v',[randomUUID(),id]),/permission|Autenticación/);
      await db.exec('reset role');assert.equal(await one('select count(*)::int as v from public.order_payments'),1);assert.equal(await one('select count(*)::int as v from public.advisor_commission_closures'),1);
    });
  } finally {await db.close();}
});
