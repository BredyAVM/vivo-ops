import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {asRole} from './b6-activation-fixture.mjs';
import {actor,checkBalance,payment,row,uid} from './b6-cycle-fixture.mjs';
import {writerEdit,writerLines} from './b6-writer-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
test('LC • guarda el cheque con la orden del asesor y conserva la base sin modificar las líneas',async()=>{
 const db=new PGlite();
 try{
   const {create,target,extra}=await setupLinked(db);
   const result=await create();
   const id=result.orderId;
   assert.equal(result.totalUsd,23);
   assert.equal(result.totalBs,230);
   const state=()=>row(db,`select o.total_usd::float total,o.total_bs_snapshot::float bs,o.extra_fields#>'{pricing,b6_credit}' receipt,
    (select count(*)::int from app_private.order_first_contact_v1 where order_id=o.id) origins,
    (select count(*)::int from app_private.crm_b6_reservation_v1 where order_id=o.id) uses
    from orders o where id=$1`,[id]);
   const saved=await state();
   assert.deepEqual(saved,{total:23,bs:230,receipt:{brand:'vivo',revision:1,memberId:target.mid,baseCents:2700,creditCents:400,
     totalCents:2300,creditBsCents:4000},origins:1,uses:1});
   assert.deepEqual(await create(),{...result,replayed:true});
   const lines=await writerLines(db,id);
   assert.deepEqual(lines.map(i=>Number(i.line_total_usd)),[13,2,9,3]);
   await assert.rejects(create({request:randomUUID()}));
   assert.equal((await row(db,'select count(*)::int n from orders')).n,1);
   const patch={client_id:target.client,attributed_advisor_id:target.advisor,source:'advisor',status:'created',fulfillment:'pickup',
     extra_fields:{...extra,pricing:{fx_rate:10}}};
   const edit=(changes={})=>asRole(db,'authenticated',()=>writerEdit(db,{id,items:lines,patch,...changes}));
   await assert.rejects(edit({patch:{...patch,extra_fields:{pricing:{fx_rate:10}}}}),{code:'P6514'});
   await assert.rejects(edit({items:lines.slice(1)}));
   assert.deepEqual(await state(),saved);
   assert.deepEqual(await writerLines(db,id),lines);
   const edited=await edit();
   assert.equal(edited.total_usd,23);
   await actor(db,uid(4));
   const delegated=await edit({expected:edited.last_modified_at,items:await writerLines(db,id)});
   assert.equal(delegated.total_usd,23);
   assert.deepEqual(delegated.b6_pricing.b6_credit,saved.receipt);
   assert.deepEqual([delegated.b6_pricing.total_usd,delegated.b6_pricing.total_bs],[23,230]);
   assert.deepEqual(await state(),saved);
   await actor(db,uid(1));
   const reconcile=async()=> (await row(db,'select app_private.crm_b6_reconcile_order_v1($1,$2) r',[id,target.mid])).r.state;
   await checkBalance(db,0,23);
   await payment(db,10,'USD');
   await checkBalance(db,10,13);
   assert.equal(await reconcile(),'reserved');
   const movement=await payment(db,130,'VES');
   await checkBalance(db,23,0);
   assert.equal(await reconcile(),'reserved');
   await db.exec("update app_private.crm_b6_switch_v1 set enabled=false");
   await db.exec("update orders set status='in_kitchen',last_modified_by=auth.uid() where id=601;update orders set status='ready' where id=601");
   await db.exec("update orders set status='delivered',last_modified_by=auth.uid() where id=601;insert into order_events(order_id,event,performed_by,created_at) values(601,'delivered',auth.uid(),clock_timestamp())");
   assert.equal(await reconcile(),'delivered');
   assert.equal(await reconcile(),'delivered');
   await db.query("select void_financial_movement_v1($1,null,'Reverso ficticio')",[movement]);
   assert.equal(await reconcile(),'review');
   assert.deepEqual(await state(),saved);
 }finally{await db.close();}
});

test('LC • reversión funcional con pedido abierto, rechazo de una solicitud adulterada y operación ordinaria',async()=>{
 const db=new PGlite();
 try{
   const {create,target,extra,items}=await setupLinked(db);
   await assert.rejects(create({extra:{b6_request:{...extra.b6_request,creditCents:500}}}),{code:'P6504'});
   await assert.rejects(create({extra:{...extra,pricing:{fx_rate:10,b6_credit:{memberId:target.mid}}}}),{code:'P6513'});
   await assert.rejects(create({extra:{...extra,pricing:{fx_rate:10,invoice_tax_pct:1}}}),{code:'P6501'});
   await db.exec("alter table public.order_timeline_events disable trigger crm_b6_finish_event");
   await assert.rejects(create(),{code:'P6515'});
   await db.exec("alter table public.order_timeline_events enable trigger crm_b6_finish_event");
   assert.equal((await row(db,'select count(*)::int n from orders')).n,0);
   const original=await create();
   await db.exec("update app_private.crm_b6_switch_v1 set enabled=false");
   assert.deepEqual(await create(),{...original,replayed:true});
   await assert.rejects(create({request:randomUUID()}));
   const ordinary=await create({request:randomUUID(),extra:{},items:items.slice(0,2)});
   assert.equal(ordinary.totalUsd,15);
   assert.equal((await row(db,'select count(*)::int n from app_private.crm_b6_reservation_v1')).n,1);
   await actor(db,uid(4));
   await db.query("update orders set status='cancelled' where id=$1",[original.orderId]);
   const state=await row(db,'select app_private.crm_b6_reconcile_order_v1($1,$2) r',[original.orderId,target.mid]);
   assert.equal(state.r.state,'cancelled');
 }finally{await db.close();}
});
