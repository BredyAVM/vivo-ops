import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';
const approveSql='select app_private.crm_b6_authorize_recovery_v1($1,$2,$3,$4) decision';
const table='app_private.crm_b6_reservation_v1';
const start=async(db,kind)=>{
 const setup=await setupLinked(db,kind);
 await db.exec(reservationSql('recovery'));
 return setup;
};

test('LC · conservar promesa, conciliar por Admin, reaplicar una vez y mantener la medición B4',async()=>{
 const db=new PGlite();
 try{
   const {create,target}=await start(db);
   const order=await create();
   const id=order.orderId,ref=randomUUID(),mid=target.mid;
   const approve=(v=1,key=ref)=>row(db,approveSql,[id,mid,v,key]);
   const replace=(request=randomUUID())=>create({request});
   const state=()=>row(db,`select state,recovery_ref,revision,history,evidence from ${table} where order_id=$1`,[id]);
   const original=await state();
   const agenda=async()=>{
     const {data}=await asRole(db,'authenticated',()=>row(db,"select public.crm_b4_agenda_v1(jsonb_build_object('op','list','scope','advisor','from',current_date,'until',current_date)) data"));
     assert.ok(data?.tasks);
   };
   const follow=()=>row(db,`select w.closed,
      (select count(*)::int from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 t on t.id=l.task
        where l.member=w.mid and l.live and t.status='open' and l.step='follow_up') pending,
      (select count(*)::int from app_private.crm_b4_history_v1 h where h.mid=w.mid and h.step='withdraw') retired
     from app_private.crm_b4_work_v1 w where w.mid=$1`,[mid]);
   assert.deepEqual(await follow(),{closed:false,pending:1,retired:0});
   await actor(db,uid(1));
   await assert.rejects(approve(),{code:'P6403'});
   await db.query("update orders set status='cancelled' where id=$1",[id]);
   await actor(db,target.advisor);
   await agenda();
   assert.deepEqual(await follow(),{closed:true,pending:0,retired:1});
   await assert.rejects(replace(),{code:'P6401'});
   for(const profile of [target.advisor,uid(4),uid(6)]){
     await actor(db,profile);
     await assert.rejects(approve(),{code:'42501'});
   }
   await actor(db,uid(1));
   await assert.rejects(asRole(db,'authenticated',()=>approve()),{code:'42501'});
   await assert.rejects(approve(2),{code:'P6403'});
   await assert.rejects(approve(1,null),{code:'P6403'});
   const approved=await approve();
   assert.equal(approved.decision.redeemable,false);
   assert.deepEqual(await approve(),approved);
   await assert.rejects(approve(1,randomUUID()),{code:'P6403'});
   const hold=await state();
   assert.deepEqual([hold.state,hold.recovery_ref,hold.history.length],['cancelled',ref,3]);
   assert.deepEqual(hold.evidence,original.evidence);
   await actor(db,target.advisor);
   // Alternative closure in the isolated fixture. An approved cancellation
   // never overrides another reason for withdrawing a follow-up.
   await db.exec('begin');
   try{
     await db.query("update app_private.crm_b4_history_v1 set reason='Preferencia' where mid=$1 and step='withdraw'",[mid]);
     await assert.rejects(replace(),{code:'P6401'});
   }finally{await db.exec('rollback');}
   await db.exec("update app_private.crm_b6_switch_v1 set enabled=false");
   await assert.rejects(replace());
   await db.exec("update app_private.crm_b6_switch_v1 set enabled=true");
   await db.query('update profiles set is_active=false where id=$1',[uid(1)]);
   await assert.rejects(replace(),{code:'P6401'});
   await db.query('update profiles set is_active=true where id=$1',[uid(1)]);
   await db.exec(`insert into payment_reports(order_id,status,operation_date,reported_currency_code,
      reported_amount,reported_amount_usd_equivalent,reported_money_account_id,created_by_user_id)
      values(601,'pending',current_date,'USD',1,1,2,auth.uid())`);
   await assert.rejects(replace(),{code:'P6401'});
   assert.deepEqual(await state(),hold);
   await db.exec("delete from payment_reports where order_id=601");
   await db.exec("insert into order_events(order_id,event,performed_by,created_at) values(601,'delivered',auth.uid(),clock_timestamp())");
   await assert.rejects(replace(),{code:'P6401'});
   await db.exec("delete from order_events where order_id=601 and event='delivered'");
   await db.exec("create function public.fail_test() returns trigger language plpgsql as $$begin raise exception 'falla ficticia';end$$;create trigger fail_test after insert on app_private.crm_b6_reservation_v1 for each row execute function public.fail_test()");
   await assert.rejects(replace(),/falla ficticia/);
   assert.deepEqual(await state(),hold);
   await db.exec("drop trigger fail_test on app_private.crm_b6_reservation_v1");
   const key=randomUUID(),next=await replace(key);
   assert.equal(next.totalUsd,23);
   await agenda();
   assert.deepEqual(await follow(),{closed:true,pending:0,retired:1});
   assert.deepEqual(await replace(key),{...next,replayed:true});
   await assert.rejects(replace());
   const old=await state();
   assert.deepEqual([old.state,old.history.length,old.evidence],['superseded',4,original.evidence]);
   const current=await row(db,`select state,revision,prior_order_id::int original,credit_cents::int credit
     from ${table} where order_id=$1`,[next.orderId]);
   assert.deepEqual(current,{state:'reserved',revision:2,original:id,credit:400});
   await actor(db,uid(1));
   assert.deepEqual(await approve(),approved);
   await assert.rejects(db.exec("update orders set status='created' where id=601"),{code:'P6516'});
   // Use the actual replacement id: failed transactions intentionally consume sequences.
   await db.query(`insert into payment_reports(order_id,status,operation_date,reported_currency_code,
     reported_amount,reported_amount_usd_equivalent,reported_money_account_id,created_by_user_id)
     values($1,'pending',current_date,'USD',23,23,2,auth.uid())`,[next.orderId]);
   const {movement}=await row(db,`select app_private.confirm_payment_report_atomic_v1(jsonb_build_object(
    'reportId',id,'accountId',2,'currency','USD','amount',23,'rate',null,'date',operation_date,
    'handling',null,'changeLines','[]'::jsonb,'requireExplicitHandling',true))->>'movementId' movement
    from payment_reports where order_id=$1`,[next.orderId]);
   await db.query("update orders set status='delivered',last_modified_by=auth.uid() where id=$1",[next.orderId]);
   await db.query("insert into order_events(order_id,event,performed_by,created_at) values($1,'delivered',auth.uid(),clock_timestamp())",[next.orderId]);
   const progress=async()=>{
     await actor(db,target.advisor);
     await asRole(db,'authenticated',()=>row(db,"select public.crm_b4_agenda_v1(jsonb_build_object('op','list','scope','advisor','from',current_date,'until',current_date)) data"));
     await actor(db,uid(1));
     const {s}=await row(db,'select public.crm_b4_statistics_v1(play_id) s from crm_play_members where id=$1',[mid]);
     const {retired}=await row(db,"select count(*)::int retired from app_private.crm_b4_history_v1 where mid=$1 and step='withdraw'",[mid]);
     return [s.total,s.confirmed,retired];
   };
   assert.deepEqual(await progress(),[1,1,1]);
   assert.deepEqual(await progress(),[1,1,1]);
   await db.query("select void_financial_movement_v1($1,null,'Reverso ficticio')",[movement]);
   assert.deepEqual(await progress(),[0,1,1]);
   await assert.rejects(row(db,approveSql,[next.orderId,mid,2,randomUUID()]),{code:'P6403'});
 }finally{await db.close();}
});

