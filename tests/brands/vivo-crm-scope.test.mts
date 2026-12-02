import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { countsTowardCrmMinimum } from '../../src/lib/crm/benefit-eligibility.ts';
import { hasVivoGoalPurchase } from '../../src/lib/brands/vivo-goal-scope.ts';

const migration = readFileSync('supabase/migrations/20261202154034_muerdeme_vivo_crm_goal_scope_v1.sql', 'utf8');
const read = (path: string) => readFileSync(path, 'utf8');
const admin='00000000-0000-4000-8000-000000000001';
const advisor='00000000-0000-4000-8000-000000000002';
const other='00000000-0000-4000-8000-000000000003';

test('CRM minimum and goal membership never treat Muérdeme as VIVO', () => {
  assert.equal(countsTowardCrmMinimum({ lineUsd: 30, isMuerdeme: true }), false);
  assert.equal(countsTowardCrmMinimum({ lineUsd: 3, productName: 'Malta' }), true);
  assert.equal(hasVivoGoalPurchase(null), true);
  assert.equal(hasVivoGoalPurchase({ net: '10.00' }), true);
  assert.equal(hasVivoGoalPurchase({ net: 0 }), false);
  assert.equal(hasVivoGoalPurchase({ net: null }), false);
  assert.throws(() => hasVivoGoalPurchase({ net: 'broken' }));
});

