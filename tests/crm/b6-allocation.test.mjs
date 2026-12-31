import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {installCheque,lc} from './b6-cheque-fixture.mjs';

test('Asignación en centavos de un cheque cotizado. Una sola base de VIVO sin tocar Muérdeme ni entrega',async()=>{
 const db=new PGlite();
 try{
   await installCheque(db);
   await db.exec(readFileSync('docs/grupos-tareas/allocation.sql','utf8'));
   await db.exec(readFileSync('docs/grupos-tareas/recheck.sql','utf8'));
   const quote=async()=>(await db.query('select app_private.crm_b6_allocation_v1(2,100) q')).rows[0].q;
   const before=await db.query('select * from order_items order by id');
   const decision=await quote();
   assert.deepEqual((await db.query('select app_private.crm_b6_recheck_order_v1(2,100) q')).rows[0].q,decision);
   await assert.rejects(db.query('select app_private.crm_b6_recheck_order_v1(2,100,null,3)'),{code:'P6311'});
   assert.equal(decision.state,'quote',JSON.stringify(decision));
   assert.equal(decision.redeemable,false);
   assert.equal(decision.projectedTotalCents,2300);
   assert.deepEqual(decision.allocationCents,[
    {item:2,ordinaryNet:1300,credit:347,projectedNet:953,advisor:87,company:260},
    {item:3,ordinaryNet:200,credit:53,projectedNet:147,advisor:13,company:40}]);
   assert.deepEqual(await db.query('select * from order_items order by id'),before);
   await db.exec(lc);
   await db.exec("update orders set extra_fields='{\"pricing\":{\"discount_pct\":10}}',total_usd=25.2 where id=2; update order_items set line_total_usd=14 where id=2");
   assert.equal((await quote()).allocationCents,undefined);
   await db.exec("update order_items set line_total_usd=15 where id=2; update orders set total_usd=26.1 where id=2");
   const r=await quote();
   assert.equal(r.state,'quote',JSON.stringify(r));
   for (const [field,expected] of Object.entries({ordinaryNet:1530,credit:400,projectedNet:1130,advisor:100,company:300}))
     assert.equal(r.allocationCents.reduce((n,x)=>n+x[field],0),expected);
   await db.exec('set role authenticated');
   await assert.rejects(quote(),{code:'42501'});
 }finally{await db.close();}
});
