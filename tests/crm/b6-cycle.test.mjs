import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {activate,draft,group,setupActivation} from './b6-activation-fixture.mjs';
import {choose} from './b3-filtros-fixture.mjs';
import {actor,checkBalance,installCycle,installStock,payment,prepareOrders,redemption,reserve,row,uid} from './b6-cycle-fixture.mjs';

test('B6 VIVO · cierre, reserva y liquidación sintética en una base en memoria',async t=>{
  const db=new PGlite();
  try {
    await setupActivation(db);
    const d=await draft(db,[group('A','control',50),group('C','benefit',50)]);
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
    const expected=d.assignments.filter(a=>a.groupId==='C');
    await installCycle(db);
    assert.deepEqual(await activate(db,d),{ok:true,count:expected.length});
    const target=await prepareOrders(db);
    await installStock(db);
    const stock=async()=>{
      assert.deepEqual((await db.query('select * from test_inventory_issues')).rows,[]);
      return (await db.query('select current_stock_units from inventory_items order by id')).rows.map(i=>Number(i.current_stock_units));
    };
    assert.ok(expected.some(a=>a.clientId===Number(target.client)));
    const reserved={status:'reserved',actor:target.advisor,advisor:1,company:3,value:4,member:'reserved'};
    const delivered={...reserved,status:'redeemed',member:'redeemed'};
    const n=async sql=>(await row(db,sql)).n;
    const progress=()=>row(db,`select w.sent,w.finished,t.status,t.reason,
      m.contacted_at is not null and m.responded_at is not null and m.play_launched_at is not null as inferred
      from app_private.crm_b4_work_v1 w join public.crm_play_members m on m.id=w.mid
      join app_private.crm_b4_link_v1 l on l.member=m.id join app_private.daily_tasks_v1 t on l.task=t.id
      where m.id=$1 and l.step='launched'`,[target.mid]);
    const voidPayment=id=>db.query("select void_financial_movement_v1($1,null,'Corrección de pago ficticio')",[id]);
    await t.test('Una participación real de la tanda, dos pedidos, un beneficio. El pedido mixto conserva cada línea',async()=>{
      assert.equal(Number((await reserve(db,target,601)).rows[0].line_total_usd),0);
      await assert.rejects(reserve(db,target,602),{code:'23505'});
      assert.deepEqual(await redemption(db),reserved);
      assert.equal(await n('select count(*)::int n from order_items where order_id=602 and crm_play_member_id is not null'),0);
      assert.deepEqual(await row(db,`select count(*)::int lines,sum(line_total_usd)::float gross,
        sum(line_total_usd) filter(where product_id=14)::float md,
        sum(line_total_usd) filter(where product_id=13)::float shipment,
        app_private.crm_paid_products_subtotal_v1(601)::float vivo
        from order_items where order_id=601`),{lines:5,gross:27,md:9,shipment:3,vivo:15});
    });
    await t.test('Editar y reponer la línea conserva la auditoría. La cancelación anterior al despacho libera la reserva',async()=>{
      const before=await progress();
      assert.equal(before.inferred,true);
      assert.equal(before.sent,false);
      assert.equal(before.finished,false);
      await db.exec('delete from order_items where order_id=601 and crm_play_member_id is not null');
      assert.deepEqual(await redemption(db),{...reserved,status:'voided',member:'available'});
      await db.exec('begin');
      try {
        await db.exec('select app_private.crm_b4_reconcile_v1(false)');
        assert.deepEqual(await progress(),{sent:false,finished:false,status:'withdrawn',inferred:true,
          reason:'Reserva anulada con registro automático'});
      }finally{await db.exec('rollback');}
      await reserve(db,target,602);
      await db.exec("update orders set status='cancelled' where id=602");
      assert.equal(await n("select count(*)::int n from crm_play_redemptions where status='voided' and void_reason is not null"),2);
      await reserve(db,target,601);
      assert.deepEqual(await redemption(db),reserved);
      assert.equal(await n('select count(*)::int n from money_movements'),0);
    });
    await t.test('Cobro parcial USD y VES, confirmaciones repetidas y corrección previa a la entrega',async()=>{
      await actor(db,uid(1));
      await checkBalance(db,0,27);
      await payment(db,10,'USD');
      await checkBalance(db,10,17);
      const movement=await payment(db,170,'VES');
      await checkBalance(db,27,0);
      assert.equal(await n("select count(*)::int n from money_movements where status='confirmed'"),2);
      await voidPayment(movement);
      await checkBalance(db,10,17);
      assert.deepEqual(await redemption(db),reserved);
      await payment(db,170,'VES');
      await checkBalance(db,27,0);
    });
    await t.test('Devolución · crédito por retiro en local, aprobación, ejecución tras entrega y reintento único',async()=>{
      const request=randomUUID(),approve=randomUUID(),execute=randomUUID();
      const lines=JSON.stringify([{line_key:'refund',money_account_id:2,currency_code:'USD',amount:3}]);
      const ask=()=>row(db,"select public.counter_request_refund($1,601,$2,'Reintegro del envío por retiro') result",[request,lines]);
      const refund=()=>row(db,"select public.counter_execute_refund($1,$2,current_date,'Reintegro ficticio') result",[execute,request]);
      await actor(db,uid(6));
      await assert.rejects(ask(),/exceeds the available order credit/);
      await db.exec('begin');
      try{
        // Alternative case. The edited pickup order and its $3 credit are
        // synthetic inputs. No repricing or delivery authorization UI here.
        await actor(db,uid(4));
        await db.exec(`delete from order_items where order_id=601 and product_id=13;
          update orders set fulfillment='pickup',total_usd=24,total_bs_snapshot=240,
            extra_fields=jsonb_set(extra_fields,'{pricing}','{"total_usd":24,"total_bs":240,"fx_rate":10,"subtotal_after_discount_usd":24}'),
            status='delivered',last_modified_by=auth.uid() where id=601`);
        assert.equal(Number((await row(db,'select overpaid_usd from public.get_order_financial_state(601,current_date,10)')).overpaid_usd),3);
        await actor(db,uid(6));
        assert.equal((await ask()).result.status,'pending');
        await db.exec('savepoint pending_refund');
        await assert.rejects(refund(),/approved before execution/);
        await db.exec('rollback to savepoint pending_refund');
        await actor(db,uid(4));
        const decision=await row(db,"select public.counter_decide_authorization($1,$2,'approve','Crédito verificado') result",[approve,request]);
        assert.equal(decision.result.status,'approved');
        await actor(db,uid(6));
        const first=await refund();
        assert.equal(first.result.status,'executed');
        assert.deepEqual(await refund(),first);
        assert.equal(await n("select count(*)::int n from money_movements where movement_type='withdrawal' and status='confirmed'"),1);
        await checkBalance(db,24,0);
        assert.deepEqual(await redemption(db),delivered);
        assert.deepEqual(await stock(),[82,99,99]);
      }finally{await db.exec('rollback');await actor(db,uid(1));}
      await checkBalance(db,27,0);
      assert.deepEqual(await redemption(db),reserved);
    });
    await t.test('Inventario · Listo consume comida regular y obsequio una vez y conserva la bebida hasta la salida',async()=>{
      assert.deepEqual(await stock(),[100,100,100]);
      await db.exec("update orders set status='in_kitchen',last_modified_by=auth.uid() where id=601");
      await db.exec('select app_private.inventory_materialize_order_commitment_v1(601,auth.uid())');
      for(let i=0;i<2;i++)await db.exec("update orders set status='ready' where id=601");
      assert.deepEqual(await stock(),[82,100,100]);
    });
    await t.test('Apagado, baja y reasignación no revocan la entrega comprometida. El reintento no duplica el canje',async()=>{
      await db.exec(choose(target.client,'withdraw','vivo','whatsapp'));
      await db.query('update clients set primary_advisor_id=$1, advisor_assignment_updated_at=clock_timestamp() where id=$2',
        [target.advisor===uid(2)?uid(3):uid(2),target.client]);
      await db.exec('update app_private.crm_b6_switch_v1 set enabled=false');
      await actor(db,uid(4));
      await db.exec("update orders set status='out_for_delivery', last_modified_by=auth.uid() where id=601");
      assert.deepEqual(await stock(),[82,99,99]);
      assert.deepEqual(await redemption(db),reserved);
      for(let i=0;i<2;i++)await db.exec("update orders set status='delivered',last_modified_by=auth.uid() where id=601");
      assert.deepEqual(await redemption(db),delivered);
      assert.deepEqual(await stock(),[82,99,99]);
      await actor(db,target.advisor);
      await db.exec('select app_private.crm_b4_reconcile_v1(false)');
      assert.deepEqual(await progress(),{sent:false,finished:false,status:'withdrawn',inferred:true,reason:'Canje'});
      await actor(db,uid(4));
      assert.deepEqual(await row(db,`select count(*)::int n,sum(company_cost_usd)::float company,
        sum(advisor_charge_usd)::float advisor from crm_play_redemptions where status='redeemed'`),{n:1,company:3,advisor:1});
      assert.equal((await row(db,'select attributed_advisor_id from orders where id=601')).attributed_advisor_id,target.advisor);
      await assert.rejects(db.query('select public.crm_set_play_benefits_v2($1,array[$2::bigint])',
        [target.mid,target.benefit]),{code:'55000'});
    });
    await t.test('Reverso posterior a entrega y anulación conservan la evidencia. El reverso solo no devuelve el beneficio',async()=>{
      await actor(db,uid(1));
      const movements=(await db.query("select id from money_movements where status='confirmed' and order_id=601 order by id")).rows;
      assert.equal(movements.length,2);
      await voidPayment(movements[0].id);
      await checkBalance(db,17,10);
      assert.deepEqual(await redemption(db),delivered);
      await voidPayment(movements[1].id);
      await checkBalance(db,0,27);
      await db.exec("update orders set status='cancelled' where id=601");
      assert.deepEqual(await redemption(db),{...reserved,status:'voided',member:'available'});
      assert.equal(await n("select count(*)::int n from crm_play_redemptions where status='voided' and redeemed_at is not null and voided_at is not null"),1);
      assert.equal(await n("select count(*)::int n from money_movements where status='confirmed'"),0);
      assert.equal(await n("select count(*)::int n from money_movements where status='voided'"),3);
      assert.deepEqual(await stock(),[82,99,99]);
    });
  }finally{await db.close();}
});
