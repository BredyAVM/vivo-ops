import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {randomUUID} from 'node:crypto';

test('NC • primera compra positiva anterior al corte, segunda desde $15, no tercera',async()=>{
 const db=new PGlite();
 try {
   const {create,target,items}=await setupLinked(db,'new_client');
   const first=await create({items:[items[0]],extra:{},request:randomUUID()});
   assert.equal(first.orderId,601);
   await actor(db,uid(1));
   await payment(db,13,'USD');
   // Backdate only this synthetic first purchase to precede the draft cut.
   await db.exec(`update orders set created_at=now()-interval '2 days',status='delivered' where id=601;
     insert into order_events(order_id,event,created_at) values(601,'delivered',now()-interval '1 day');
     update money_movements set confirmed_at=now()-interval '30 hours' where order_id=601`);
   await actor(db,target.advisor);
   const second=await create({items:items.slice(0,2)});
   assert.equal(second.totalUsd,11);
   assert.equal(second.totalBs,110);
   await assert.rejects(create({request:randomUUID()}));
   assert.equal((await row(db,'select count(*)::int n from orders')).n,2);
   assert.equal((await row(db,'select count(*)::int n from app_private.crm_b6_reservation_v1')).n,1);
 }finally{await db.close();}
});
