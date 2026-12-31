import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {setupLinked} from './b6-linked-fixture.mjs';
import {actor,uid,row,payment,checkBalance} from './b6-cycle-fixture.mjs';

for(const kind of ['new_client','reconnect']) test(kind+' · recibo por marca, consumo, pago mixto y devolución autorizada',async()=>{
 const db=new PGlite();
 try{
   const {create,target,items}=await setupLinked(db,kind);
   if(kind==='new_client'){
     await create({items:items.slice(0,1),extra:{},request:randomUUID()});
     await actor(db,uid(1));await payment(db,13,'USD');
     await db.exec("update orders set created_at=now()-interval '2 days',status='delivered' where id=601;insert into order_events(order_id,event,created_at) values(601,'delivered',now()-interval '1 day');update money_movements set confirmed_at=now()-interval '30 hours' where order_id=601");
     await actor(db,target.advisor);
   }
   // In this basket product 13 is the paid MD item and 14 is delivery.
   await db.exec(`update products set inventory_policy='none',inventory_enabled=false where id=14;
     update product_inventory_links set product_id=13 where product_id=14`);
   const {orderId}=await create();
   assert.equal(orderId,kind==='new_client'?602:601);
   const sql=q=>q.replaceAll('601',String(orderId));
   const receipt=await row(db,sql(`select r.evidence#>'{quote,allocationCents}' allocation,
       o.extra_fields#>'{pricing,b6_credit}' credit, o.total_usd::float total
       from app_private.crm_b6_reservation_v1 r join orders o on o.id=r.order_id where o.id=601`));
   const eligible=(await db.query(sql('select id::int n from order_items where order_id=601 and product_id in (11,12) order by id'))).rows;
   assert.deepEqual(receipt.allocation.map(x=>x.item),eligible.map(x=>x.n));
   const sums=['ordinaryNet','credit','projectedNet','advisor','company'].map(key=>receipt.allocation.reduce((a,x)=>a+x[key],0));
   assert.deepEqual(sums,[1500,400,1100,100,300]);
   assert.equal(receipt.total,11+9+3);
   assert.equal(receipt.credit.totalCents,2300);
   const state=async()=> (await row(db,sql('select app_private.crm_b6_reconcile_order_v1(601,$1) s'),[target.mid])).s.state;
   const stock=async()=> (await db.query('select current_stock_units::int qty from inventory_items order by id')).rows.map(x=>x.qty);
   const opening=await stock();
   // The qualifying first NC purchase also consumed twelve units.
   assert.deepEqual(opening,[kind==='new_client'?88:100,100,100]);
   const remaining=[opening[0]-12,99,99];
   await actor(db,uid(1));
   await payment(db,10,'USD',orderId);await checkBalance(db,10,13,orderId);
   assert.equal(await state(),'reserved');
   await payment(db,130,'VES',orderId);await checkBalance(db,23,0,orderId);
   await db.exec(sql("update orders set status='in_kitchen',last_modified_by=auth.uid() where id=601; select app_private.inventory_materialize_order_commitment_v1(601,auth.uid())"));
   for(const s of ['ready','delivered','delivered'])await db.query(sql('update orders set status=$1 where id=601'),[s]);
   await db.exec(sql("insert into order_events(order_id,event,performed_by,created_at) values(601,'delivered',auth.uid(),clock_timestamp())"));
   assert.equal(await state(),'delivered');
   assert.deepEqual(await stock(),remaining);
   assert.equal((await db.query('select * from test_inventory_issues')).rows.length,0);
   const ref=randomUUID(),approval=randomUUID(),payout=randomUUID();
   const ask=()=>row(db,sql("select counter_request_refund($1,601,$2,'Saldo ficticio') r"),
     [ref,JSON.stringify([{line_key:'refund',money_account_id:2,currency_code:'USD',amount:3}])]);
   const refund=()=>row(db,"select counter_execute_refund($1,$2,current_date,'Saldo ficticio') r",[payout,ref]);
   await actor(db,uid(6));
   await assert.rejects(ask(),/exceeds the available order credit/);
   // Extra credit is a synthetic input, never a second payment attempt on a live order.
   await db.exec(sql("insert into money_movements(order_id,status,direction,movement_type,currency_code,amount,amount_usd_equivalent,movement_date,movement_group_id,confirmed_at) values(601,'confirmed','inflow','order_payment','USD',3,3,current_date,gen_random_uuid(),clock_timestamp())"));
   assert.equal((await ask()).r.status,'pending');
   await assert.rejects(refund(),/approved before execution/);
   await actor(db,uid(4));
   assert.equal((await row(db,"select counter_decide_authorization($1,$2,'approve','Crédito conciliado') r",[approval,ref])).r.status,'approved');
   await actor(db,uid(6));
   const paid=await refund();
   assert.equal(paid.r.status,'executed');assert.deepEqual(await refund(),paid);
   await actor(db,uid(1));
   await checkBalance(db,23,0,orderId);
   assert.equal(await state(),'review');
   assert.deepEqual(await stock(),remaining);
   assert.equal((await row(db,"select count(*)::int n from money_movements where direction='outflow'")).n,1);
 }catch(e){throw Error(e.message+' '+(e.where??'').slice(-250),{cause:e});}finally{await db.close();}
});
