import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {payment} from './b6-cycle-fixture.mjs';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {exerciseMenuRefund} from './b6-menu-integral-fixture.mjs';

import {installFinance,installRefund} from './b6-public-menu-finance-fixture.mjs';

for(const arm of ['A','B']){
  test('B6 · Muérdeme '+arm+' · pedido, edición, recibo, cobro, existencias y devolución autorizada en una sola base',async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-07T17:00:00-04:00')});
    const db=new PGlite();
    try{
      const {root}=await setupMenu(db);
      await setupAssignment(db,root);
      if(arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
      await db.query("insert into public.profiles(id,is_active) values($1,true)",[user(6)]);
      await db.query("insert into public.user_roles(user_id,role) values($1,'counter')",[user(6)]);
      for(const name of ['reserve','writer-credit'])await db.exec(reservationSql(name));
      await installMenuWriters(db);
      await installFinance(db);
      await installRefund(db);
      await exerciseMenuRefund(db,arm,root.entryId,()=>t.mock.timers.tick(1000));
    }catch(err){
      if(err.where)throw Error(err.message+' '+err.where.slice(-450));
      throw err;
    }finally{await db.close();}
  });
}

for(const [arm,key,net] of [['A','double',30.48],['B','double_fries',30.23]]) {
  test('B6 · Muérdeme '+arm+' · cobro neto, entrega y reverso en pedido mixto',async t=>{
    // Only the process clock moves. Never alter the financial SQL or set paid flags.
    t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-07T17:00:00-04:00')});
    const db=new PGlite();
    try{
      const {root}=await setupMenu(db);
      await setupAssignment(db,root);
      if(arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
      const extra=await scalar(db,'select extra_fields v from orders where id=20');
      const items=(await db.query(`select product_id,qty,notes,'USD'::text pricing_origin_currency,pricing_origin_amount,
        unit_price_usd_snapshot,line_total_usd,unit_price_bs_snapshot,line_total_bs_snapshot from order_items where order_id=20 order by id`)).rows;
      for(const name of ['reserve','writer-credit'])await db.exec(reservationSql(name));
      await installMenuWriters(db);
      await installFinance(db);
      const req={memberId:41,entryId:root.entryId,variantKey:key};
      const order=await asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
        $1,1,'pickup',32.48,28736.69,null,null,null,null,$2,$3,null,'client',null,null) v`,
        [randomUUID(),{...extra,b6_request:req},JSON.stringify(items)]));
      assert.deepEqual([order.orderId,order.totalUsd],[601,net]);
      const actor=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[user(id)]);
      await actor(1);
      const verify=async(paid,pending,state)=>{
        const amounts=await scalar(db,`select jsonb_build_array(total_usd,confirmed_paid_usd,pending_usd) v from public.get_order_financial_state(601)`);
        assert.deepEqual(amounts,[net,paid,pending]);
        const reservation=await scalar(db,'select app_private.crm_b6_reconcile_order_v1(601,41) v');
        assert.equal(reservation.state,state);
        assert.equal(reservation.redeemable,false);
      };
      await verify(0,net,'reserved');
      t.mock.timers.tick(1000);
      const id=await payment(db,net,'USD');
      assert.equal(await scalar(db,'select count(*)::int v from money_movements where order_id=601'),1);
      await verify(net,0,'reserved');
      t.mock.timers.tick(1000);
      // Synthetic delivery input, not a simulation of a payment or a kitchen UI.
      await db.exec(`update orders set status='delivered' where id=601;
        insert into order_events(order_id,event,created_at) values(601,'delivered',clock_timestamp());`);
      await verify(net,0,'delivered');
      t.mock.timers.tick(1000);
      const reverse=()=>scalar(db,"select public.void_financial_movement_v1($1,null,'Corrección del pago ficticio') v",[id]);
      await actor(2);
      await assert.rejects(reverse(),{code:'42501'});
      await actor(1);
      await verify(net,0,'delivered');
      assert.equal((await reverse()).replayed,false);
      await verify(0,net,'review');
      assert.equal((await reverse()).replayed,true);
      await verify(0,net,'review');
      const history=await scalar(db,'select history v from app_private.crm_b6_reservation_v1 where order_id=601 and member_id=41');
      assert.deepEqual(history.map(e=>[e.state,e.reason,e.actor]),[
        ['reserved',undefined,user(2)],['delivered','paid_delivery',user(1)],['review','settlement_exception',user(1)]
      ]);
      assert.deepEqual(await scalar(db,`select jsonb_build_array(
         (select count(*) from app_private.crm_b6_reservation_v1 where order_id=601),
         (select count(*) from financial_void_operations where root_movement_id=$1),
         (select jsonb_agg(status) from money_movements where order_id=601)) v`,[id]),[1,1,['voided']]);
    }catch(err){
      if(err.where)throw Error(err.message+' '+err.where.slice(-450));
      throw err;
    }finally{await db.close();}
  });
}