test('NC · retomar solamente la segunda compra válida tras anulación conciliada',async()=>{
 const db=new PGlite();
 try{
   const {create,target,items}=await start(db,'new_client');
   await create({items:[items[0]],extra:{},request:randomUUID()});
   await actor(db,uid(1));await payment(db,13,'USD');
   await db.exec(`update orders set created_at=now()-interval '2 days',status='delivered' where id=601;
     insert into order_events(order_id,event,created_at) values(601,'delivered',now()-interval '1 day');
     update money_movements set confirmed_at=now()-interval '30 hours' where order_id=601`);
   await actor(db,target.advisor);
   const second=await create({items:items.slice(0,2)});
   await actor(db,uid(1));
   await db.query("update orders set status='cancelled' where id=$1",[second.orderId]);
   await row(db,approveSql,[second.orderId,target.mid,1,randomUUID()]);
   await actor(db,target.advisor);
   await assert.rejects(create({items:[items[0]],request:randomUUID()}));
   const next=await create({items:items.slice(0,2),request:randomUUID()});
   assert.equal(next.totalUsd,11);
   await assert.rejects(create({request:randomUUID()}));
 }finally{await db.close();}
});

test('LC · cobro anterior y reverso impiden autorización',async()=>{
 const db=new PGlite();
 try {
   const {create,target}=await start(db);
   const order=await create();
   await actor(db,uid(1));
   const movement=await payment(db,10,'USD');
   await db.query("select void_financial_movement_v1($1,null,'Reverso ficticio')",[movement]);
   await db.query("update orders set status='cancelled' where id=$1",[order.orderId]);
   await assert.rejects(row(db,approveSql,[order.orderId,target.mid,1,randomUUID()]),{code:'P6403'});
   await actor(db,target.advisor);
   await assert.rejects(create({request:randomUUID()}));
 }finally{await db.close();}
});
