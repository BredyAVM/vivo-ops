import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {scalar,user} from './b6-menu-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {payment} from './b6-cycle-fixture.mjs';
import {writerEdit,writerLines} from './b6-writer-fixture.mjs';
import {installMenuStock} from './b6-menu-stock-fixture.mjs';

const plans={
  A:{id:101,key:'double',gross:23.99,bs:21225.16,net:21.99,local:19455.66,credit:200,creditBs:176950},
  B:{id:102,key:'double_fries',gross:24.99,bs:22109.91,net:22.74,local:20119.22,credit:225,creditBs:199069},
};

// One synthetic order per arm, from native B2 creation to a legitimate refund
// of a pre-existing excess. Kitchen status and delivery event are fixture inputs.
export async function exerciseMenuRefund(db,arm,entryId,tick,{memberId=41,clientId=1}={}){
  assert.ok(db instanceof PGlite);
  const plan=plans[arm];
  await installMenuStock(db);
  const actor=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[user(id)]);
  const lines=(await writerLines(db,20)).filter(i=>[12,13,15,plan.id].includes(Number(i.id)));
  const extra=await scalar(db,'select extra_fields v from orders where id=20');
  const fields={...extra,b6_request:{memberId,entryId,variantKey:plan.key}};
  const create=key=>asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
    $1,$6,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
    [key,plan.gross,plan.bs,fields,JSON.stringify(lines),clientId]));
  const key=randomUUID();
  const order=await create(key);
  assert.deepEqual([order.orderId,order.totalUsd,order.totalBs],[601,plan.net,plan.local]);
  assert.deepEqual(await create(key),{...order,replayed:true});
  await assert.rejects(create(randomUUID()),{code:'P6210'});
  const receipt=()=>scalar(db,`select jsonb_build_array(total_usd,total_bs_snapshot,extra_fields#>'{pricing,b6_credit}',
    r.evidence->'bottleItem',r.evidence->'certificate') v from orders o
    join app_private.crm_b6_reservation_v1 r on r.order_id=o.id where o.id=601 and r.member_id=$1`,[memberId]);
  const saved=await receipt();
  const basket=await writerLines(db,601);
  const bottles=basket.filter(i=>Number(i.product_id)===222);
  assert.deepEqual(bottles.map(i=>Number(i.line_total_usd)),[1.25,1.25]);
  assert.equal(Number(basket.find(i=>Number(i.product_id)===1).line_total_usd),14);
  const certificate=await scalar(db,`select id v from app_private.muerdeme_inventory_certificates where order_id=601`);
  assert.deepEqual(saved,[plan.net,plan.local,{baseCents:Math.round(plan.gross*100),creditCents:plan.credit,
    creditBsCents:plan.creditBs,totalCents:Math.round(plan.net*100),memberId,brand:'muerdeme',revision:1},
    arm==='B'?Number(bottles[0].id):null,certificate]);
  const patch={client_id:clientId,attributed_advisor_id:user(2),source:'advisor',status:'created',fulfillment:'pickup',
    extra_fields:fields,notes:'Entrega local de ensayo'};
  await actor(4);
  const edit=await asRole(db,'authenticated',()=>writerEdit(db,{id:601,items:basket,patch}));
  assert.equal(edit.total_usd,plan.net);
  assert.equal(await scalar(db,'select notes v from orders where id=601'),patch.notes);
  assert.deepEqual(await writerLines(db,601),basket);
  assert.deepEqual(await receipt(),saved);

  const stock=async expected=>{
    const consumed=await scalar(db,`select coalesce(jsonb_object_agg(id::text,100-current_stock_units),'{}') v
      from inventory_items where current_stock_units<>100`);
    assert.deepEqual(consumed,expected);
    assert.equal(await scalar(db,`select count(*)::int v from inventory_movements where order_id=601 and movement_type='sale_out'`),
      Object.keys(expected).length);
  };
  const finances=()=>scalar(db,`select jsonb_build_array(total_usd,confirmed_paid_usd,pending_usd,overpaid_usd) v
    from public.get_order_financial_state(601)`);
  const check=async state=>{
    const reservation=await scalar(db,'select app_private.crm_b6_reconcile_order_v1(601,$1) v',[memberId]);
    assert.equal(reservation.state,state);
    assert.equal(reservation.redeemable,false);
    assert.deepEqual(await receipt(),saved);
  };
  await actor(1);
  await stock({});
  assert.deepEqual(await finances(),[plan.net,0,plan.net,0]);
  tick();
  await payment(db,plan.net,'USD');
  assert.deepEqual(await finances(),[plan.net,plan.net,0,0]);
  await check('reserved');
  await stock({});
  tick();
  const status=value=>db.query('update orders set status=$1 where id=601',[value]);
  await status('confirmed');
  await status('in_kitchen');
  await db.query('select app_private.inventory_materialize_order_commitment_v1(601,$1)',[user(1)]);
  await status('ready');
  await status('ready');
  const food={1:1,2:0.2,3:0.02,...(arm==='B'?{5:0.1}:{}),116:1};
  await stock(food);
  await check('reserved');
  tick();
  await status('delivered');
  await status('delivered');
  await db.exec("insert into order_events(order_id,event,created_at) values(601,'delivered',clock_timestamp())");
  const sold={...food,115:2};
  await stock(sold);
  await check('delivered');
  await check('delivered');

  const request=randomUUID(),approve=randomUUID(),execute=randomUUID();
  const change=JSON.stringify([{line_key:'refund',money_account_id:2,currency_code:'USD',amount:3}]);
  const ask=()=>scalar(db,"select public.counter_request_refund($1,601,$2,'Saldo previo de ensayo') v",[request,change]);
  const refund=()=>scalar(db,"select public.counter_execute_refund($1,$2,current_date,'Devolución de ensayo') v",[execute,request]);
  await actor(6);
  await assert.rejects(ask(),/exceeds the available order credit/);
  tick();
  // Synthetic payment excess only. Neither the benefit nor its credit is refundable cash.
  await db.exec(`insert into money_movements(order_id,status,direction,movement_type,currency_code,amount,amount_usd_equivalent,
    movement_date,movement_group_id,confirmed_at) values(601,'confirmed','inflow','order_payment','USD',3,3,current_date,gen_random_uuid(),clock_timestamp())`);
  assert.equal((await finances())[3],3);
  assert.equal((await ask()).status,'pending');
  await assert.rejects(refund(),/approved before execution/);
  await actor(4);
  const decision=await scalar(db,"select public.counter_decide_authorization($1,$2,'approve','Saldo confirmado') v",[approve,request]);
  assert.equal(decision.status,'approved');
  await actor(6);
  const result=await refund();
  assert.equal(result.status,'executed');
  assert.deepEqual(await refund(),result);
  assert.deepEqual(await finances(),[plan.net,plan.net,0,0]);
  assert.deepEqual(await scalar(db,`select jsonb_build_array(count(*),sum(amount_usd_equivalent)) v
    from money_movements where movement_type='withdrawal' and order_id=601 and status='confirmed'`),[1,3]);
  await actor(1);
  await check('review');
  await check('review');
  await actor(2);
  await assert.rejects(create(randomUUID()),{code:'P6204'});
  assert.equal(await scalar(db,"select count(*)::int v from orders where id>=601"),1);
  assert.equal(await scalar(db,"select count(*)::int v from app_private.order_first_contact_v1 where order_id=601"),1);
  assert.equal(await scalar(db,"select count(*)::int v from app_private.crm_b6_reservation_v1 where member_id=$1",[memberId]),1);
  assert.equal(await scalar(db,"select count(*)::int v from test_inventory_issues where order_id=601 and not resolved"),0);
  await stock(sold);
  assert.deepEqual(await receipt(),saved);
  assert.deepEqual((await scalar(db,'select history v from app_private.crm_b6_reservation_v1 where member_id=$1',[memberId])).map(e=>e.state),
    ['reserved','delivered','review']);
}
