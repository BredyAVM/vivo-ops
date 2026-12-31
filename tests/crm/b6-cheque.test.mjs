import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {installCheque,lc,receipt,complete} from './b6-cheque-fixture.mjs';

test('VF22 · NC y LC · contrato privado sin escritor ni autorización operativa',async t=>{
 const db=new PGlite();
 const run=s=>db.exec(s);
 const one=s=>db.query(s).then(r=>r.rows[0]);
 const read=async()=>{
   const {result}=await one('select app_private.crm_b6_cheque_v1(2,100) result');
   assert.equal(result.writable,false);
   return result;
 };
 const sample=async sql=>{
   await run('begin');
   try{
     if(sql)await run(sql);
     const first=await read();
     assert.deepEqual(await read(),first);
     return first;
   }finally{await run('rollback');}
 };
 try{
   await installCheque(db);
   await t.test('Solo un contrato privado explícito y el actor atribuido. No basta un cupón de $4',async()=>{
     for(const role of ['anon','authenticated','service_role']){
       await run('set role '+role);
       await assert.rejects(read(),{code:'42501'});
       await run('reset role');
     }
     for(const sql of [
       "update app_private.crm_group_history_v1 set plan=plan#-'{groups,0,cheque}'",
       "update crm_plays set rules_snapshot=rules_snapshot||'{\"coupon_draft\":{}}'",
       "update app_private.crm_b6_play_v1 set kind='contact'",
       "update app_private.crm_b6_play_v1 set brand='muerdeme'",
       "update user_roles set role='counter'",
       "update profiles set is_active=false"
     ])assert.equal((await sample(sql)).state,'unavailable');
     assert.equal((await sample("update orders set source='counter' where id=2")).reason,'owner_or_channel');
     assert.equal((await sample("update orders set source='master' where id=2;update user_roles set role='master'")).state,'quote');
     assert.equal((await sample("update orders set attributed_advisor_id=gen_random_uuid() where id=2")).reason,'owner_or_channel');
   });
   await t.test('Una orden mixta $13 + $2 bebida + $9 MD + $3 envío · $15 elegibles, $23 tras cheque',async()=>{
     const r=await sample();
     assert.equal(r.state,'quote');assert.equal(r.eligibleCents,1500);assert.equal(r.quotedCents,400);
     assert.equal(r.projectedTotalCents,2300);
     assert.equal(r.advisorCents+r.vivoCents+r.discountCents,0);assert.equal(r.consumed,false);
     assert.equal((await sample(lc)).state,'quote');
     assert.equal(Number((await one('select count(*) n from crm_play_redemptions')).n),0);
     assert.equal(Number((await one('select total_usd n from orders where id=2')).n),27);
   });
   await t.test('Mínimo nativo · descuento ordinario, bebida bonificada parcial, envío y otra marca',async()=>{
     const borders=[
       ["update order_items set line_total_usd=12.99 where id=2",1499,'below_minimum'],
       ["update order_items set line_total_usd=14 where id=2;update orders set extra_fields='{\"pricing\":{\"discount_pct\":10}}' where id=2",1440,'below_minimum'],
       ["update order_items set crm_play_member_id=999,crm_coupon_discount_usd=1 where id=3",1300,'review'],
       ["update order_items set product_id=4 where id=3",1300,'below_minimum'],
       ["update order_items set product_id=3 where id=3",1300,'below_minimum'],
       ["update order_items set crm_play_member_id=999 where id in (2,3)",0,'not_purchase']
     ];
     for(const [sql,base,state] of borders){
       const r=await sample(sql);assert.equal(r.eligibleCents,base);assert.equal(r.state,state);
       assert.equal(r.discountCents,0);
     }
   });
   await t.test('NC · 336 horas desde el último de entrega y cobro, sin reinicio por saludo o tanda',async()=>{
     const first=await one("select max(confirmed_at)+interval '336 hours' as expires from money_movements");
     assert.equal(Date.parse((await sample()).expiresAt),first.expires.getTime());
     const expired=`update orders set created_at=now()-interval '21 days' where id=1;
       update order_events set created_at=now()-interval '18 days';
       update money_movements set confirmed_at=now()-interval '16 days';`;
     assert.equal((await sample(expired)).state,'expired');
     assert.equal((await sample(expired+lc)).state,'quote');
     assert.equal((await sample("delete from order_events")).reason,'prior_review');
     assert.equal((await sample("delete from money_movements")).reason,'prior_review');
     assert.equal((await sample("insert into commercial_vivo_order_facts values(1,'historical','purchase',10)")).reason,'historical_purchase');
   });
   await t.test('Una recuperación válida por debajo de $15 consume la oportunidad incluso con otro operador',async()=>{
     for(const mode of ['',lc]){
       const below=await sample(mode+`update order_items set line_total_usd=4 where id=2;
         update orders set total_usd=18,source='counter',attributed_advisor_id=null where id=2;`+complete);
       assert.equal(below.state,'below_minimum_consumed');assert.equal(below.eligibleCents,600);
       assert.equal(below.consumed,true);assert.equal(below.discountCents,0);
       const prior=`insert into orders(id,client_id,created_at,status,total_usd,attributed_advisor_id)
         values(3,1,now()-interval '2 days','delivered',6,gen_random_uuid());
         insert into order_items(id,order_id,product_id,line_total_usd) values(8,3,1,6);
         insert into order_events values(3,'delivered',now()-interval '44 hours');
         insert into money_movements(order_id,amount_usd_equivalent,confirmed_at) values(3,6,now()-interval '42 hours');
         insert into mock_balance(order_id,confirmed_paid_usd,payment_status) values(3,6,'paid');`;
       assert.equal((await sample(mode+prior)).state,'already_consumed');
       assert.equal((await sample(mode+prior+"update orders set status='ready' where id=3")).reason,'competing_order');
     }
   });
   await t.test('Un pedido espontáneo no acredita exposición. Si faltó la promesa se retiene su resolución',async()=>{
     assert.equal((await sample(complete+"update app_private.crm_b4_work_v1 set sent=false,finished=false")).state,'spontaneous');
     const omitted=await sample(complete);
     assert.equal(omitted.state,'promise_review');assert.equal(omitted.consumed,true);
     assert.equal(omitted.advisorCents+omitted.vivoCents,0);
     assert.equal((await sample("delete from app_private.crm_b4_history_v1")).reason,'promise_unverified');
   });
   await t.test('Cobro previo, reverso, ajuste, falta de conciliación o comprobante anterior impiden emitir o reabrir',async()=>{
     const advance=`insert into money_movements(order_id,amount_usd_equivalent,confirmed_at) values(2,5,now()-interval '6 hours');
       update mock_balance set confirmed_paid_usd=5,payment_status='partial' where order_id=2;`;
     assert.equal((await sample(advance)).reason,'payment_started');
     assert.equal((await sample(advance+receipt())).reason,'receipt_or_timing');
     assert.equal((await sample(complete+"update money_movements set status='voided' where order_id=2")).reason,'payment_evidence');
     assert.equal((await sample("insert into order_balance_adjustments_v1 values(2)")).reason,'line_evidence');
     assert.equal((await sample("update mock_balance set pending_reports_count=1 where order_id=2")).reason,'financial_review');
     assert.equal((await sample(receipt()+"update crm_play_redemptions set status='voided'")).reason,'existing_or_reversed_use');
     assert.equal((await sample(receipt()+"update crm_play_redemptions set order_id=3")).reason,'existing_or_reversed_use');
   });
   await t.test('Reserva no genera aporte. Conciliación sintética del uso efectivo y redondeo acumulado 75/25',async()=>{
     const held=await sample(receipt()+"update crm_play_redemptions set status='reserved',redeemed_at=null");
     assert.equal(held.state,'reserved');assert.equal(held.consumed,false);assert.equal(held.advisorCents+held.vivoCents,0);
     for(const [used,vivo,advisor] of [[400,300,100],[200,150,50],[110,82,28],[102,76,26],[1,1,0]]){
       const r=await sample(receipt(used)+complete);
       assert.equal(r.state,used===400?'applied':'partial_credit_review');assert.equal(r.consumed,true);
       assert.equal(r.discountCents,used);assert.equal(r.advisorCents,advisor);assert.equal(r.vivoCents,vivo);
       assert.equal(r.advisorCents+r.vivoCents,used);
     }
     assert.equal((await sample(receipt()+complete+"update crm_play_redemptions set advisor_charge_usd=2")).reason,'split_mismatch');
     assert.equal((await sample(receipt()+complete+"update order_items set line_total_usd=9.01 where id=4")).reason,'receipt_total_review');
     assert.equal((await sample(receipt()+complete+"update order_items set crm_coupon_source_amount=8 where id=6")).reason,'receipt_or_timing');
     assert.equal((await sample(receipt()+complete+"insert into crm_play_redemptions select * from crm_play_redemptions")).reason,'receipt_or_timing');
   });
 }finally{await db.close();}
});
