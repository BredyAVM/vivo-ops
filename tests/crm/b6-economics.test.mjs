import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {PGlite} from '@electric-sql/pglite';
import {asRole} from './b6-activation-fixture.mjs';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';
import {decodePlayOrigin} from '../../src/lib/crm/play-origin.ts';

const zero={uses:0,creditCents:0,vivoCents:0,advisorCents:0,review:0};
const one={uses:1,creditCents:400,vivoCents:300,advisorCents:100,review:0};
async function pay(db,id,amount){
  const {movement}=await row(db,`with report as (
    insert into payment_reports(order_id,status,operation_date,reported_currency_code,
      reported_amount,reported_amount_usd_equivalent,reported_money_account_id,created_by_user_id)
    values($1,'pending',current_date,'USD',$2,$2,2,auth.uid()) returning id,operation_date)
    select app_private.confirm_payment_report_atomic_v1(jsonb_build_object(
      'reportId',id,'accountId',2,'currency','USD','amount',$2::numeric,'rate',null,'date',operation_date,
      'handling',null,'changeLines','[]'::jsonb,'requireExplicitHandling',true))->>'movementId' movement from report`,
    [id,amount]);
  assert.ok(Number(movement)>0);
  return movement;
}

for (const kind of ['reconnect','new_client']) test('B6 · aportes en B4 · '+kind,async()=>{
  const db=new PGlite();
  try{
    const {create,target,items}=await setupLinked(db,kind);
    const {pid}=await row(db,'select play_id::int pid from crm_play_members where id=$1',[target.mid]);
    const stats=async()=> (await asRole(db,'authenticated',()=>row(db,
      'select public.crm_b4_statistics_v1($1) s',[pid]))).s;
    await actor(db,uid(1));
    const baseline=await stats();
    await db.exec(reservationSql('writer-economics'));
    assert.deepEqual(await stats(),{...baseline,b6Vivo:zero});
    for(const role of ['authenticated','anon','service_role']){
      assert.equal((await row(db,`select has_function_privilege($1,'app_private.crm_b6_economics_v1(app_private.crm_b6_reservation_v1,bigint)','execute') ok`,[role])).ok,false);
    }
    for(const id of [target.advisor,uid(4),uid(6)]){await actor(db,id);assert.equal(await stats(),null);}
    await actor(db,target.advisor);
    const nc=kind==='new_client';
    if(nc){
      await create({items:[items[0]],extra:{},request:randomUUID()});
      await actor(db,uid(1));
      await payment(db,13,'USD');
      await db.exec(`update orders set created_at=now()-interval '2 days',status='delivered' where id=601;
        insert into order_events(order_id,event,created_at) values(601,'delivered',now()-interval '1 day');
        update money_movements set confirmed_at=now()-interval '30 hours' where order_id=601`);
      await actor(db,target.advisor);
    }
    const {orderId:id}=await create(nc?{items:items.slice(0,2)}:{});
    await actor(db,uid(1));
    const deliver=async()=>{
      await db.query("update orders set status='delivered',last_modified_by=auth.uid() where id=$1",[id]);
      await db.query("insert into order_events(order_id,event,performed_by,created_at) values($1,'delivered',auth.uid(),clock_timestamp())",[id]);
    };
    const check=async(expected,total=expected.uses)=>{
      const value=await stats();
      assert.deepEqual(value.b6Vivo,expected);
      assert.equal(value.total,total);
      assert.deepEqual(decodePlayOrigin(value,pid),value);
    };
    await check(zero);
    let movement;
    if(nc)await deliver();else movement=await pay(db,id,23);
    await check(zero);
    if(nc)movement=await pay(db,id,11);else await deliver();
    await check(one);await check(one);
    // No manual refresh and no invocation of agenda or reconciliation.
    assert.equal((await row(db,'select state from app_private.crm_b6_reservation_v1 where order_id=$1',[id])).state,'reserved');
    await db.exec('begin');
    try{
      // A conflicting legacy receipt must not produce a second use or share.
      await assert.rejects(db.query(`insert into crm_play_redemptions(play_member_id,status,order_id,product_id,order_item_id,
        reserved_at,redeemed_at,created_at) select $1,'redeemed',i.order_id,i.product_id,i.id,o.created_at,
        clock_timestamp(),o.created_at from order_items i join orders o on o.id=i.order_id
        where i.order_id=$2 and i.product_id=11`,[target.mid,id]),{code:'42501'});
    }finally{await db.exec('rollback');}
    await check(one);
    await db.exec('begin');
    try{
      await db.query("update app_private.crm_b6_play_v1 set brand='muerdeme' where play_id=$1",[pid]);
      const other=await stats();
      assert.equal(other.total,0);
      assert.equal('b6Vivo' in other,false);
    }finally{await db.exec('rollback');}
    await db.exec('begin');
    try{
      await db.query(`update app_private.crm_b6_reservation_v1
        set evidence=jsonb_set(evidence,'{quote,allocationCents,0,advisor}','0') where order_id=$1`,[id]);
      await check({...zero,review:1},1);
    }finally{await db.exec('rollback');}
    await db.exec('begin');
    try{
      await db.query(`insert into money_movements(order_id,status,direction,movement_type,currency_code,amount,
        amount_usd_equivalent,movement_date,movement_group_id,confirmed_at)
        values($1,'confirmed','outflow','withdrawal','USD',1,1,current_date,gen_random_uuid(),clock_timestamp())`,[id]);
      await check(zero);
    }finally{await db.exec('rollback');}
    await check(one);
    await db.query("select void_financial_movement_v1($1,null,'Reverso ficticio')",[movement]);
    await check(zero);
  }finally{await db.close();}
});

test('B6 · el monitor no suma el cheque por segunda vez ni propaga datos privados',()=>{
  const source=readFileSync(new URL('../../src/app/app/master/plays/PlayOriginPanel.tsx',import.meta.url),'utf8');
  const exports={};
  runInNewContext(ts.transpileModule(source,{fileName:'panel.tsx',compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,{exports,require:()=>jsx});
  const render=stats=>renderToStaticMarkup(jsx.jsx(exports.default,{stats}));
  const original={play:3,assigned:1,confirmed:1,corrected:0,total:1,prior:1,declared:0,automatic:0,unknown:0,outside:0};
  assert.doesNotMatch(render(decodePlayOrigin(original,3)),/Aportes/);
  const parsed=decodePlayOrigin({...original,b6Vivo:{...one,customer:'secret'}},3);
  assert.deepEqual(parsed,{...original,b6Vivo:one});
  const html=render(parsed);
  assert.match(html,/Aplicaciones entregadas · 1/);
  for(const label of ['USD 4.00','USD 3.00','USD 1.00'])assert.ok(html.includes(label));
  assert.doesNotMatch(html,/secret/);
  for(const patch of [{uses:2},{review:1},{vivoCents:299},{advisorCents:-1},{creditCents:399}]){
    const invalid=decodePlayOrigin({...original,b6Vivo:{...one,...patch}},3);
    assert.equal(invalid.total,1);
    assert.match(render(invalid),/No se pudieron conciliar/);
  }
});
