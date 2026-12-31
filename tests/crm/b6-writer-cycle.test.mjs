import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {activate,draft,group,setupActivation,asRole} from './b6-activation-fixture.mjs';
import {actor,checkBalance,installCycle,installStock,payment,row,uid} from './b6-cycle-fixture.mjs';
import {installWriters,writerItem,writerCreate,writerEdit,writerLines} from './b6-writer-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';

for(const linked of [false,true])test('B6 · pedido tradicional y sesiones ficticias '+(linked?'con enlace':'sin enlace'),async t=>{
  const db=new PGlite();
  try {
    await setupActivation(db);
    const cut=await draft(db,[group('A','control',50),group('C','benefit',50)]);
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
    await activate(db,cut);
    await installCycle(db);
    await installStock(db);
    await installWriters(db);
    await db.exec(`insert into products(id,sku,name,type,is_active,extra_fields,base_price_usd,source_price_currency,source_price_amount,inventory_group)
      values(11,'B6-FOOD','Comida','product',true,'{}',13,'USD',13,'main'),
        (12,'COKE355ML','Bebida','product',true,'{}',2,'USD',2,'beverages')`);
    const advisor=uid(2),client=10,request=randomUUID();
    await actor(db,advisor);
    const payload={client,request,items:[writerItem(11,13),writerItem(12,2)]};
    const create=(data={})=>asRole(db,'authenticated',()=>writerCreate(db,{...payload,...data}));
    const same=await row(db,`select md5(prosrc) hash,prosecdef definer from pg_proc
       where oid='public.advisor_create_order_atomic_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint)'::regprocedure`);
    // Local B2/catalog preflight for the published invoker. This does not
    // establish equivalence of its surrounding RLS or the edit function.
    assert.deepEqual(same,{hash:'71d146289c48745a161b62ec31f92ffa',definer:false});
    if(linked){
      for(const file of ['cheque','allocation','recheck','reserve','writer-credit','writer-link'])await db.exec(reservationSql(file));
      assert.equal((await row(db,"select has_function_privilege('authenticated','app_private.crm_b6_finish_created_v1(bigint,uuid)','execute') ok")).ok,false);
    }
    const result=await create();
    assert.equal(result.replayed,false);
    assert.equal(result.totalUsd,15);
    const id=result.orderId;
    assert.equal(id,601);
    const patch={client_id:client,attributed_advisor_id:advisor,source:'advisor',status:'created',fulfillment:'pickup',
      extra_fields:{pricing:{fx_rate:10}}};
    const edit=(items,changes={})=>asRole(db,'authenticated',()=>writerEdit(db,{id,patch,items,...changes}));
    const lines=await writerLines(db,id);
    assert.equal(lines.length,2);
    await t.test('Primer contacto y creación atómica · una orden, una declaración y un evento al reintentar',async()=>{
      assert.deepEqual(await create(),{...result,replayed:true});
      for(const role of ['anon','service_role']){
        await assert.rejects(asRole(db,role,()=>writerCreate(db,payload)),{code:'42501'});
        await assert.rejects(asRole(db,role,()=>writerCreate(db,{...payload,legacy:true})),{code:'42501'});
      }
      await assert.rejects(create({notes:'Cambio de contenido'}),{code:'22023'});
      await assert.rejects(create({request:randomUUID(),legacy:true}),{code:'22023'});
      await assert.rejects(create({request:randomUUID(),initiator:null}),{code:'22023'});
      assert.deepEqual(await row(db,`select count(*)::int orders,
        (select count(*)::int from order_timeline_events where event_type='order_created') events,
        (select count(*)::int from app_private.order_first_contact_v1 where initiator='client') answers from orders`),
        {orders:1,events:1,answers:1});
    });
    await t.test('Asesor ajeno y Mostrador no editan, Máster no suplanta al asesor, rol directo privado denegado',async()=>{
      for(const n of [3,6]){
        await actor(db,uid(n));
        await assert.rejects(edit(lines),{code:'42501'});
      }
      for(const n of [4,5,6]){
        await actor(db,uid(n));
        await assert.rejects(create(),{code:'42501'});
      }
      await actor(db,advisor);
      await assert.rejects(asRole(db,'authenticated',()=>db.query(
        "select app_private.update_order_core_atomic_v1(601,null,'{}','[]')")),{code:'42501'});
      await assert.rejects(edit(lines,{patch:{...patch,attributed_advisor_id:uid(3)}}),{code:'42501'});
      assert.deepEqual(await writerLines(db,id),lines);
    });
    await t.test('Edición ordinaria, pestaña antigua y cobro antes de retirar una bebida con Máster',async()=>{
      const edited=await edit(lines,{patch:{...patch,notes:'Retiro ficticio'}});
      assert.equal(edited.total_usd,15);
      assert.equal(edited.ok,true);
      await assert.rejects(edit(lines),{code:'40001'});
      await actor(db,uid(1));
      await checkBalance(db,0,15);
      await payment(db,15,'USD');
      await checkBalance(db,15,0);
      await actor(db,uid(4));
      const reduced=await edit((await writerLines(db,id)).filter(i=>Number(i.product_id)===11),{expected:edited.last_modified_at});
      assert.equal(reduced.total_usd,13);
      assert.equal(reduced.total_bs,130);
      assert.equal(Number((await row(db,'select overpaid_usd from public.get_order_financial_state(601,current_date,10)')).overpaid_usd),2);
    });
    await t.test('La devolución procede por el crédito del editor, antes de salida, sin duplicar stock',async()=>{
      const token=randomUUID(),decision=randomUUID(),execution=randomUUID();
      const refundLines=JSON.stringify([{line_key:'refund',amount:2,money_account_id:2,currency_code:'USD'}]);
      await actor(db,uid(6));
      const {result:pending}=await row(db,"select public.counter_request_refund($1,601,$2,'Se retiró la bebida') result",[token,refundLines]);
      assert.equal(pending.status,'pending');
      const refund=()=>row(db,"select public.counter_execute_refund($1,$2,current_date,'Prueba local') result",[execution,token]);
      await assert.rejects(refund(),/approved before execution/);
      await actor(db,uid(4));
      const {result:approved}=await row(db,"select public.counter_decide_authorization($1,$2,'approve','Se verificó el crédito') result",[decision,token]);
      assert.equal(approved.status,'approved');
      await actor(db,uid(6));
      const first=await refund();
      assert.equal(first.result.status,'executed');
      assert.deepEqual(await refund(),first);
      await checkBalance(db,13,0);
      await actor(db,uid(4));
      await db.exec("update orders set status='in_kitchen' where id=601; select app_private.inventory_materialize_order_commitment_v1(601,auth.uid())");
      for(const state of ['ready','delivered','delivered'])await db.query('update orders set status=$1 where id=601',[state]);
      assert.deepEqual((await db.query('select * from test_inventory_issues')).rows,[]);
      assert.deepEqual((await db.query('select current_stock_units::int qty from inventory_items order by id')).rows,[{qty:88},{qty:100},{qty:100}]);
    });
    await t.test('Obsequio VIVO del reparto · creación desde Asesor y edición delegada preservan una sola reserva e iniciador',async()=>{
      const target=await row(db,`select m.id mid,m.client_id client,m.advisor_id_snapshot advisor,b.id benefit,b.product_id product
        from crm_play_members m join app_private.crm_b6_play_v1 g on m.play_id=g.play_id
        join crm_play_benefits b on b.play_id=m.play_id where g.kind='benefit' and m.client_id<>10 order by m.id limit 1`);
      assert.ok(cut.assignments.some(x=>x.clientId===Number(target.client) && x.groupId==='C'));
      await actor(db,target.advisor);
      await asRole(db,'authenticated',()=>db.query('select public.crm_set_play_benefits_v2($1,array[$2::bigint])',[target.mid,target.benefit]));
      const gift=writerItem(Number(target.product),0,1,{crm_play_member_id:target.mid,crm_play_benefit_id:target.benefit});
      const input={client:target.client,request:randomUUID(),initiator:'advisor',items:[writerItem(11,13),gift]};
      const made=await create(input);
      assert.equal(made.totalUsd,13);
      assert.deepEqual(await create(input),{...made,replayed:true});
      await assert.rejects(create({...input,request:randomUUID()}),{code:'23505'});
      const order=made.orderId;
      const history=()=>row(db,`select count(*)::int n,min(status) status,sum(advisor_charge_usd)::float advisor,
        sum(company_cost_usd)::float company from crm_play_redemptions where play_member_id=$1 and status<>'voided'`,[target.mid]);
      const reserved={n:1,status:'reserved',advisor:1,company:3};
      assert.deepEqual(await history(),reserved);
      const saved=await writerLines(db,order);
      const details={...patch,client_id:target.client,attributed_advisor_id:target.advisor};
      const save=(items,changes={})=>asRole(db,'authenticated',()=>writerEdit(db,{id:order,patch:details,items,...changes}));
      // The wrapper tentatively releases omitted reservations. A failed edit
      // must roll back that release, the item delete and the B2 header.
      await actor(db,uid(4));
      await assert.rejects(save(saved,{patch:{...details,client_id:10}}),{code:'55000'});
      await assert.rejects(save([writerItem(11,13)],{expected:'2000-01-01T00:00:00Z'}),{code:'40001'});
      assert.deepEqual(await history(),reserved);
      assert.deepEqual(await writerLines(db,order),saved);
      const edited=await save([...saved,writerItem(12,2)]);
      assert.equal(edited.total_usd,15);
      assert.deepEqual(await history(),reserved);
      assert.deepEqual(await row(db,`select count(*)::int n,min(initiator) who
        from app_private.order_first_contact_v1 where client_id=$1`,[target.client]),{n:1,who:'advisor'});
      assert.equal((await row(db,'select count(*)::int n from orders where client_id=$1',[target.client])).n,1);
      await db.query("update orders set status='cancelled' where id=$1",[order]);
      assert.equal((await history()).n,0);
    });
    await t.test('Borrador ordinario sin precio pactado · fallo posterior al encabezado revierte B2 y permite recuperar una sola vez',async()=>{
      await actor(db,advisor);
      await db.query(`insert into advisor_order_drafts(id,advisor_user_id,client_id,status,payload)
        values(71,auth.uid(),$1,'draft','{"items":[]}')`,[client]);
      const attempt={draft:71,request:randomUUID(),items:[writerItem(11,13)]};
      await assert.rejects(create({...attempt,items:[...attempt.items,writerItem(12,2,0)]}),{code:'22023',message:/Cantidad o tasa/});
      assert.equal((await row(db,'select status from advisor_order_drafts where id=71')).status,'draft');
      assert.equal((await row(db,'select count(*)::int n from orders where advisor_creation_idempotency_key=$1',[attempt.request])).n,0);
      const recovered=await create(attempt);
      assert.equal(recovered.replayed,false);
      assert.deepEqual(await create({...attempt,request:randomUUID()}),
        {...recovered,replayed:true,duplicateSource:'converted_draft'});
      assert.deepEqual(await row(db,`select status,converted_order_id::int id,
        (select count(*)::int from app_private.order_first_contact_v1 where order_id=converted_order_id) origins
        from advisor_order_drafts where id=71`),{status:'converted',id:recovered.orderId,origins:1});
    });
  }finally{await db.close();}
});
