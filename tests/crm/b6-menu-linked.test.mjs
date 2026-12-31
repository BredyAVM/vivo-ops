import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';

const configureB=`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"');`;
const expected={
  A:{key:'double',credit:200,local:176950,usd:30.48,bs:26967.19},
  B:{key:'double_fries',credit:225,local:199069,usd:30.23,bs:26746}
};
const price=(p,arm)=>{
  const a=expected[arm];
  assert.deepEqual(p.b6_credit,{baseCents:3248,totalCents:3248-a.credit,creditCents:a.credit,creditBsCents:a.local,
    memberId:41,brand:'muerdeme',revision:1});
  assert.deepEqual([p.subtotal_usd,p.subtotal_bs,p.total_usd,p.total_bs],[32.48,28736.69,a.usd,a.bs]);
};
const snapshot=(db,id)=>scalar(db,`select jsonb_agg(to_jsonb(i)||jsonb_build_object('stock',c.snapshot,'quote',c.quote) order by i.id) v
  from order_items i left join app_private.muerdeme_inventory_certificates c on c.order_item_id=i.id where i.order_id=$1`,[id]);
const rollback=async(db,fn)=>{
  await db.exec('begin');
  try {await fn();}finally{await db.exec('rollback');}
};

test('B6 · crédito Muérdeme con pedido mixto certificado, sin cobro ni salida de inventario',async t=>{
 const db=new PGlite();
 try{
  const {root}=await setupMenu(db);
  await setupAssignment(db,root);
  for(const f of ['reserve','writer-credit'])await db.exec(sql(f));
  const request=arm=>({memberId:41,entryId:root.entryId,variantKey:expected[arm].key});
  const extra=await scalar(db,'select extra_fields v from orders where id=20');
  const credit=(req,total=32.48,bs=28736.69)=>scalar(db,
    'select app_private.crm_b6_writer_credit_v1(20,$1,$2,$3) v',[{...extra,b6_request:req},total,bs]);
  const before=await snapshot(db,20);
  const stock=()=>scalar(db,'select jsonb_agg(jsonb_build_array(id,current_stock_units) order by id) v from inventory_items');
  const untouched=await stock();
  for(const arm of ['A','B']) await t.test(arm+' · cálculo privado sin editar líneas ni asignar dos botellas',()=>rollback(db,async()=>{
    if(arm==='B')await db.exec(configureB);
    const p=await credit(request(arm));
    price(p,arm);
    const evidence=await scalar(db,'select evidence v from app_private.crm_b6_reservation_v1 where member_id=41');
    assert.equal(evidence.bottleItem,arm==='B'?12:null);
    assert.equal(evidence.quote.bottleDifferenceUsd,arm==='B'?1.25:0);
    assert.deepEqual(await snapshot(db,20),before);
    assert.deepEqual(await stock(),untouched);
    assert.equal(await scalar(db,'select total_usd::float v from orders where id=20'),32.48);
  }));
  await t.test('Solicitud adulterada, otro certificado y totales manipulados revierten cualquier reserva',async()=>{
    for(const [req,usd,bs,code] of [
      [{...request('A'),credit:10},32.48,28736.69,'P6504'],
      [{...request('A'),entryId:user(4)},32.48,28736.69,'P6504'],
      [request('B'),32.48,28736.69,'P6207'],
      [request('A'),32.47,28736.69,'P6503'],
      [request('A'),32.48,28736.68,'P6503']
    ]){
      await assert.rejects(credit(req,usd,bs),{code});
      assert.equal(await scalar(db,'select count(*)::int v from app_private.crm_b6_reservation_v1'),0);
    }
    await assert.rejects(asRole(db,'authenticated',()=>credit(request('A'))),{code:'42501'});
    assert.deepEqual(await snapshot(db,20),before);
  });

  const items=before.map(({product_id,qty,notes,pricing_origin_amount,unit_price_usd_snapshot,line_total_usd,
    unit_price_bs_snapshot,line_total_bs_snapshot})=>({product_id,qty,notes,pricing_origin_currency:'USD',
    pricing_origin_amount,unit_price_usd_snapshot,line_total_usd,unit_price_bs_snapshot,line_total_bs_snapshot}));
  await installMenuWriters(db);
  const create=(req,key,lines=items,legacy=false)=>asRole(db,'authenticated',()=>scalar(db,
    `select public.${legacy?'advisor_create_order_atomic_v1':'advisor_create_order_contact_v1'}(
    $1,1,'pickup',32.48,28736.69,null,null,null,null,$2,$3,null${legacy?'':",'client',null,null"}) v`,
    [key,{...extra,b6_request:req},JSON.stringify(lines)]));
  const counts=()=>scalar(db,`select jsonb_build_array((select count(*) from orders),(select count(*) from order_items),
    (select count(*) from app_private.muerdeme_inventory_certificates),(select count(*) from app_private.crm_b6_reservation_v1),
    (select count(*) from app_private.order_first_contact_v1),(select count(*) from order_timeline_events)) v`);
  await t.test('Privado por defecto. La pestaña antigua no puede saltar la declaración B2',async()=>{
    const baseline=await counts();
    await assert.rejects(asRole(db,'authenticated',()=>db.query('select app_private.crm_b6_finish_created_v1(20,gen_random_uuid())')),{code:'42501'});
    assert.deepEqual(await counts(),baseline);
    await assert.rejects(create(request('A'),randomUUID(),items,true),{code:'22023',message:/inició el contacto/});
    await assert.rejects(asRole(db,'authenticated',()=>credit(request('A'))),{code:'42501'});
    assert.deepEqual(await counts(),baseline);
  });
  for(const arm of ['A','B']) await t.test(arm+' · alta nativa del asesor y reintento en una transacción ficticia',()=>rollback(db,async()=>{
    if(arm==='B')await db.exec(configureB);
    const key=randomUUID();
    const order=await create(request(arm),key);
    assert.deepEqual([order.totalUsd,order.totalBs,order.replayed],[expected[arm].usd,expected[arm].bs,false]);
    assert.deepEqual(await create(request(arm),key),{...order,replayed:true});
    const oid=order.orderId;
    const stored=await scalar(db,'select extra_fields v from orders where id=$1',[oid]);
    assert.ok(!Object.hasOwn(stored,'b6_request'));
    price(stored.pricing,arm);
    const result=await snapshot(db,oid);
    assert.equal(result.length,5);
    const values=arr=>arr.map(i=>[i.product_id,i.qty,i.line_total_usd,i.line_total_bs_snapshot,i.quote,i.stock?.kitchen,i.stock?.lines]);
    assert.deepEqual(values(result),values(before));
    assert.deepEqual(await stock(),untouched);
    const reservation=await scalar(db,'select evidence v from app_private.crm_b6_reservation_v1 where order_id=$1',[oid]);
    const bottles=result.filter(i=>i.product_id===222);
    assert.deepEqual(bottles.map(i=>i.line_total_usd),[1.25,1.25]);
    assert.equal(reservation.bottleItem,arm==='B'?bottles[0].id:null);
    assert.equal(await scalar(db,'select count(*)::int v from app_private.crm_b6_reservation_v1'),1);
    assert.equal(await scalar(db,'select count(*)::int v from order_timeline_events where order_id=$1',[oid]),1);
    assert.equal(await scalar(db,'select initiator v from app_private.order_first_contact_v1 where order_id=$1',[oid]),'client');
    assert.equal(await scalar(db,'select count(*)::int v from money_movements'),0);
  }));
  await t.test('Una referencia falsificada no deja pedido, certificado o reserva inconclusos',async()=>{
    const baseline=await counts();
    await assert.rejects(create({...request('A'),entryId:user(4)},randomUUID()),{code:'P6504'});
    const altered=items.map(i=>i.notes?.includes('@muerdeme|')?{...i,notes:null}:i);
    await assert.rejects(create(request('A'),randomUUID(),altered),{code:'22023'});
    assert.deepEqual(await counts(),baseline);
  });
 }finally{await db.close();}
});
