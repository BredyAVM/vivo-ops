import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {PGlite} from '@electric-sql/pglite';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import * as menu from '../../src/lib/brands/order-menu.ts';

const env={VIVO_B6_ORDER:'1',NEXT_PUBLIC_VIVO_B6_ORDER:'1'};
function load(name,imports){
 const src=readFileSync(new URL('../../src/lib/crm/'+name+'.ts',import.meta.url),'utf8');
 const output=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 runInNewContext(output,{exports,process:{env},require:id=>{assert.ok(id in imports,id);return imports[id];}});
 return exports;
}
const core=load('b6-order',{'../brands/order-menu':menu});
const preview=(db,who,role='advisor')=>load('b6-order-actions',{'./b6-order':core,
 '@/lib/auth':{requireAuthContext:async()=>({user:{id:who},roles:[role],supabase:{
   rpc:async(name,args)=>{
     assert.equal(name,'crm_b6_order_preview_v1');
     const data=await asRole(db,'authenticated',()=>scalar(db,'select public.crm_b6_order_preview_v1($1,$2,$3,$4) v',
       [args.p_client,args.p_advisor,args.p_order,JSON.stringify(args.p_basket)]));
     return {data,error:null};
   }}})}}).previewB6OrderAction;
const basket=(items,extraFields,clientId,advisorId)=>({clientId,advisorId,extraFields,items:items.map(i=>({
 productId:Number(i.product_id),qty:Number(i.qty),lineTotalUsd:Number(i.line_total_usd),
 editableDetailLines:i.notes?.split('\n')??[],
}))});
const explain=err=>{throw Error([err.message,err.where?.slice(-350),err.internalQuery?.slice(0,100)].filter(Boolean).join(' '),{cause:err});};

for(const kind of ['reconnect','new_client']) test('B6 · lectura y guardado '+kind+' en la misma base',async()=>{
 const db=new PGlite();
 try{
   const {target,items,create}=await setupLinked(db,kind);
   await db.exec(reservationSql('order-preview'));
   const read=preview(db,target.advisor),input=basket(items,{pricing:{fx_rate:10}},target.client,target.advisor);
   if(kind==='new_client'){
     assert.ok((await read(input)).reason);
     await create({items:items.slice(0,1),extra:{},request:randomUUID()});
     await actor(db,uid(1));await payment(db,13,'USD');
     await db.exec("update orders set created_at=now()-interval '2 days',status='delivered' where id=601;insert into order_events(order_id,event,created_at) values(601,'delivered',now()-interval '1 day');update money_movements set confirmed_at=now()-interval '30 hours' where order_id=601");
     await actor(db,target.advisor);
   }
   const quote=await read(input);
   assert.equal(quote?.reason,null,JSON.stringify(quote));
   assert.equal(quote.creditCents,400);
   assert.equal(quote.creditBsCents,4000);
   const below=structuredClone(input);below.items[1].lineTotalUsd=1.99;
   assert.ok((await read(below)).reason);
   assert.equal(await read({...input,clientId:999999}),null);
   await actor(db,uid(6));
   assert.equal(await read(input),null);
   await actor(db,uid(4));
   const master=await preview(db,uid(4),'master')(input);
   assert.equal(master.creditCents,400);
   await actor(db,target.advisor);
   const accept={...quote,apply:true};
   assert.equal(core.withB6Decision({}).b6_client_decision,undefined);
   const declined=core.withB6Decision({},{...quote,apply:false});
   assert.equal(declined.b6_client_decision,'declined');
   assert.equal(declined.b6_request,undefined);
   const body=core.withB6Decision({},accept);
   const stale=core.withB6Decision({},{...accept,creditCents:399});
   await assert.rejects(create({extra:stale}),{code:'P6505'});
   assert.equal((await row(db,'select count(*)::int n from app_private.crm_b6_reservation_v1')).n,0);
   const saved=await create({extra:body});
   assert.equal(saved.totalUsd,23);
   assert.equal(await read(input),null);
   assert.equal((await read({...input,orderId:saved.orderId}))?.existing,true);
   assert.deepEqual(await create({extra:body}),{...saved,replayed:true});
   assert.equal(await scalar(db,'select count(*)::int v from app_private.crm_b6_reservation_v1'),1);
   await db.exec('update app_private.crm_b6_switch_v1 set enabled=false');
   assert.equal(await read({...input,orderId:saved.orderId}),null);
 }catch(err){explain(err);}finally{await db.close();}
});

for(const arm of ['A','B']) test('B6 · cotización real y alta Muérdeme '+arm,async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-07T17:00:00-04:00')});
 const db=new PGlite();
 try{
   const {root}=await setupMenu(db);
   await setupAssignment(db,root);
   if(arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
   const extra=await scalar(db,'select extra_fields v from orders where id=20');
   const items=(await db.query("select product_id,qty,notes,'USD'::text pricing_origin_currency,pricing_origin_amount,unit_price_usd_snapshot,line_total_usd,unit_price_bs_snapshot,line_total_bs_snapshot from order_items where order_id=20 order by id")).rows;
   for(const name of ['reserve','writer-credit'])await db.exec(reservationSql(name));
   await installMenuWriters(db);
   await db.exec(reservationSql('order-preview'));
   const input=basket(items,extra,1,user(2)),read=preview(db,user(2));
   const quote=await read(input);
   assert.equal(quote?.reason,null,JSON.stringify(quote));
   assert.equal(quote.entryId,root.entryId);
   assert.equal(quote.creditCents,arm==='A'?200:225);
   const accepted=core.withB6Decision(extra,{...quote,apply:true});
   const order=await asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
     $1,1,'pickup',32.48,28736.69,null,null,null,null,$2,$3,null,'client',null,null) v`,[randomUUID(),JSON.stringify(accepted),JSON.stringify(items)]));
   assert.equal(order.totalUsd,arm==='A'?30.48:30.23);
   assert.equal(await read(input),null);
 }catch(err){explain(err);}finally{await db.close();}
});
