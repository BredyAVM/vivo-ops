import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {row} from './b6-cycle-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {writerEdit,writerLines} from './b6-writer-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';

test('B6 • volver a ambos escritores previos conserva la promesa y permite ventas ordinarias',async()=>{
 const db=new PGlite();
 try{
   const {create,target,restoreWriters,items}=await setupLinked(db);
   const {orderId:id}=await create();
   const lines=await writerLines(db,id);
   const patch={client_id:target.client,attributed_advisor_id:target.advisor,source:'advisor',status:'created',fulfillment:'pickup',
     extra_fields:{pricing:{fx_rate:10}}};
   await db.exec("update app_private.crm_b6_switch_v1 set enabled=false");
   await restoreWriters();
   const read=()=>row(db,"select total_usd::float usd,extra_fields#>'{pricing,b6_credit}' receipt from orders where id=$1",[id]);
   const original=await read();
   assert.equal(original.usd,23);
   await assert.rejects(asRole(db,'authenticated',()=>writerEdit(db,{id,patch,items:lines})),{code:'P6516'});
   assert.deepEqual(await read(),original);
   await assert.rejects(create({request:randomUUID()}),{code:'P6516'});
   const plain=await create({request:randomUUID(),extra:{},items:items.slice(0,2)});
   assert.equal(plain.totalUsd,15);
   const saved=await asRole(db,'authenticated',()=>writerEdit(db,{id:plain.orderId,patch,items:items.slice(0,1)}));
   assert.equal(saved.total_usd,13);
   assert.equal((await row(db,'select count(*)::int n from app_private.crm_b6_reservation_v1')).n,1);
   assert.deepEqual(await read(),original);
 }finally{await db.close();}
});
