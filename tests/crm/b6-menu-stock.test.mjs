import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {installMenuStock} from './b6-menu-stock-fixture.mjs';
import {writerLines,writerEdit} from './b6-writer-fixture.mjs';

const plans=[
 {arm:'A',item:101,key:'double',usd:23.99,bs:21225.16,net:21.99,local:19455.66,cents:200},
 {arm:'B',item:102,key:'double_fries',usd:24.99,bs:22109.91,net:22.74,local:20119.22,cents:225}
];

test('B6 · edición y consumo de menú en un pedido mixto con dos bombitas',async t=>{
 const db=new PGlite();
 try{
  const {root}=await setupMenu(db);
  await setupAssignment(db,root);
  for(const name of ['reserve','writer-credit'])await db.exec(sql(name));
  const extra=await scalar(db,'select extra_fields v from orders where id=20');
  await installMenuWriters(db);
  await installMenuStock(db);
  const items=await writerLines(db,20);
  const counts=id=>scalar(db,`select coalesce(jsonb_object_agg(inventory_item_id::text,total),'{}') v from (
    select inventory_item_id,-sum(quantity_units) total from inventory_movements
    where order_id=$1 and movement_type='sale_out' group by inventory_item_id) grouped`,[id]);
  const receipt=id=>scalar(db,`select jsonb_build_array(o.total_usd,o.total_bs_snapshot,r.credit_cents,r.state,r.revision,
   o.extra_fields#>'{pricing,b6_credit}',r.evidence) v
   from orders o join app_private.crm_b6_reservation_v1 r on r.order_id=o.id where o.id=$1`,[id]);
  for(const plan of plans){
   for(const phase of ['edición','consumo'])await t.test(plan.arm+' · '+phase,async()=>{
    await db.exec('begin');
    try{
     if(plan.arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
     const req={memberId:41,entryId:root.entryId,variantKey:plan.key};
     const lines=items.filter(i=>[12,13,15,plan.item].includes(Number(i.id)));
     const fields={...extra,b6_request:req};
     const order=await asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
       $1,1,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
       [randomUUID(),plan.usd,plan.bs,fields,JSON.stringify(lines)]));
     const id=order.orderId;
     const saved=await receipt(id);
     assert.deepEqual(saved.slice(0,5),[plan.net,plan.local,plan.cents,'reserved',1]);
     const basket=await writerLines(db,id);
     assert.equal(basket.length,4);
     assert.deepEqual(await counts(id),{});
     const patch={client_id:1,attributed_advisor_id:user(2),source:'advisor',status:'created',
       fulfillment:'pickup',extra_fields:fields,notes:'Revisión local'};
     const edit=(changes={})=>asRole(db,'authenticated',()=>writerEdit(db,{id,items:basket,patch,...changes}));
     if(phase==='edición'){
       const blocked=async(changes,code)=>{
         await db.exec('savepoint edit_attempt');
         try{await assert.rejects(edit(changes),{code});}
         finally{await db.exec('rollback to savepoint edit_attempt;release savepoint edit_attempt');}
         assert.deepEqual(await receipt(id),saved);
         assert.deepEqual(await writerLines(db,id),basket);
       };
       await blocked({patch:{...patch,extra_fields:extra}},'P6514');
       await blocked({items:basket.slice(1)},'P6401');
       await blocked({items:basket.filter(i=>!i.notes?.includes('@muerdeme|'))},'P6504');
       const result=await edit();
       assert.equal(result.total_usd,plan.net);
       assert.equal(await scalar(db,'select notes v from orders where id=$1',[id]),patch.notes);
       assert.deepEqual(await writerLines(db,id),basket);
       assert.deepEqual(await receipt(id),saved);
       assert.deepEqual(await counts(id),{});
     }else{
       await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user(4)]);
       const edited=await edit();
       assert.equal(edited.total_usd,plan.net);
       assert.deepEqual(await receipt(id),saved);
       assert.deepEqual(await counts(id),{});
       await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user(1)]);
       const status=state=>db.query('update orders set status=$2 where id=$1',[id,state]);
       await status('confirmed');
       await status('in_kitchen');
       await db.query('select app_private.inventory_materialize_order_commitment_v1($1,$2)',[id,user(1)]);
       await status('ready');
       const food={1:1,2:0.2,3:0.02,...(plan.arm==='B'?{5:0.1}:{}),116:1};
       assert.deepEqual(await counts(id),food);
       await status('ready');
       assert.deepEqual(await counts(id),food);
       await status('delivered');
       await status('delivered');
       const sold={...food,115:2};
       assert.deepEqual(await counts(id),sold);
       assert.deepEqual(await scalar(db,`select jsonb_object_agg(id::text,100-current_stock_units) v
          from inventory_items where current_stock_units<>100`),sold);
       assert.equal(await scalar(db,`select count(*)::int v from inventory_movements
          where order_id=$1 and movement_type='sale_out'`,[id]),Object.keys(sold).length);
       assert.equal(await scalar(db,'select count(*)::int v from test_inventory_issues where order_id=$1 and not resolved',[id]),0);
       assert.deepEqual(await receipt(id),saved);
     }
     assert.equal(await scalar(db,'select count(*)::int v from money_movements'),0);
    }finally{await db.exec('rollback');}
   });
  }
 }finally{await db.close();}
});
