import assert from 'node:assert/strict';

export async function checkSettledPayment({db,t,read,makeOrder,actor}) {
  const one=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
  const run=async(sql,args=[]) => (await one(sql,args)).v;
  const master='00000000-0000-0000-0000-000000000003';
  const role=(name,uid)=>db.exec(`set test.role='${name}';set test.uid='${uid}'`);
  const payouts=read('supabase/migrations/20260911162753_client_change_receivable_v1.sql');
  // Complete the narrow schema used by the rate tests, then install actual payout and reversal.
  await db.exec(`
    alter table client_fund_movements add column id bigint generated always as identity primary key,
      add column client_id bigint,add column payment_report_id bigint,add column currency_code text,
      add column amount numeric,add column money_account_id bigint,add column notes text,add column created_by_user_id uuid;
    alter table client_fund_payout_operations add column request_id uuid primary key,add column client_id bigint,
      add column created_by uuid,add column paid_usd numeric,add column fund_debit_usd numeric,
      add column request jsonb,add column result jsonb,add column voided_by uuid,add column void_reason text;
    alter table order_events add column event_type text,add column event_group text,add column title text,
      add column message text,add column actor_user_id uuid,add column payload jsonb;
    alter table money_movements add column voided_at timestamptz,add column voided_by_user_id uuid,add column void_reason text;
  `);
  await db.exec(payouts.slice(payouts.indexOf('create function app_private.settle_client'),payouts.indexOf('-- Authorized order owners')));
  // Replace the earlier no-match stub with the installed duplicate lookup.
  const eventSql=read('supabase/migrations/20260921145826_event_consolidated_payments_v1.sql');
  await db.exec(`
    drop function public.find_active_payment_duplicate(bigint,date,public.currency_code,numeric,text,bigint);
    alter table clients add column full_name text;
    create table event_payment_operations(id uuid,root_id bigint,state text,request jsonb);
    create function public.normalize_payment_reference_key(p_reference text) returns text language sql immutable as $$
      select nullif(right(regexp_replace(lower(coalesce(p_reference, '')), '[^a-z0-9]', '', 'g'), 6), '')
    $$;
  `);
  // Fixture currency columns are text. Recast the projected result to the test domain.
  await db.exec(eventSql.slice(eventSql.indexOf('create or replace function public.find_active_payment_duplicate'),eventSql.indexOf('-- Server-calculated allocation'))
    .replace('amt,curr,dt,refcode from matches','amt,curr::public.currency_code,dt,refcode from matches'));
  const adjust=read('supabase/migrations/20261027141044_separate_order_balance_adjustments.sql');
  const from=adjust.indexOf("  d:=pg_get_functiondef('app_private.confirm_payment_report_atomic_v1");
  await db.exec('do $$ declare d text; start_at int; end_at int; replacement text; begin '+
    adjust.slice(from,adjust.indexOf("  d:=pg_get_functiondef('app_private.void_financial",from))+' end $$');
  const id=await makeOrder(14,700);
  const r=Number(await run("select create_payment_report_on_date_v1('2026-10-28',$1,3,'VES',11200,800,'445566','Banco',null) v",[id]));
  const lines=[{line_key:'pos',money_account_id:1,payment_method:'pos',currency_code:'VES',amount:11200,
    exchange_rate_ves_per_usd:800,operation_date:'2026-10-28',reference_code:'7788'}];
  await role('counter',actor);
  const pos=await run("select counter_apply_order_payments(gen_random_uuid(),$1,$2,null,'[]',null) v",[id,JSON.stringify(lines)]);
  assert.equal(pos.reports[0].status,'confirmed');
  await db.query("update orders set status='delivered' where id=$1",[id]);
  await role('master',master);
  const input={reportId:r,orderId:id,accountId:3,currency:'VES',amount:11200,rate:800,date:'2026-10-28',
    reference:'445566',handling:'store_fund',requireExplicitHandling:true,overrideOperationDate:true,changeLines:[]};
  const confirm=(changes={})=>run('select app_private.confirm_payment_report_atomic_v1($1) v',
    [JSON.stringify({...input,expectedFullFundUsd:14,...changes})]);
  const state=()=>one("select * from get_order_financial_state($1,'2026-10-28',800)",[id]);
  const balance=async()=>Number(await run('select fund_balance_usd v from clients where id=1'));
  const unchanged=async()=>{
    assert.equal(await balance(),0);
    assert.equal(Number(await run('select count(*) v from money_movements where order_id=$1',[id])),1);
    assert.equal(await run('select status v from payment_reports where id=$1',[r]),'pending');
    assert.equal(Number(await run('select coverage_pending_usd v from app_private.payment_rate_reviews_v1 where report_id=$1',[r])),14);
    assert.equal(Number(await run('select count(*) v from client_fund_movements where order_id=$1',[id])),0);
  };
  await t.test('old guard reproduces the stale balance rejection without writes',async()=>{
    await assert.rejects(confirm({expectedFullFundUsd:undefined}),/saldo cambió después/);
    await unchanged();
  });
  await db.exec(read('supabase/migrations/20261226213812_settled_payment_fund.sql'));
  await unchanged();
  await t.test('no implicit choice, changed terms, stale preview, wrong role or manual override',async()=>{
    for(const bad of [{expectedFullFundUsd:undefined},{expectedFullFundUsd:13},{handling:null},
      {handling:'change_given'},{accountId:1},{reference:'7788'},{date:'2026-10-29'},
      {amount:11199},{rate:900},{currency:'USD',amount:14,rate:null},{paymentKind:'retention'}])
      await assert.rejects(confirm(bad),/fondo|pagos completos|revisión|pago o la orden/i);
    await role('advisor','00000000-0000-0000-0000-000000000002');
    await assert.rejects(confirm(),/permiso/);
    await role('master',master);
    for (const [sql,msg] of [
      ["update app_private.payment_rate_reviews_v1 set source='order_budget' where report_id=$1",/revisión/],
      ["update app_private.payment_rate_reviews_v1 set pricing_hash='changed' where report_id=$1",/pago o la orden/],
      ["update money_movements set status='voided' where order_id=(select order_id from payment_reports where id=$1)",/importe para el fondo/],
      ["update money_movements set reference_code='44-55-66' where order_id=(select order_id from payment_reports where id=$1)",/dos pagos/]
    ]) {
      await db.exec('begin');
      try { await db.query(sql,[r]); await assert.rejects(confirm(),msg); }
      finally { await db.exec('rollback'); }
    }
    await unchanged();
  });
  await t.test('an active duplicate on the bank account still prevents approval',async()=>{
    await db.exec('begin');
    try {
      const other=await makeOrder(14,700);
      await db.query(`insert into payment_reports(order_id,status,operation_date,reported_money_account_id,
        reported_currency_code,reported_amount,reported_exchange_rate_ves_per_usd,reference_code)
        values($1,'pending','2026-10-28',3,'VES',11200,800,'AB-445566')`,[other]);
      await assert.rejects(confirm(),/Posible pago duplicado/);
    } finally { await db.exec('rollback'); }
    await unchanged();
  });
  await t.test('late failure rolls back receipt, review consumption, fund and approval',async()=>{
    await db.exec("alter table payment_confirmation_operations add constraint simulated_failure check (report_id<>"+r+")");
    await assert.rejects(confirm(),/simulated_failure/);
    await db.exec('alter table payment_confirmation_operations drop constraint simulated_failure');
    await unchanged();
  });
  await t.test('Master credits only the full second payment, once, without changing the sale',async()=>{
    const saved=await confirm();
    assert.equal(saved.replayed,false);
    assert.equal((await confirm()).replayed,true);
    await assert.rejects(confirm({reference:'other'}),/otros datos/);
    assert.equal(await balance(),14);
    const s=await state();
    assert.deepEqual([s.order_status,Number(s.total_usd),Number(s.confirmed_paid_usd),Number(s.pending_usd),Number(s.overpaid_usd)],
      ['delivered',14,14,0,0]);
    const fund=await one('select count(*) n,sum(amount) bs,sum(amount_usd) usd from client_fund_movements where payment_report_id=$1',[r]);
    assert.deepEqual([fund.n,fund.bs,fund.usd].map(Number),[1,11200,14]);
    assert.equal(Number(await run("select count(*) v from money_movements where order_id=$1 and status='confirmed'",[id])),2);
    const e=await one('select * from app_private.payment_rate_reviews_v1 where report_id=$1',[r]);
    assert.deepEqual([e.baseline_pending_usd,e.coverage_pending_usd,e.coverage_pending_bs,e.consumed_movement_id].map(Number),
      [14,0,0,saved.movementId]);
    assert.equal(Number(await run('select pending_before_usd v from order_payment_precision_allocations where movement_id=$1',[saved.movementId])),0);
  });
  await t.test('separate payout, replay, insufficient balance, Admin reversal and replay',async()=>{
    const key='00000000-0000-0000-0000-000000005555';
    const pay=(request=key)=>run('select public.settle_client_fund_payout_v1($1,$2) v',[request,JSON.stringify({
      orderId:id,expectedDifferenceUsd:0,lines:[{moneyAccountId:3,currencyCode:'VES',amount:11200,exchangeRateVesPerUsd:800}]
    })]);
    assert.equal((await pay()).replayed,false);
    assert.equal((await pay()).replayed,true);
    assert.equal(await balance(),0);
    await assert.rejects(pay('00000000-0000-0000-0000-000000005556'),/no tiene saldo/);
    const reverse=()=>run("select app_private.void_client_fund_payout_v1($1,'Anulación de ensayo') v",[key]);
    await assert.rejects(reverse(),/Solo admin/);
    await role('admin',actor);
    assert.equal((await reverse()).replayed,false);
    assert.equal((await reverse()).replayed,true);
    assert.equal(await balance(),14);
    assert.equal(Number((await state()).pending_usd),0);
    await assert.rejects(pay(),/anulada/);
  });
}
