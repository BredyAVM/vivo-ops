import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {scalar} from './b6-menu-fixture.mjs';

const root=new URL('../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8').replaceAll('\r','');
const files=readdirSync(new URL('supabase/migrations/',root));
function migration(prefix){
  const names=files.filter(name=>name.startsWith(prefix));
  assert.equal(names.length,1,prefix);
  return read('supabase/migrations/'+names[0]);
}
function part(sql,from,until){
  const start=sql.indexOf(from),end=sql.indexOf(until,start);
  assert.ok(start>=0 && end>start,from);
  return sql.slice(start,end);
}
function routine(prefix,name){
  const source=migration(prefix), start=source.indexOf('function '+name+'(');
  assert.ok(start>0,name);
  const body=source.slice(source.lastIndexOf('create ',start));
  const marker=/as\s+(\$\w*\$)/i.exec(body)[1]+';';
  return part(body,'create ',marker)+marker;
}
const schema=name=>read('tests/'+name+'-db.mjs').match(/await db.exec\(\x60([\s\S]*?)\x60\);/)[1];

// Only the empty synthetic menu database. Remove its one-argument mock before
// installing the native financial reader, so PostgreSQL cannot resolve the mock.
export async function installFinance(db){
  assert.ok(db instanceof PGlite);
  const base=schema('pricing/native-usd-collection');
  const reports=schema('admin/payment-rate-protection');
  const adjustments=schema('admin/order-balance-adjustments');
  assert.match(await scalar(db,"select pg_get_functiondef('public.get_order_financial_state(bigint)'::regprocedure) v"),/test_md_finance/);
  await db.exec(`
    drop function public.get_order_financial_state(bigint);
    drop table public.test_md_finance, public.money_movements, public.order_balance_adjustments_v1;
    do $domain$begin
      if to_regtype('public.currency_code') is null then
        create domain public.currency_code as text;
      elsif not exists(select from pg_type where oid='public.currency_code'::regtype and typbasetype='text'::regtype)
      then raise exception 'Tipo de moneda de ensayo inválido';end if;
    end $domain$;
    create domain public.payment_report_status as text;
    create table auth.users(id uuid primary key);
    insert into auth.users select id from profiles;
    alter table clients add column fund_balance_usd numeric default 0,add column updated_at timestamptz;
    alter table orders add column delivery_date date default current_date;
    alter table order_events add column performed_by uuid,add column meta jsonb;
    ${part(base,'create table money_movements','create table app_private.draft_conversion_price_context_v1')}
    ${part(reports,'alter table payment_reports add primary key','create table clients')}
    ${part(reports,'create table money_accounts','create table order_events')}
    ${part(reports,'create table order_timeline_event_recipients','create function public.counter_amount_usd')}
    ${part(read('tests/admin/fixtures/settled-payment.mjs'),'create table event_payment_operations','\n  `);')}
    ${routine('20260921145826','public.find_active_payment_duplicate')}
    ${part(reports,'alter table counter_command_receipts','create function public.counter_claim_command')}
    alter table counter_command_receipts add column money_account_id bigint, add column completed_at timestamptz,
      alter column status set default 'started',add unique(actor_user_id,command_type,idempotency_key);
    update money_accounts set name='Caja Dark ficticia' where id=2;
    ${routine('20260728142839','public.is_counter_direct_money_account')}
    ${routine('20260725204313','public.counter_amount_usd')}
    ${routine('20260725204313','public.counter_claim_command')}
    ${routine('20260908145725','public.counter_complete_command')}
    ${part(adjustments,'alter table money_movements','create table advisor_commission_closures')}
    alter table advisor_commission_closures add column snapshot jsonb,add column gross_commission_usd numeric;
    alter table client_fund_payout_operations add column request_id uuid primary key;
    create table money_transfer_operations(request_id uuid primary key,source_movement_id bigint,target_movement_id bigint,fee_movement_id bigint);
    ${routine('20260911162753','app_private.void_client_fund_payout_v1')}
    ${routine('20260911145036','app_private.void_money_transfer_v1')}
    alter table payment_reports alter column reported_currency_code type public.currency_code using reported_currency_code::public.currency_code;
    alter table money_movements alter column currency_code type public.currency_code using currency_code::public.currency_code;
    alter table money_accounts alter column currency_code type public.currency_code using currency_code::public.currency_code;
  `);
  const precision=migration('20260915001157');
  await db.exec(part(precision,'create function app_private.collection_payment_allocation_v1','-- Uses only immutable order snapshots'));
  await db.exec(read('tests/pricing/fixtures/native-usd-financial-functions.sql'));
  await db.exec(migration('20261009182000'));
  await db.exec('update app_private.usd_catalog_cutover_v1 set activated_at=statement_timestamp()');
  for(const name of ['payment-rate-installed','payment-rate-confirmation'])
    await db.exec(read('tests/admin/fixtures/'+name+'-routines.sql'));
  await db.exec('create trigger capture_order_payment_precision before insert or update of status on money_movements for each row execute function app_private.capture_order_payment_precision_v1()');
  for(const prefix of ['20261021194952','20261021195103'])await db.exec(migration(prefix));
  for(const name of ['balance-adjustment-installed','balance-adjustment-aux'])
    await db.exec(read('tests/admin/fixtures/'+name+'-routines.sql'));
  for(const prefix of ['20261027141044','20261027142431'])await db.exec(migration(prefix));

  assert.equal(await scalar(db,"select to_regprocedure('public.get_order_financial_state(bigint)') is null v"),true);
}

export async function installRefund(db){
  assert.ok(db instanceof PGlite);
  await db.exec(`
    alter table order_change_obligations add column order_id bigint,add column status text,add column amount_usd_equivalent numeric;
    ${routine('20260725204313','public.counter_request_refund')}
    ${routine('20260728142839','public.counter_decide_authorization')}
    ${routine('20260725204741','public.counter_execute_refund')}
  `);
  await db.exec(migration('20260725234706'));
}
