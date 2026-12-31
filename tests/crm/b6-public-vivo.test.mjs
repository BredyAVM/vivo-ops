import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {activate,asRole} from './b6-activation-fixture.mjs';
import {actor,checkBalance,payment,row,uid} from './b6-cycle-fixture.mjs';
import {confirmLinked} from './b6-linked-fixture.mjs';
import {setupPublicVivo} from './b6-public-vivo-fixture.mjs';
import {writerEdit,writerLines} from './b6-writer-fixture.mjs';

for(const kind of ['new_client','reconnect'])test('B6 VIVO · '+kind+' desde Administración hasta devolución',async t=>{
  const db=new PGlite();
  try{
    const {d,make}=await setupPublicVivo(db,kind);
    const rpc=async(q,p)=> (await asRole(db,'authenticated',()=>row(db,q,p))).x;
    const agenda=()=>rpc("select public.crm_b4_agenda_v1(jsonb_build_object('op','list','scope','advisor','from',current_date,'until',current_date)) x");
    const counts=()=>row(db,`select (select count(*)::int from crm_plays) plays,
      (select count(*)::int from crm_play_members) members,(select count(*)::int from app_private.daily_tasks_v1) tasks,
      (select count(*)::int from app_private.crm_b6_batch_v1) batches`);
    const empty={plays:0,members:0,tasks:0,batches:0};
    const expected={ok:true,count:2,budget:{companyCents:600,advisorCents:200,valueCents:800,limitCents:600}};
    await t.test('Presupuesto de empresa al centavo, condiciones y perfiles',async()=>{
      await assert.rejects(activate(db,d),{code:'P6107'});
      await db.exec('update app_private.crm_b6_switch_v1 set scoped_enabled=true');
      const under=await make(5.99);
      for(const preview of [true,false])await assert.rejects(activate(db,under,{preview}),{code:'P6108'});
      await assert.rejects(activate(db,await make(undefined)),{code:'P6108'});
      await assert.rejects(make(6,{kind:'custom'}),/El cheque debe corresponder/);
      for(const n of [2,4,6]){
        await actor(db,uid(n));
        await assert.rejects(activate(db,d),{code:'42501'});
      }
      await actor(db,uid(1));
      assert.deepEqual(await activate(db,d,{preview:true}),expected);
      assert.deepEqual(await counts(),empty);
    });
    await t.test('Interrupción en segunda tarea, reversión completa, activación y reintento',async()=>{
      await db.exec(`create function app_private.stop_second() returns trigger language plpgsql as $$
        begin if exists(select from app_private.daily_tasks_v1) then raise exception 'interrupción' using errcode='P6999';end if;
        return new;end$$;
        create trigger second_job before insert on app_private.daily_tasks_v1 for each row execute function app_private.stop_second()`);
      await assert.rejects(activate(db,d),{code:'P6999'});
      assert.deepEqual(await counts(),empty);
      await db.exec('drop trigger second_job on app_private.daily_tasks_v1');
      for(let i=0;i<2;i++)assert.deepEqual(await activate(db,d),expected);
      assert.deepEqual(await counts(),{plays:1,members:2,tasks:2,batches:1});
    });
    const members=(await db.query(`select m.id::int mid,m.client_id::int client,m.advisor_id_snapshot advisor,m.play_id::int pid
      from crm_play_members m join app_private.crm_b4_work_v1 w on w.mid=m.id
      join app_private.crm_b4_link_v1 l on l.member=m.id join app_private.daily_tasks_v1 t on t.id=l.task
      where w.allow_follow and not w.contact_only and t.advisor=m.advisor_id_snapshot and t.brand='vivo' and t.status='open'
      order by m.client_id`)).rows;
    assert.deepEqual(members.map(m=>m.client),d.assignments.filter(a=>a.groupId==='promo').map(a=>a.clientId).sort());
    assert.equal(members.length,2);
    const target=members[0];
    const contributions=async()=> (await rpc('select public.crm_b4_statistics_v1($1) x',[target.pid]))?.b6Vivo;
    await actor(db,target.advisor);
    assert.equal(await contributions(),undefined);
    await assert.rejects(asRole(db,'authenticated',()=>db.query('select * from app_private.crm_b6_batch_v1')),{code:'42501'});
    const {items,extra,create}=await confirmLinked(db,target);
    const quote=client=>rpc('select public.crm_b6_order_preview_v1($1,$2,null,$3) x',
      [client,target.advisor,JSON.stringify({rate:10,items:items.map(i=>({product:i.product_id,qty:i.qty,usd:i.line_total_usd,other:false}))})]);
    const q=await quote(target.client);
    assert.equal(q?.creditCents,400,JSON.stringify(q));
    assert.equal(q.creditBsCents,4000);
    extra.b6_request.expected={usd:q.creditCents,bs:q.creditBsCents};
    await t.test('El control no genera oferta ni puede usar el identificador del otro cliente',async()=>{
      const {clientId}=d.assignments.find(a=>a.groupId==='base' && a.clientId%2===target.client%2);
      assert.equal(await quote(clientId),null);
      await assert.rejects(create({client:clientId,request:randomUUID()}));
    });
    await assert.rejects(create({items:items.filter(i=>i.product_id!==12),request:randomUUID()}));
    const result=await create(),id=result.orderId;
    assert.deepEqual([result.totalUsd,result.totalBs],[23,230]);
    assert.deepEqual(await create(),{...result,replayed:true});
    await assert.rejects(create({request:randomUUID()}));
    const reconcile=async()=> (await row(db,'select app_private.crm_b6_reconcile_order_v1($1,$2) r',[id,target.mid])).r.state;
    const lines=await writerLines(db,id);
    assert.deepEqual(lines.map(i=>Number(i.line_total_usd)),[13,2,9,3]);
    const patch={client_id:target.client,attributed_advisor_id:target.advisor,source:'advisor',status:'created',
      fulfillment:'pickup',extra_fields:{...extra,pricing:{fx_rate:10}}};
    const edit=(changes={})=>asRole(db,'authenticated',()=>writerEdit(db,{id,items:lines,patch,...changes}));
    const edited=await edit();
    await actor(db,uid(4));
    const delegated=await edit({expected:edited.last_modified_at,items:await writerLines(db,id)});
    assert.deepEqual([edited.total_usd,delegated.total_usd,delegated.total_bs],[23,23,230]);
    await actor(db,uid(1));
    await payment(db,10,'USD',id);
    await checkBalance(db,10,13,id);
    await payment(db,130,'VES',id);
    await checkBalance(db,23,0,id);
    assert.equal(await reconcile(),'reserved');
    assert.equal((await contributions()).uses,0);
    const stock=async()=> (await db.query('select current_stock_units::int qty from inventory_items order by id')).rows.map(r=>r.qty);
    const before=await stock();
    for(const status of ['in_kitchen','ready','delivered'])await db.query("update orders set status=$2,last_modified_by=auth.uid() where id=$1",[id,status]);
    await db.query("insert into order_events(order_id,event,performed_by,created_at) values($1,'delivered',auth.uid(),clock_timestamp())",[id]);
    assert.equal(await reconcile(),'delivered');
    assert.equal(await reconcile(),'delivered');
    assert.deepEqual(await contributions(),{uses:1,creditCents:400,vivoCents:300,advisorCents:100,review:0});
    const after=await stock();
    assert.deepEqual(before.map((value,i)=>value-after[i]),[12,1,1]);
    await actor(db,target.advisor);
    assert.ok((await agenda()).tasks);
    await t.test('Devolución autorizada de un saldo a favor y revisión sin segundo canje',async()=>{
      const request=randomUUID(),approve=randomUUID(),execute=randomUUID();
      const lines=JSON.stringify([{line_key:'refund',money_account_id:2,currency_code:'USD',amount:3}]);
      const ask=()=>row(db,"select public.counter_request_refund($1,$2,$3,'Saldo ficticio') x",[request,id,lines]);
      const refund=()=>row(db,"select public.counter_execute_refund($1,$2,current_date,'Devolución ficticia') x",[execute,request]);
      await actor(db,uid(6));
      await assert.rejects(ask(),/exceeds the available order credit/);
      // Add an existing USD 3 credit as an input. Never collect an excess through the UI.
      await db.query(`insert into money_movements(order_id,status,direction,movement_type,currency_code,amount,
        amount_usd_equivalent,movement_date,movement_group_id,confirmed_at)
        values($1,'confirmed','inflow','order_payment','USD',3,3,current_date,gen_random_uuid(),clock_timestamp())`,[id]);
      assert.equal((await ask()).x.status,'pending');
      await assert.rejects(refund(),/approved before execution/);
      await actor(db,uid(4));
      assert.equal((await row(db,"select public.counter_decide_authorization($1,$2,'approve','Saldo conciliado') x",[approve,request])).x.status,'approved');
      await actor(db,uid(6));
      const payout=await refund();
      assert.equal(payout.x.status,'executed');
      assert.deepEqual(await refund(),payout);
      assert.equal((await row(db,"select count(*)::int n from money_movements where order_id=$1 and movement_type='withdrawal' and status='confirmed'",[id])).n,1);
      await checkBalance(db,23,0,id);
      await actor(db,uid(1));
      assert.equal(await reconcile(),'review');
      assert.deepEqual(await contributions(),{uses:0,creditCents:0,vivoCents:0,advisorCents:0,review:0});
      await actor(db,target.advisor);
      await assert.rejects(create({request:randomUUID()}));
      assert.deepEqual(await stock(),after);
    });
    await t.test('Segunda persona con anulación previa y reposición única por falla documentada',async()=>{
      const other=members[1],key=randomUUID();
      const sale=await confirmLinked(db,other);
      const previous=await sale.create(),cancelled=previous.orderId;
      await actor(db,uid(4));
      await db.query("update orders set status='cancelled' where id=$1",[cancelled]);
      await actor(db,other.advisor);
      await agenda();
      await assert.rejects(sale.create({request:randomUUID()}),{code:'P6401'});
      await actor(db,uid(1));
      await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
      const shown=await rpc('select public.crm_b6_recovery_read_v1($1) x',[cancelled]);
      assert.equal(shown.status,'pending');
      const decide=()=>rpc("select public.crm_b6_recovery_decide_v1($1,$2,$3,true,'Falla de cocina conciliada internamente') x",
        [cancelled,key,shown.fingerprint]);
      assert.deepEqual(await decide(),{id:key,recorded:true});
      assert.deepEqual(await decide(),{id:key,recorded:true});
      await actor(db,other.advisor);
      const request=randomUUID(),replacement=await sale.create({request});
      assert.equal(replacement.totalUsd,23);
      assert.deepEqual(await sale.create({request}),{...replacement,replayed:true});
      await assert.rejects(sale.create({request:randomUUID()}));
      await agenda();
      assert.deepEqual((await db.query(`select state,prior_order_id::int prior from app_private.crm_b6_reservation_v1
        where member_id=$1 order by order_id`,[other.mid])).rows,
        [{state:'superseded',prior:null},{state:'reserved',prior:cancelled}]);
      assert.equal((await row(db,`select count(*)::int n from app_private.crm_b4_link_v1 l
        join app_private.daily_tasks_v1 t on t.id=l.task where l.member=$1 and l.live and t.status='open'`,[other.mid])).n,0);
      assert.deepEqual(await stock(),after);
    });
  }finally{await db.close();}
});
