import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';

for(const paidFirst of [true,false])test('B6 en B4 • un canje y un seguimiento retirado, '+(paidFirst?'pago previo':'entrega previa'),async()=>{
 const db=new PGlite();
 try{
   const {create,target}=await setupLinked(db);
   const {orderId:id}=await create();
   const {pid}=await row(db,'select play_id pid from crm_play_members where id=$1',[target.mid]);
   const progress=async()=>{
     await actor(db,target.advisor);
     const d=await asRole(db,'authenticated',()=>row(db,"select public.crm_b4_agenda_v1(jsonb_build_object('op','list','scope','advisor','from',current_date,'until',current_date)) data"));
     assert.ok(d.data?.tasks);
     await actor(db,uid(1));
     const {s}=await row(db,'select public.crm_b4_statistics_v1($1) s',[pid]);
     const r=await row(db,`select state,(select count(*)::int from app_private.crm_b4_history_v1
       where mid=$1 and step='withdraw') retired from app_private.crm_b6_reservation_v1 where member_id=$1`,[target.mid]);
     return [r.state,r.retired,s.total,s.confirmed];
   };
   assert.deepEqual(await progress(),['reserved',0,0,1]);
   const deliver=()=>db.exec("update orders set status='delivered',last_modified_by=auth.uid() where id=601;insert into order_events(order_id,event,performed_by,created_at) values(601,'delivered',auth.uid(),clock_timestamp())");
   let movement;
   if(paidFirst)movement=await payment(db,23,'USD');else await deliver();
   assert.deepEqual(await progress(),['reserved',0,0,1]);
   if(paidFirst)await deliver();else movement=await payment(db,23,'USD');
   assert.deepEqual(await progress(),['delivered',1,1,1]);
   assert.deepEqual(await progress(),['delivered',1,1,1]);
   await db.query("select void_financial_movement_v1($1,null,'Reverso ficticio')",[movement]);
   assert.deepEqual(await progress(),['review',1,0,1]);
   assert.equal(id,601);
 }finally{await db.close();}
});
