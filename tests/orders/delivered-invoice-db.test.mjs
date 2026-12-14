import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
after(() => db.close());
const dir = new URL('../../supabase/migrations/', import.meta.url);
const file = (await readdir(dir)).find(n => n.endsWith('_delivered_order_invoice_request.sql'));
await db.exec(`
  create role anon; create role authenticated; create schema app_private; create schema auth;
  grant usage on schema app_private to authenticated;
  create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000010'::uuid $$;
  create function public.is_master_or_admin() returns boolean language sql as $$ select current_setting('test.actor') in ('master','admin') $$;
  create table profiles(id uuid,is_active boolean);
  insert into profiles values(auth.uid(),true);
  create table clients(id bigint,billing_company_name text,billing_tax_id text,billing_address text,billing_phone text);
  create table client_company_profiles(client_id bigint,data jsonb);
  create table orders(id bigint primary key,order_number text,client_id bigint,status text,
    total_usd numeric,total_bs_snapshot numeric,extra_fields jsonb,last_modified_at timestamptz,last_modified_by uuid);
  create table order_admin_adjustments(order_id bigint,adjustment_type text,reason text,payload jsonb,created_by_user_id uuid);
  create table order_timeline_events(order_id bigint,order_number text,event_type text,event_group text,title text,message text,severity text,actor_user_id uuid,payload jsonb);
  create table payments(id bigint, confirmed numeric, reported numeric);
  create function get_orders_financial_state(bigint[],date,numeric) returns table(pending_usd numeric,pending_reports_usd numeric,confirmed_paid_usd numeric)
    language sql as $$ select o.total_usd-p.confirmed,p.reported,p.confirmed from public.orders o join public.payments p using(id) where o.id=any($1) $$;
  insert into clients values(1,'Principal','J-123','Av. 1','1234');
  insert into client_company_profiles values(1,'{"invoiceCompanyName":"Principal","invoiceTaxId":"J123","invoicePhone":"1234","invoiceAddress":"Av. 1"}');
  insert into orders select id,'O'||id,case when id=6 then 2 else 1 end,case when id=3 then 'queued' else 'delivered' end,94.50,88765.74,
    '{"documents":{"has_invoice":false,"has_delivery_note":true},"pricing":{"fx_rate":939.32,"subtotal_after_discount_usd":94.50,"discount_pct":10},"schedule":{"date":"2026-12-11"}}'::jsonb,null,null from generate_series(1,6) id;
  insert into payments values (1,0,98.28),(2,94.5,0),(3,0,0),(4,0,0),(5,0,0),(6,5,0);
  update orders set extra_fields='{"documents":{"has_invoice":true,"invoice_snapshot":{"company_name":"Otra","tax_id":"J456"}}}' where id=4;
`);
await db.exec(await readFile(new URL(file,dir),'utf8'));
const wording = (await readdir(dir)).find(n => n.endsWith('_delivered_order_iva_wording.sql'));
await db.exec(await readFile(new URL(wording,dir),'utf8'));
const run = async (id, req=null) => (await db.query('select public.delivered_order_invoice_v1($1,$2) as r',[id,req && JSON.stringify(req)])).rows[0].r;
const company = { company:'Otra', rif:'J456', address:'Calle 1', phone:'1234' };

test('anonymous and advisor cannot open or submit the invoice',async()=>{
  await db.exec("set role anon");
  await assert.rejects(run(1),/permission denied/);
  await db.exec("reset role; set role authenticated; set test.actor='advisor'");
  await assert.rejects(run(1),/Solo Máster/);
  await assert.rejects(run(1,company),/Solo Máster/);
});
test('guards settled orders, active orders, existing invoices, stale versions and tampered requests',async()=>{
  await db.exec("reset role; set role authenticated; set test.actor='master'");
  await assert.rejects(run(2),/saldo pendiente/);
  await assert.rejects(run(3),/entregada/);
  await assert.rejects(run(4),/ya está marcada para facturación/);
  const {version} = await run(5);
  await assert.rejects(run(5,{...company,version,rif:''}),/Completa/);
  await assert.rejects(run(5,{...company,version,totalUsd:0}),/Completa/);
  await db.exec("reset role; update payments set confirmed=20 where id=5; set role authenticated");
  await assert.rejects(run(5,{...company,version}),/cambiaron/);
});
test('master adds IVA once over discounted base, keeping pending payment separate and preserving delivery note',async()=>{
  await db.exec("reset role; set role authenticated; set test.actor='master'");
  const p = await run(1);
  assert.equal(p.companies.length,2);
  assert.equal(p.taxUsd,15.12);
  assert.equal(p.totalUsd,109.62);
  assert.equal(p.totalBs,102968.26);
  assert.equal(p.pendingUsd,109.62);
  assert.equal(p.reportsUsd,98.28);
  const req={...company,version:p.version};
  assert.equal((await run(1,req)).saved,true);
  await assert.rejects(run(1,req),/ya está marcada para facturación/);
  await db.exec("reset role");
  const o=(await db.query('select status,extra_fields from orders where id=1')).rows[0];
  assert.equal(o.status,'delivered');
  assert.equal(o.extra_fields.documents.has_delivery_note,true);
  assert.equal(o.extra_fields.documents.invoice_snapshot.tax_id,company.rif);
  assert.equal(o.extra_fields.pricing.discount_pct,10);
  assert.equal(o.extra_fields.pricing.fx_rate,939.32);
  const events = (await db.query('select title,payload from order_timeline_events where order_id=1')).rows;
  assert.equal(events.length,1);
  assert.equal(events[0].title,'IVA agregado');
  assert.match(events[0].payload.change_summary[0], /IVA agregado.*petición del cliente/);
  const adjustments = (await db.query('select reason from order_admin_adjustments where order_id=1')).rows;
  assert.equal(adjustments.length,1);
  assert.match(adjustments[0].reason,/IVA agregado.*petición del cliente/);
});
test('admin can enter a new company and only the remaining balance increases by the tax',async()=>{
  await db.exec("reset role; set role authenticated; set test.actor='admin'");
  const p=await run(6);
  assert.deepEqual(p.companies,[]);
  assert.equal((await run(6,{...company,version:p.version})).pendingUsd,104.62);
});
