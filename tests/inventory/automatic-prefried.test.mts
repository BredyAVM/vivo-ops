import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const migration='supabase/migrations/20261209145240_inventory_automatic_prefried_consumption_v1.sql';
const admin='00000000-0000-4000-8000-000000000001';
test('automatic prefried consumption uses physical stock once and preserves master visibility',async t=>{
 const db=new PGlite();
 try {
  for(const name of ['foundation-schema','inventory-menu-schema','inventory-ledger-test-support','inventory-diagnostics-baseline','inventory-routes-existing','inventory-resolution-existing','inventory-commitment-existing','inventory-sale-existing'])
   await db.exec(readFileSync('tests/brands/fixtures/'+name+'.sql','utf8'));
  await db.exec("grant usage on schema app_private to authenticated;"+
   "alter table inventory_items add column inventory_group text default 'other';"+
   "alter table product_inventory_links add column deduction_stage text default 'kitchen';"+
   "alter table inventory_planned_flows add column resolved_by_user_id uuid,add column resolved_at timestamptz,add column updated_at timestamptz;"+
   "create unique index test_operation_line on inventory_movements(operation_id,inventory_item_id,movement_type,coalesce(reversal_of_movement_id,0)) where operation_id is not null;"+
   "create table inventory_recipes(id bigint,output_inventory_item_id bigint,recipe_kind text,is_active boolean,output_quantity_units numeric);"+
   "create table inventory_recipe_components(recipe_id bigint,input_inventory_item_id bigint,quantity_units numeric);"+
   "create table order_timeline_events(id bigint generated always as identity,order_id bigint,order_number text,event_type text,event_group text,title text,message text,severity text,actor_user_id uuid,payload jsonb);"+
   "create table order_timeline_event_recipients(event_id bigint,target_role text,target_user_id uuid,requires_action boolean);"+
   "create table test_inventory_issues(order_id bigint,kind text,stage text,payload jsonb);"+
   "create function app_private.inventory_catalog_is_ready_v1()returns boolean language sql as $$select true$$;"+
   "create function app_private.inventory_record_order_issue_v1(bigint,text,text,text,text,text,uuid,jsonb)returns void language sql as $$insert into test_inventory_issues values($1,$2,$3,$8)$$;"+
   "create function app_private.inventory_resolve_order_issue_v1(bigint,text,text,bigint,text)returns void language sql as $$select$$;"+
   "create function app_private.inventory_item_capacity_v1(bigint,timestamptz,bigint)returns jsonb language sql as $$select jsonb_build_object('status','available','available_without_affecting_commitments',current_stock_units,'available_without_incoming',current_stock_units)from public.inventory_items where id=$1$$;"+
   "insert into inventory_items(id,name,unit_name,current_stock_units,inventory_group)values(1,'Crudo','UND',0,'raw'),(2,'Bebida','UND',20,'beverages'),(3,'Salsa','UND',10,'sauces'),(4,'Prefrito','servicio',2,'prefried');"+
   "insert into inventory_recipes values(1,4,'production',true,1);insert into inventory_recipe_components values(1,1,25);"+
   "update products set inventory_enabled=true,inventory_policy='direct',inventory_configuration_status='ready',allows_half_service=true;"+
   "insert into product_inventory_links values(1,1,1,25,'kitchen'),(2,2,1,1,'fulfillment'),(3,3,1,1,'fulfillment'),(4,4,1,1,'fulfillment'),(6,1,1,25,'fulfillment');"+
   "insert into product_components values(5,1,2,'fixed',false,true),(5,2,1,'fixed',false,true);update products set inventory_policy='components' where id=5;"+
   "delete from order_items;delete from orders;");
  await db.exec(readFileSync('supabase/migrations/20261208193605_inventory_raw_consumption_on_ready_v1.sql','utf8'));
  await db.exec(readFileSync(migration,'utf8'));
  await db.exec(readFileSync('tests/inventory/fixtures/capacity-base-existing.sql','utf8'));
  await db.exec('create or replace function app_private.inventory_item_capacity_v1(bigint,timestamptz,bigint)returns jsonb language sql as $$select app_private.inventory_item_capacity_base_v1($1,$2,$3)$$;');
  await db.exec(readFileSync('tests/inventory/fixtures/reporting-test-support.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/20261209150549_inventory_protect_pending_prefried_commitments_v1.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/20261209151833_inventory_dated_coverage_plan_v1.sql','utf8'));
  await db.exec("create trigger inventory_order_sale_cutover_v1 after update of status on orders for each row execute function app_private.inventory_order_sale_cutover_trigger_v1();");
  const one=async<T=unknown,>(sql:string,args:unknown[]=[]) => (await db.query<{v:T}>(sql,args)).rows[0]?.v;
  const auth=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);await db.exec('set role authenticated');};
  let seq=100;
  const reset=async(raw=0,pre=2)=>{
   await db.exec('reset role');
   await db.exec("delete from inventory_movements;delete from inventory_planned_flows;delete from order_items;delete from orders;delete from order_timeline_events;delete from order_timeline_event_recipients;delete from test_inventory_issues;update inventory_items set is_active=true;update inventory_recipes set is_active=true;update inventory_recipe_components set quantity_units=25;");
   await db.query('update inventory_items set current_stock_units=case when id=1 then $1::numeric when id=4 then $2::numeric else 20 end',[raw,pre]);await auth();
  };
  const order=async(lines=[[1,1]],fulfillment='delivery')=>{
   const id=++seq;await db.query("insert into orders(id,client_id,status,fulfillment,source,created_by_user_id,last_modified_by)values($1,1,'in_kitchen',$2,'advisor',$3,$3)",[id,fulfillment,admin]);
   for(const [product,qty]of lines)await db.query('insert into order_items(id,order_id,product_id,qty)values($1,$2,$3,$4)',[++seq,id,product,qty]);
   await db.exec('reset role');await one('select app_private.inventory_materialize_order_commitment_v1($1,$2)as v',[id,admin]);await auth();return id;
  };
  const state=(id:number,status:string)=>db.query('update orders set status=$2 where id=$1',[id,status]);
  const stock=async(id:number)=>Number(await one('select current_stock_units as v from inventory_items where id=$1',[id]));
  const used=async(id:number)=>{await db.exec('reset role');const v=await one<any[]>('select app_private.inventory_auto_prefried_used_v1($1)as v',[id]);await auth();return v;};
  const preview=async(id:number)=>await one<any>('select inventory_preview_order_commitment_v1($1)as v',[id]);
  const reserve=async(qty:number,status='draft',days=3)=>{
   const id=await order([[4,qty]]);
   await db.exec('reset role');
   await db.query("update inventory_planned_flows set status=$2,effective_at=now()+make_interval(days=>$3::int) where order_id=$1",[id,status,days]);
   await auth();return id;
  };
  await t.test('11 on hand minus 3 scheduled draft services means 8 free in report, preview and consumption',async()=>{
   await reset(0,11);const scheduled=await reserve(3);
   await db.exec('reset role');
   await db.query("insert into inventory_movements(inventory_item_id,movement_type,quantity_units,reason_code,operation_id)values(4,'opening_in',11,'opening_balance',$1)",[randomUUID()]);
   await auth();
   const report=await one<any>('select inventory_reporting_workspace_v1(10)as v');
   const item=report.items.find((i:any)=>i.id===4);
   assert.equal(item.stock_units,11);assert.equal(item.commitment_units,3);assert.equal(item.commitment_count,1);
   assert.equal(item.available_without_incoming_units,8);
   assert.equal(report.projection_events.filter((e:any)=>e.order_id===scheduled).length,1);
   const fried=await order([[1,10]]);
   const p=await preview(fried);assert.equal(p.automatic_prefried_preview[0].prefried_quantity_units,8);
   await state(fried,'ready');assert.equal(await stock(4),3);assert.equal(await stock(1),-50);
   await state(fried,'delivered');assert.equal(await stock(4),3);
   await state(scheduled,'delivered');assert.equal(await stock(4),0);
  });
  await t.test('both draft and active commitments within 10 days are protected; closed and distant ones are not',async()=>{
   for(const [status,days,remaining] of [['draft',3,3],['active',3,3],['draft',-1,3],['active',11,0],['draft',11,0],['cancelled',3,0],['fulfilled',3,0]] as const){
    await reset(0,11);await reserve(3,status,days);const id=await order([[1,11]]);
    await state(id,'ready');assert.equal(await stock(4),remaining,`${status} at ${days} days`);
    await state(id,'delivered');assert.equal(await stock(4),remaining);
   }
  });
  await t.test('future receipts cannot fund a physical fallback and own direct prefried demand is held once',async()=>{
   await reset(0,11);await reserve(3);
   await db.exec('reset role');
   await db.exec("insert into inventory_planned_flows(inventory_item_id,flow_type,quantity_units,effective_at,status)values(4,'expected_receipt',20,now()+interval '1 day','active')");await auth();
   const mixed=await order([[1,10],[4,2]]);
   const p=await preview(mixed);assert.equal(p.automatic_prefried_preview[0].prefried_quantity_units,6);
   await state(mixed,'ready');assert.equal(await stock(4),5);assert.equal(await stock(1),-100);
   await state(mixed,'delivered');assert.equal(await stock(4),3);
  });
  await t.test('report separates nearby scheduled commitments from distant ones and cancellation releases only that commitment',async()=>{
   await reset(0,11);const nearby=await reserve(3);await reserve(2,'active',12);await reserve(4,'draft',12);
   await db.exec('reset role');
   await db.query("insert into inventory_movements(inventory_item_id,movement_type,quantity_units,reason_code,operation_id)values(4,'opening_in',11,'opening_balance',$1)",[randomUUID()]);await auth();
   let report=await one<any>('select inventory_reporting_workspace_v1(10)as v');
   let item=report.items.find((i:any)=>i.id===4);
   assert.equal(item.commitment_units,3);assert.equal(item.outside_horizon_commitment_units,6);
   assert.equal(item.available_without_incoming_units,8);
   await state(nearby,'cancelled');
   // This fixture installs the sale trigger, not the separate order-reservation trigger.
   await db.exec('reset role');await one("select app_private.inventory_close_order_commitments_v1($1,'cancelled',$2)as v",[nearby,admin]);await auth();
   report=await one<any>('select inventory_reporting_workspace_v1(10)as v');item=report.items.find((i:any)=>i.id===4);
   assert.equal(item.commitment_units,0);assert.equal(item.available_without_incoming_units,11);assert.equal(await stock(4),11);
  });
  await t.test('event dispatch holds and newly counted shortages also limit physical fallback',async()=>{
   await reset(0,11);await reserve(3);
   await db.exec('reset role');
   await db.exec("insert into inventory_planned_flows(inventory_item_id,flow_type,quantity_units,effective_at,status)values(4,'event_dispatch',2,now(),'active')");await auth();
   const id=await order([[1,10]]);assert.equal((await preview(id)).automatic_prefried_preview[0].prefried_quantity_units,6);
   await db.exec('reset role');await db.exec('update inventory_items set current_stock_units=7 where id=4');await auth();
   await state(id,'ready');assert.equal(await stock(4),5);assert.equal(await stock(1),-200);
  });
  await t.test('a new commitment after preview is respected at ready and excess commitments never consume reserved stock',async()=>{
   await reset(0,11);const id=await order([[1,11]]);
   assert.equal((await preview(id)).automatic_prefried_preview[0].prefried_quantity_units,11);
   await reserve(3);await state(id,'ready');assert.equal(await stock(4),3);
   await reset(0,2);await reserve(3);const noFree=await order();
   assert.equal((await preview(noFree)).automatic_prefried_preview.length,0);
   await state(noFree,'ready');assert.equal(await stock(4),2);assert.equal(await stock(1),-25);
  });
  await t.test('zero raw uses prefried at ready, shows preview and creates master follow-up',async()=>{
   await reset();const id=await order();const p=await preview(id);
   assert.equal(p.automatic_prefried_preview[0].raw_quantity_units,25);assert.equal(p.automatic_prefried_used.length,0);
   assert.equal(await stock(4),2);await state(id,'ready');assert.equal(await stock(1),0);assert.equal(await stock(4),1);
   assert.equal((await used(id)).length,1);
   const actual=await preview(id);assert.equal(actual.automatic_prefried_preview.length,0);assert.equal(actual.automatic_prefried_used[0].raw_quantity_units,25);
   await db.exec('reset role');assert.equal(await one("select count(*)::int as v from order_timeline_event_recipients where target_role='master' and not requires_action"),1);
   assert.equal(await one('select count(*)::int as v from test_inventory_issues'),0);await auth();
   await state(id,'out_for_delivery');await state(id,'delivered');assert.equal(await stock(4),1);assert.equal(await stock(1),0);
  });
  await t.test('partial raw, half service and 20-unit conversions are precise',async()=>{
   await reset(5,2);const id=await order([[1,0.5]],'pickup');await state(id,'ready');assert.equal(await stock(1),0);assert.equal(await stock(4),1.72);
   assert.equal((await used(id))[0].raw_quantity_units,7);await state(id,'delivered');assert.equal(await stock(4),1.72);
   await reset(0,2);await db.exec('reset role');await db.exec('update inventory_recipe_components set quantity_units=20');await auth();
   const twenty=await order([[1,1]],'pickup');await state(twenty,'ready');assert.equal(await stock(4),0.75);
  });
  await t.test('raw is preferred; inactive or absent fallback leaves nonblocking raw shortage',async()=>{
   await reset(100,2);const id=await order();await state(id,'ready');assert.equal(await stock(1),75);assert.equal(await stock(4),2);
   await reset(0,0);const empty=await order();await state(empty,'ready');assert.equal(await stock(1),-25);assert.equal(await stock(4),0);
   await reset(0,2);await db.exec('reset role');await db.exec('update inventory_recipes set is_active=false');await auth();
   const inactive=await order();await state(inactive,'ready');assert.equal(await stock(1),-25);assert.equal(await stock(4),2);
  });
  await t.test('fallback exhaustion never makes prefried negative and the unmet part stays visible in raw',async()=>{
   await reset(5,0.4);const id=await order();await state(id,'ready');assert.equal(await stock(1),-10);assert.equal(await stock(4),0);
   assert.equal((await used(id))[0].raw_quantity_units,10);await state(id,'delivered');assert.equal(await stock(1),-10);
  });
  await t.test('combos and direct prefried on the same order are not confused; drinks keep dispatch timing',async()=>{
   await reset(0,3);const id=await order([[5,1],[4,1]]);
   await state(id,'ready');assert.equal(await stock(4),1);assert.equal(await stock(1),0);assert.equal(await stock(2),20);
   await state(id,'out_for_delivery');assert.equal(await stock(4),0);assert.equal(await stock(2),19);await state(id,'delivered');assert.equal(await stock(4),0);
  });
  await t.test('wholesale raw is never silently replaced by cooked stock',async()=>{
   await reset(0,2);const id=await order([[6,1]]);await state(id,'ready');assert.equal(await stock(1),-25);assert.equal(await stock(4),2);
   await reset(0,2);const mixed=await order([[6,1],[1,1]]);await state(mixed,'ready');assert.equal(await stock(1),-25);assert.equal(await stock(4),1);
  });
  await t.test('other confirmed prefried commitments and this order direct prefried are protected',async()=>{
   await reset(0,2);await order([[4,1]]);const id=await order([[1,2]]);await state(id,'ready');assert.equal(await stock(4),1);assert.equal(await stock(1),-25);
   await reset(0,2);const both=await order([[1,2],[4,1]]);await state(both,'ready');assert.equal(await stock(4),1);assert.equal(await stock(1),-25);
   await state(both,'delivered');assert.equal(await stock(4),0);assert.equal(await stock(1),-25);
  });
  await t.test('retries, counts, recipe changes and cancellation never consume the same substitution again',async()=>{
   await reset(0,2);const id=await order();await state(id,'ready');
   await db.exec('reset role');await db.exec('update inventory_items set current_stock_units=7 where id=4;update inventory_recipe_components set quantity_units=20');await auth();
   await state(id,'in_kitchen');await state(id,'ready');await state(id,'cancelled');await state(id,'ready');await state(id,'delivered');
   assert.equal(await stock(4),7);assert.equal(await stock(1),0);assert.equal((await used(id)).length,1);
  });
  await t.test('positive amendments consume only new requirements; commitments are fulfilled in raw equivalents',async()=>{
   await reset(0,4);const id=await order();await state(id,'ready');
   await db.exec('reset role');assert.equal(await one("select count(*)::int as v from inventory_planned_flows where order_id=$1 and status='active'",[id]),0);await auth();
   await state(id,'in_kitchen');await db.query('update order_items set qty=2 where order_id=$1',[id]);
   await state(id,'ready');assert.equal(await stock(4),2);assert.equal((await used(id)).length,2);
   await state(id,'delivered');assert.equal(await stock(4),2);
  });
  await t.test('skipping ready and two orders consuming the last stock still have no duplicate consumption',async()=>{
   await reset(0,1);const first=await order(),second=await order();await state(first,'out_for_delivery');await state(second,'ready');
   assert.equal(await stock(4),0);assert.equal(await stock(1),-25);await state(first,'delivered');await state(second,'delivered');
   assert.equal(await stock(4),0);assert.equal(await stock(1),-25);
  });
  await t.test('untrusted order metadata cannot forge ledger coverage and direct advisor consumption is denied',async()=>{
   await reset(0,2);const id=await order();
   await db.query("update orders set extra_fields=extra_fields||'{\"automatic_prefried_used\":[{\"raw_quantity_units\":999}]}'::jsonb where id=$1",[id]);
   await state(id,'ready');assert.equal(await stock(4),1);
   await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false)");await db.exec('set role authenticated');
   await assert.rejects(()=>one('select inventory_commit_order_sale_v1($1,$2,null)as v',[randomUUID(),id]),/Solo/);
  });
 }finally{await db.close();}
});