test('installed PostgreSQL consumers preserve VIVO and isolate mixed purchases', async t => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role authenticated; create role anon; create role service_role;
      create schema auth; create schema app_private;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.role() returns text language sql stable as $$select current_user::text$$;
      create function public.is_master_or_admin() returns boolean language sql stable as $$select auth.uid()='${admin}'::uuid$$;
      create function public.is_admin() returns boolean language sql stable as $$select public.is_master_or_admin()$$;
      create type order_status as enum ('delivered','cancelled','created');
      create table profiles(id uuid primary key,full_name text,is_active boolean,receives_commissions boolean);
      create table clients(id bigint primary key,full_name text,client_type text);
      create table historical_import_batches(id bigint primary key,status text);
      create table historical_orders(id bigint primary key,import_batch_id bigint,source_control text,client_id bigint,purchased_at timestamptz,attributed_advisor_id uuid,advisor_name_snapshot text,fulfillment text,event_kind text,net_total_usd numeric,gift_tags text[]);
      create table historical_order_items(historical_order_id bigint,product_id bigint,quantity numeric);
      create table orders(id bigint primary key,order_number text,client_id bigint,attributed_advisor_id uuid,status order_status,fulfillment text,created_at timestamptz,extra_fields jsonb,total_usd numeric);
      create table products(id bigint primary key,name text,sku text,type text,extra_fields jsonb);
      create table order_items(id bigint generated always as identity primary key,order_id bigint,product_id bigint,qty numeric,line_total_usd numeric,product_name_snapshot text,crm_play_member_id bigint,reward_grant_id bigint,reward_purpose text);
      create table advisor_reward_uses(order_item_id bigint,status text);
      create function app_private.crm_is_delivery_product_v1(n text,s text) returns boolean language sql immutable as $$select coalesce(n,'') ilike '%delivery%' or coalesce(s,'') ~* '(^|_)DEL(IV)?(_|$)'$$;
      create function app_private.crm_purchased_product_ids_v1(r jsonb) returns bigint[] language sql immutable as $$select array(select jsonb_array_elements_text(r->'purchased_product_ids')::bigint)$$;
      insert into profiles values('${admin}','Admin',true,false),('${advisor}','Asesor',true,true),('${other}','Otro',true,true);
      insert into clients values(1,'VIVO','own'),(2,'MIX','assigned'),(3,'Muérdeme','own'),(4,'First','own');
      insert into products values(1,'Mini','MINI','product','{}'),(2,'Burger','BURGER','product','{"commercial_brand":"muerdeme"}'),(3,'Malta','MALTA','product','{}'),(4,'Delivery','DEL','product','{}'),(5,'Dondy obsequio','GIFT','gambit','{}'),(6,'Papas','FRIES','product','{"commercial_brand":"muerdeme"}');
      insert into historical_import_batches values(1,'ready');
      insert into historical_orders values(1,1,'H1',1,'2026-01-01','${advisor}','Asesor','delivery','purchase',25,'{}');
      insert into orders values(1,'1',1,'${advisor}','delivered','pickup','2026-12-01','{}',10);
      insert into order_items(order_id,product_id,qty,line_total_usd,product_name_snapshot) values(1,1,1,10,'Mini');
      create index on order_items(order_id);
      alter table orders enable row level security;
      create policy own_orders on orders for select to authenticated using(attributed_advisor_id=auth.uid() or public.is_master_or_admin());
      alter table order_items enable row level security;
      create policy own_items on order_items for select to authenticated using(exists(select 1 from orders where orders.id=order_id));
      grant usage on schema public,auth,app_private to authenticated,anon,service_role;
      grant select on all tables in schema public to authenticated,service_role;
    `);
    await db.exec(read('tests/brands/fixtures/commercial-facts-installed.sql'));
    await db.exec(read('tests/brands/fixtures/vivo-crm-installed-functions.sql'));
    await db.exec(`create view app_private.crm_live_purchase_facts_v1 with(security_invoker=true) as
      select f.client_id,f.fact_origin,f.event_kind,f.purchased_at,f.net_total_usd,o.created_at recorded_at,o.id order_id
      from public.commercial_order_facts f join orders o on f.fact_origin='live' and f.source_record_id=o.id where f.event_kind='purchase';
      grant select on public.commercial_order_facts to authenticated,service_role;
      revoke all on public.commercial_order_facts from anon;
    `);
    const oldFacts=(await db.query('select to_jsonb(f) row from public.commercial_order_facts f order by fact_key')).rows;
    await db.exec(migration);
    await t.test('no duplicated tables, legacy facts/amounts and historical rows unchanged', async () => {
      assert.deepEqual((await db.query("select to_jsonb(f)-'vivo_scope' row from commercial_order_facts f order by fact_key")).rows,oldFacts);
      assert.deepEqual((await db.query('select to_jsonb(f) row from commercial_vivo_order_facts f order by fact_key')).rows,oldFacts);
      assert.equal((await db.query("select reloptions from pg_class where oid='commercial_vivo_order_facts'::regclass")).rows[0].reloptions?.[0],'security_invoker=true');
    });
    await db.exec(`
      insert into orders select id,id::text,client_id,'${advisor}','delivered','delivery','2026-12-02',jsonb_build_object('pricing',jsonb_build_object('subtotal_after_discount_usd',amount,'discount_pct',pct)),amount from (values(2,2,27,10),(3,3,15,0),(4,3,2,0),(5,3,11,0),(6,4,8,0)) x(id,client_id,amount,pct);
      insert into order_items(order_id,product_id,qty,line_total_usd,product_name_snapshot) values
        (2,1,1,10,'Mini'),(2,2,1,15,'Burger'),(2,3,1,2,'Malta'),(2,4,1,3,'Delivery'),
        (3,2,1,15,'Burger'),(4,6,1,2,'Papas'),(5,2,1,8,'Burger'),(5,4,1,3,'Delivery'),(6,2,1,8,'Burger');
    `);
    await t.test('mixed bills count only discounted VIVO merchandise, not burger/fries/shared delivery', async () => {
      assert.deepEqual((await db.query("select source_record_id,net_total_usd from commercial_vivo_order_facts where fact_origin='live' order by source_record_id")).rows,[{source_record_id:1,net_total_usd:'10.00'},{source_record_id:2,net_total_usd:'10.80'}]);
      assert.equal((await db.query('select app_private.crm_paid_products_subtotal_v1(2) n')).rows[0].n,'10.80');
      assert.equal((await db.query('select app_private.crm_paid_products_subtotal_v1(3) n')).rows[0].n,'0.00');
      assert.equal((await db.query('select net_total_usd from commercial_order_facts where source_record_id=2')).rows[0].net_total_usd,'27.00');
    });
    await t.test('VIVO gift with burger stays a gift and cannot count as paid closure', async () => {
      await db.exec("insert into order_items(order_id,product_id,qty,line_total_usd,product_name_snapshot) values(3,5,1,0,'Dondy obsequio')");
      const row=(await db.query("select event_kind,net_total_usd,gift_tags from commercial_vivo_order_facts where fact_origin='live' and source_record_id=3")).rows[0];
      assert.equal(row.event_kind,'gift_only');assert.equal(row.net_total_usd,'0.00');assert.deepEqual(row.gift_tags,['obsequio','dondys']);
    });
    await t.test('first VIVO purchase follows Muérdeme without being treated as recurrent', async () => {
      await db.exec(`insert into orders values(7,'7',4,'${advisor}','delivered','delivery','2026-12-03','{}',12);insert into order_items(order_id,product_id,qty,line_total_usd,product_name_snapshot) values(7,1,1,12,'Mini')`);
      const row=(await db.query("select first_purchase_on::text,purchase_count from crm_client_metrics_v1(6,'2026-12-10') where client_id=4")).rows[0];
      assert.equal(row.first_purchase_on,'2026-12-03');assert.equal(row.purchase_count,1);
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[advisor]);
      await db.exec('set role authenticated');
      const metric=(await db.query("select * from advisor_goal_current_commercial_metric_v1('2026-12-01','2026-12-15')")).rows[0];
      assert.equal(metric.billing_usd,'32.80');assert.equal(metric.closures_count,3);
      assert.equal(metric.new_own_clients_count,1);assert.equal(metric.new_assigned_clients_count,1);
      await db.exec('reset role');
    });
    await t.test('product history and latest-delivery filter do not match a hamburger in a mixed order', async () => {
      const query='select * from app_private.crm_clients_with_products_v1($1::jsonb,$2::timestamptz)';
      for (const mode of ['any_purchase','latest_delivery']) {
        assert.equal((await db.query(query,[JSON.stringify({purchased_product_ids:[2],purchased_product_scope:mode}),'2026-12-10'])).rows.length,0);
        assert.ok((await db.query(query,[JSON.stringify({purchased_product_ids:[1],purchased_product_scope:mode}),'2026-12-10'])).rows.length>0);
      }
    });
    await t.test('unrelated advisor receives no other advisor goal totals; anon cannot read scoped facts', async () => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[other]);await db.exec('set role authenticated');
      assert.equal((await db.query("select billing_usd from advisor_goal_current_commercial_metric_v1('2026-12-01','2026-12-15')")).rows[0].billing_usd,'0.00');
      // The shared legacy CRM source intentionally provides client facts beyond
      // operational item RLS. Brand classification must not turn hidden burgers into VIVO.
      assert.equal((await db.query("select count(*) n from commercial_vivo_order_facts where source_record_id=6 and fact_origin='live'")).rows[0].n,0);
      await db.exec('reset role; set role anon');
      await assert.rejects(()=>db.query('select * from commercial_vivo_order_facts'),/permission denied/);
      await db.exec('reset role');
    });
    await t.test('cancelled/unsubmitted purchases and pure Muérdeme cannot become CRM influence', async () => {
      await db.exec("update orders set status='cancelled' where id=7");
      assert.deepEqual((await db.query('select order_id from app_private.crm_live_purchase_facts_v1 order by order_id')).rows,[{order_id:1},{order_id:2}]);
    });
    await t.test('all audited consumers use the scoped source; shared source remains general', async () => {
      const rows=(await db.query("select proname,prosrc from pg_proc where proname in ('crm_client_metrics_v1','crm_master_client_profile_v1','advisor_goal_commercial_metrics_v1','advisor_goal_current_commercial_metric_v1','admin_award_evaluation_preview_v1','award_facts_capture_v2')")).rows;
      assert.equal(rows.length,6);for(const row of rows)assert.match(String(row.prosrc),/public.commercial_vivo_order_facts/);
      assert.equal((await db.query("select count(*) n from commercial_order_facts where fact_origin='live'")).rows[0].n,6);
    });
  } finally { await db.close(); }
});
