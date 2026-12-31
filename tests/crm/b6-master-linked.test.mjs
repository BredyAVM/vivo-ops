import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {actor,row,uid} from './b6-cycle-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
test('B6 • el Máster delegado conserva el asesor real al crear y B2 reconoce al cliente',async()=>{
 const db=new PGlite();
 try{
   const {create,target,extra}=await setupLinked(db);
   const payload={legacy:true,extra:{...extra,b6_delegated_advisor:target.advisor,ui:{quote_only:false}}};
   await assert.rejects(create(payload),{code:'42501'});
   for(const n of [5,6]){
     await actor(db,uid(n));
     await assert.rejects(create(payload),{code:'42501'});
   }
   await actor(db,uid(4));
   await assert.rejects(create({...payload,extra:{...payload.extra,counter:{quick_sale:true}}}),{code:'42501'});
   await assert.rejects(create({...payload,extra:{...payload.extra,b6_delegated_advisor:uid(5)}}));
   assert.equal((await row(db,'select count(*)::int n from orders')).n,0);
   const created=await create(payload);
   assert.equal(created.totalUsd,23);
   assert.deepEqual(await create(payload),{...created,replayed:true});
   assert.equal((await row(db,"select count(*)::int n from order_timeline_events where payload ? 'b6_finalize'")).n,0);
   assert.equal((await row(db,"select count(*)::int n from orders where extra_fields ?| array['b6_request','b6_delegated_advisor']")).n,0);
   assert.deepEqual(await row(db,`select o.created_by_user_id actor,o.attributed_advisor_id advisor,fc.team,fc.initiator,fc.source
     from orders o join app_private.order_first_contact_v1 fc on fc.order_id=o.id where o.id=$1`,[created.orderId]),
     {actor:uid(4),advisor:target.advisor,team:'master',initiator:'client',source:'automatic'});
 }finally{await db.close();}
});
