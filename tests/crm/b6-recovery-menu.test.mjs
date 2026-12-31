import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {writerLines} from './b6-writer-fixture.mjs';

for(const plan of [
 {arm:'A',item:101,key:'double',usd:23.99,bs:21225.16,net:21.99},
 {arm:'B',item:102,key:'double_fries',usd:24.99,bs:22109.91,net:22.74}
])test('Muérdeme '+plan.arm+' · recuperación restringida a la asignación y semana originales',async()=>{
 const db=new PGlite();
 try{
   const {root}=await setupMenu(db);
   await setupAssignment(db,root);
   if(plan.arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
   for(const name of ['reserve','writer-credit','recovery'])await db.exec(sql(name));
   // The native menu fixture already replaces the server time with this same local clock.
   await db.exec(sql('recovery').replace('create function app_private.', 'create or replace function app_private.')
     .replace('stamped:=clock_timestamp()', "stamped:=current_setting('test.local_time')::timestamptz"));
   await installMenuWriters(db);
   const lines=(await writerLines(db,20)).filter(i=>[12,13,15,plan.item].includes(Number(i.id)));
   const extra=await scalar(db,'select extra_fields v from orders where id=20');
   const fields={...extra,b6_request:{memberId:41,entryId:root.entryId,variantKey:plan.key}};
   const create=(key=randomUUID())=>asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
    $1,1,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
    [key,plan.usd,plan.bs,fields,JSON.stringify(lines)]));
   const who=n=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[user(n)]);
   const order=await create(),ref=randomUUID();
   assert.equal(order.totalUsd,plan.net);
   await who(1);
   await db.query("update orders set status='cancelled' where id=$1",[order.orderId]);
   const approve=()=>scalar(db,'select app_private.crm_b6_authorize_recovery_v1($1,41,1,$2) v',[order.orderId,ref]);
   await db.exec("select set_config('test.local_time','2027-01-10T21:00:01-04:00',false)");
   await assert.rejects(approve(),{code:'P6403'});
   await db.exec("select set_config('test.local_time','2027-01-07T17:00:00-04:00',false)");
   const decision=await approve();
   assert.equal(decision.brand,'muerdeme');
   await who(2);
   await db.exec("select set_config('test.local_time','2027-01-14T17:00:00-04:00',false)");
   await assert.rejects(create());
   await db.exec("select set_config('test.local_time','2027-01-07T17:00:00-04:00',false)");
   await db.query('insert into test_md_finance(order_id,pending_reports_count) values($1,1)',[order.orderId]);
   await assert.rejects(create(),{code:'P6401'});
   await db.exec('delete from test_md_finance');
   const key=randomUUID();
   const replacement=await create(key);
   assert.equal(replacement.totalUsd,plan.net);
   assert.deepEqual(await create(key),{...replacement,replayed:true});
   await assert.rejects(create());
   const list=await scalar(db,`select jsonb_agg(jsonb_build_array(revision,state,evidence#>>'{quote,arm}')
      order by revision) v from app_private.crm_b6_reservation_v1 where member_id=41`);
   assert.deepEqual(list,[[1,'superseded',plan.arm],[2,'reserved',plan.arm]]);
 }finally{await db.close();}
});
