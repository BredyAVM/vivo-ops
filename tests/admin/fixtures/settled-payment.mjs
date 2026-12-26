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
  const { buildPaymentConfirmationCommand, reviewFullPayment, reviewedPaymentFields } =
    await import('../../../src/lib/domain/payment-confirmation-command.ts');
  const wrapper=read('supabase/migrations/20260911143717_master_payment_atomic_v1.sql');
  await db.exec(wrapper.slice(wrapper.indexOf('create function public.confirm_payment_report_atomic_v1'),wrapper.indexOf('comment on function app_private.confirm_payment_report_atomic_v1')));
  await db.exec(`
    create table delivery_settlement_entries(settlement_id bigint,money_movement_id bigint,entry_type text);
    create table order_balance_adjustments_v1(order_id bigint,kind text,amount_usd numeric,supporting_movement_ids bigint[]);
    create or replace function public.has_role(text) returns boolean language sql security definer as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role::text = $1
  );
$$;
    create or replace function public.is_master_or_admin() returns boolean language sql as $$
  select case
    when (select auth.uid()) is not null then exists (
      select 1
      from public.user_roles ur
      where ur.user_id = (select auth.uid())
        and ur.role in ('master', 'admin')
    )
    else current_user in ('postgres', 'supabase_admin')
  end;
$$;
    grant select on public.user_roles to authenticated;
  `);
  await db.exec(read('supabase/migrations/20261030194122_delivery_change_snapshot_debt.sql'));
  const startRead=adjust.indexOf("  d:=pg_get_functiondef('public.get_order_financial_state(");
  await db.exec("do $$ declare d text; anchor text; replacement text; final_sql text; start_at integer; end_at integer; begin "+adjust.slice(startRead,from)+" end $$");

  // The reversal uses the real payment group. This test has no transfers,
  // settlements, commission payments or administrative price adjustments.
  const voidSql=read('supabase/migrations/20260911150021_financial_void_atomic_v1.sql');
  await db.exec(voidSql.slice(voidSql.indexOf('create table public.financial_void_operations'),voidSql.indexOf('create function app_private.void_financial_movement_v1')));
  await db.exec(`
    create domain public.movement_type as text;
    alter table money_movements add column reviewed_at timestamptz,add column reviewed_by_user_id uuid;
    create table commission_payment_operations(payment_movement_id bigint,fee_movement_id bigint);
    create table order_change_obligations(command_idempotency_key uuid);
    create table order_admin_adjustments(id bigint,payload jsonb);
    create function app_private.void_money_transfer_v1(bigint,uuid,text) returns jsonb language sql as $$select null::jsonb$$;
  `);
  await db.exec(payouts.slice(payouts.indexOf('CREATE OR REPLACE FUNCTION app_private.void_financial_movement_v1'),payouts.lastIndexOf('commit;')));
  const voidPatch=adjust.indexOf("  d:=pg_get_functiondef('app_private.void_financial_movement_v1");
  await db.exec('do $$ declare d text; anchor text; begin '+adjust.slice(voidPatch,adjust.indexOf('-- New adjustments',voidPatch))+' end $$');
  const usd=(amount)=>({moneyAccountId:2,currencyCode:'USD',amount,exchangeRateVesPerUsd:null});
  const bs=(amount)=>({moneyAccountId:3,currencyCode:'VES',amount,exchangeRateVesPerUsd:800});
  function command(destination,changeLines=[]) {
    const choice=reviewFullPayment(destination,0,'VES',false,14);
    return buildPaymentConfirmationCommand({
      reportId:r,orderId:id,confirmedMoneyAccountId:3,confirmedCurrency:'VES',confirmedAmount:11200,
      confirmedExchangeRateVesPerUsd:800,movementDate:input.date,reviewNotes:'Ensayo',referenceCode:input.reference,
      counterpartyName:null,description:'Prueba',overpaymentHandling:destination,changeLines,
      requireExactChange:true,requireExplicitHandling:true,overrideOperationDate:true,expectedChangeDebtUsd:0,
      ...reviewedPaymentFields(choice,destination,0,14),
    });
  }
  const submit=body=>run('select public.confirm_payment_report_atomic_v1($1) v',[JSON.stringify(body)]);
  const rollback=async fn=>{
    await db.exec('begin');
    try { await fn(); } finally { await db.exec('rollback'); }
    await unchanged();
  };
  await t.test('the deployed change path without a fund preview reproduces the original error',async()=>{
    const original=command('change_given',[usd(14)]);
    delete original.expectedFullChangeUsd;
    await assert.rejects(submit(original),/saldo cambió después/);
    await unchanged();
  });
  await db.exec(read('supabase/migrations/20261226223011_settled_payment_explicit_destination.sql'));
  const posId=await run('select id v from money_movements where order_id=$1',[id]);
  for(const [name,uid] of [['master',master],['admin',actor]]) {
    for(const [choice,lines] of [['store_fund',[]],['change_given',[usd(14)]],['change_given',[bs(11200)]],
      ['change_given',[usd(6),bs(6400)]]]) {
      await t.test(name+' / '+choice+' / '+lines.map(l=>l.currencyCode).join('+')+' / retry and reversal',()=>rollback(async()=>{
        await role(name,uid);
        assert.deepEqual((await db.query('select role from user_roles where user_id=auth.uid()')).rows.map(x=>x.role),[name]);
        await db.exec('set local role authenticated');
        const body=command(choice,lines);
        const saved=await submit(body);
        const replay=await submit(body);
        assert.equal(replay.replayed,true);
        assert.equal(saved.movementId,replay.movementId);
        await db.exec('reset role');
        const fund=choice==='store_fund';
        assert.equal(await balance(),fund?14:0);
        assert.equal(Number(saved.payload.change_usd),fund?0:14);
        assert.equal(Number(saved.payload.fund_credit_usd),fund?14:0);
        assert.equal(Number(saved.payload.settled_by_movement_id),Number(posId));
        assert.equal(Number(await run('select count(*) v from client_fund_movements where order_id=$1',[id])),fund?1:0);
        assert.equal(Number(await run('select count(*) v from money_movements where order_id=$1',[id])),2+lines.length);
        const s=await state();
        assert.deepEqual([s.confirmed_paid_usd,s.pending_usd,s.overpaid_usd].map(Number),[14,0,0]);
        const reverse=()=>run("select app_private.void_financial_movement_v1($1,$2,'Reversión de ensayo') v",
          [saved.movementId,saved.movementGroupId]);
        if(name==='master'){
          await db.exec('savepoint denied');
          await assert.rejects(reverse(),/Solo admin/);
          await db.exec('rollback to denied');
        }
        await role('admin',actor);
        assert.equal((await reverse()).replayed,false);
        assert.equal((await reverse()).replayed,true);
        assert.equal(await balance(),0);
        assert.equal(Number(await run("select count(*) v from money_movements where order_id=$1 and status='confirmed'",[id])),1);
        assert.equal(await run("select status v from money_movements where id=$1",[posId]),'confirmed');
        assert.equal(Number((await state()).pending_usd),0);
        await role(name,uid);
        await assert.rejects(submit(body),/anulado/);
      }));
    }
  }
  await t.test('no silent fallback, mixed destinations, cent differences or unreviewed refunds',async()=>{
    const valid=command('change_given',[usd(14)]);
    for(const body of [
      {...valid,handling:null,changeLines:[],expectedFullChangeUsd:undefined},
      {...valid,expectedFullChangeUsd:undefined}, {...valid,expectedFullFundUsd:14},
      {...valid,expectedFullChangeUsd:13}, {...valid,changeLines:[]}, {...valid,expectedChangeDebtUsd:1},
      command('change_given',[usd(13.99)]),command('change_given',[usd(14.01)]),
      command('change_given',[bs(11200.01)]),command('change_given',[bs(11199.99)]),
      command('change_given',[usd(6),bs(6400.01)]),command('change_given',[usd(6),bs(6399.99)]),
    ]) {
      await assert.rejects(submit(body),/Elige Guardar|[Cc]ambio|destino|fondo/);
      await unchanged();
    }
    await rollback(async()=>{
      await db.query("update money_movements set status='voided' where id=$1",[posId]);
      await assert.rejects(submit(valid),/saldo o el destino/);
    });
    await rollback(async()=>{
      await submit(valid);
      await assert.rejects(submit(command('store_fund')),/otros datos/);
    });
  });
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
