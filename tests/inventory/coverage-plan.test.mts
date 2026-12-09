import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('dated planning explains future needs without moving stock or restricting orders',async t=>{
 const db=new PGlite();
 try {
  for(const name of ['foundation-schema','inventory-menu-schema','inventory-ledger-test-support'])
   await db.exec(readFileSync('tests/brands/fixtures/'+name+'.sql','utf8'));
  await db.exec("alter table inventory_items add column inventory_group text default 'raw';insert into inventory_items(id,name,unit_name,current_stock_units)values(1,'Mini crudo','UND',50);");
  await db.exec(readFileSync('tests/inventory/fixtures/reporting-test-support.sql','utf8'));
  await db.exec(readFileSync('tests/inventory/fixtures/capacity-base-existing.sql','utf8'));
  await db.exec("create function app_private.inventory_item_capacity_v1(bigint,timestamptz,bigint)returns jsonb language sql as $$select app_private.inventory_item_capacity_base_v1($1,$2,$3)$$;");
  await db.exec(readFileSync('supabase/migrations/20261209151833_inventory_dated_coverage_plan_v1.sql','utf8'));
  // This suite exercises non-paired items; real recipe/resolver integration is
  // covered by automatic-prefried.test.mts.
  await db.exec("create function app_private.inventory_auto_prefried_pairs_v1()returns table(raw_id bigint,prefried_id bigint,ratio numeric)language sql as $$select null::bigint,null::bigint,null::numeric where false$$;");
  await db.exec(readFileSync('supabase/migrations/20261209153834_inventory_coverage_free_prefried_v1.sql','utf8'));
  const one=async<T=any,>(sql:string,args:unknown[]=[]) => (await db.query<{v:T}>(sql,args)).rows[0]?.v;
  const reset=async(stock=50)=>{
   await db.exec('reset role;delete from inventory_planned_flows;delete from inventory_movements;');
   await db.query('update inventory_items set current_stock_units=$1',[stock]);
  };
  const flow=async(qty:number,days:number|null,type='order_commitment',status='active')=>
   one<string>(`insert into inventory_planned_flows(inventory_item_id,flow_type,quantity_units,effective_at,status)
    values(1,$1,$2,case when $3::int is null then null else now()+make_interval(days=>$3::int)end,$4) returning effective_at::text as v`,[type,qty,days,status]);
  const plan=()=>one('select app_private.inventory_item_coverage_plan_v1(1,10) as v');
  await t.test('five-day deficit gets a five-day deadline, not an out-of-stock-today claim',async()=>{
   await reset();const when=await flow(200,5,'order_commitment','draft');const p=await plan();
   assert.equal(p.status,'needs_coverage');assert.equal(p.required_units,150);assert.equal(p.first_need_units,150);
   assert.equal(Date.parse(p.first_need_at),Date.parse(when));assert.equal(p.gaps[0].demand_through_date,200);
   assert.equal(Number(await one('select current_stock_units as v from inventory_items where id=1')),50);
   assert.equal(await one('select count(*)::int as v from inventory_movements'),0);
  });
  await t.test('only supply arriving in time covers demand; full coverage is conditional on receipt',async()=>{
   await reset();await flow(200,5);await flow(100,4,'expected_receipt');
   let p=await plan();assert.equal(p.required_units,50);assert.equal(p.gaps[0].incoming_through_date,100);
   await flow(50,3,'planned_production');p=await plan();assert.equal(p.required_units,0);assert.equal(p.status,'covered_with_incoming');
   assert.deepEqual(p.gaps,[]);assert.equal(Number(await one('select current_stock_units as v from inventory_items where id=1')),50);
   await reset();await flow(200,5);await flow(150,6,'expected_receipt');p=await plan();
   assert.equal(p.required_units,150);assert.equal(p.gaps[0].incoming_through_date,0);
  });
  await t.test('same-time receipt is timely and repeated shortages are not summed twice',async()=>{
   await reset();await db.exec('begin');await flow(200,5);await flow(150,5,'expected_receipt');
   assert.equal((await plan()).status,'covered_with_incoming');await db.exec('commit');
   await reset();await flow(80,1);await flow(20,2);await flow(80,3,'expected_receipt');await flow(100,4);
   const p=await plan();assert.equal(p.required_units,70);
   assert.deepEqual(p.gaps.map((g:any)=>g.additional_units),[30,20,20]);
   assert.deepEqual(p.gaps.map((g:any)=>g.cumulative_required_units),[30,50,70]);
  });
  await t.test('overdue, unknown and cancelled supplies are not treated as received',async()=>{
   await reset();await flow(200,5);await flow(500,-1,'expected_receipt');await flow(500,2,'expected_receipt','cancelled');
   await flow(500,null,'expected_receipt');await flow(0,2,'expected_receipt');
   const p=await plan();assert.equal(p.required_units,150);assert.equal(p.overdue_incoming_count,1);
   assert.equal(p.unconfirmed_incoming_count,2);assert.equal(p.gaps[0].incoming_through_date,0);
  });
  await t.test('only pending in-horizon orders count; distant orders remain outside',async()=>{
   await reset();await flow(100,11,'order_commitment','draft');await flow(100,1,'order_commitment','fulfilled');
   await flow(100,1,'order_commitment','cancelled');await flow(20,2,'order_commitment','draft');
   const p=await plan();assert.equal(p.status,'covered');assert.equal(p.demand_units,20);assert.equal(p.required_units,0);
  });
  await t.test('past due demand and negative stock remain visible now; undated demand needs review',async()=>{
   await reset();await flow(100,-1);let p=await plan();assert.equal(p.first_need_at,p.generated_at);assert.equal(p.required_units,50);
   await reset(-10);p=await plan();assert.equal(p.required_units,10);assert.equal(p.first_need_at,p.generated_at);
   await reset();await flow(10,null);p=await plan();assert.equal(p.status,'needs_review');assert.equal(p.undated_demand_units,10);
  });
  await t.test('event holds and fractional units use the same timeline; consumption and receipts are not replayed',async()=>{
   await reset(1.5);await flow(2,2,'event_dispatch');let p=await plan();assert.equal(p.required_units,0.5);
   await db.exec("update inventory_planned_flows set status='fulfilled';update inventory_items set current_stock_units=-0.5;");
   p=await plan();assert.equal(p.demand_units,0);assert.equal(p.required_units,0.5);
   await db.exec("update inventory_items set current_stock_units=2;");p=await plan();assert.equal(p.required_units,0);
  });
  await t.test('complete report uses all flows, even beyond the 500-event display limit; no sales entrypoint changes',async()=>{
   await reset(0);
   await db.exec("insert into inventory_planned_flows(inventory_item_id,flow_type,quantity_units,effective_at,status)select 1,'order_commitment',1,now()+interval '5 days','draft' from generate_series(1,501);");
   await db.exec("insert into inventory_movements(inventory_item_id,movement_type,quantity_units,reason_code,operation_id)values(1,'opening_in',0,'opening_balance','00000000-0000-4000-8000-000000000099');");
   await db.query("select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false)");await db.exec('set role authenticated');
   const report=await one('select inventory_reporting_workspace_v1(10) as v');
   assert.equal(report.items[0].coverage_plan.required_units,501);assert.equal(report.items[0].stock_units,0);
   assert.equal(report.projection_events.length,500);
   await assert.rejects(()=>plan(),/permission denied/);
   await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false)");await db.exec('set role authenticated');
   await assert.rejects(()=>one('select inventory_reporting_workspace_v1(10) as v'),/Solo Master/);await db.exec('reset role');
   const sql=readFileSync('supabase/migrations/20261209151833_inventory_dated_coverage_plan_v1.sql','utf8');
   assert.doesNotMatch(sql,/create\s+(?:or replace\s+)?(?:table|trigger)|update\s+public\.(?:orders|inventory_items)|create or replace function public\.inventory_commit_order/i);
  });
 }finally{await db.close();}
});
