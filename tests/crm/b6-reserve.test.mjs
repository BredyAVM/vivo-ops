import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {setupVivoReservation,reservationSql} from './b6-reserve-fixture.mjs';
import {lc} from './b6-cheque-fixture.mjs';
import {setupMenu,setupAssignment,scalar} from './b6-menu-fixture.mjs';

const table='app_private.crm_b6_reservation_v1';
const reserve=(db,o=2,m=100,cert=null,bottle=null)=>scalar(db,
  'select app_private.crm_b6_reserve_order_v1($1,$2,$3,$4) v',[o,m,cert,bottle]);
const reconcile=(db,o=2,m=100)=>scalar(db,'select app_private.crm_b6_reconcile_order_v1($1,$2) v',[o,m]);
const count=db=>scalar(db,'select count(*) v from '+table);
const sandbox=async(db,fn)=>{
  await db.exec('begin');
  try{await fn();}finally{await db.exec('rollback');}
};
const failure=async(db,sql,fn,code='P6401')=>sandbox(db,async()=>{
  await db.exec(sql);
  await assert.rejects(fn,{code});
});
// Synthetic result of the writer. The private reservation must never write
// this data itself or infer it from a browser-supplied figure.
async function attach(db,q,o=2,memberId=100){
  const {brand,creditCents,creditBsCents,baseCents,totalCents,revision}=q;
  await db.query(`update public.orders set extra_fields=jsonb_set(extra_fields,'{pricing,b6_credit}',$1),
    total_usd=$2::numeric/100,total_bs_snapshot=$3::numeric/100 where id=$4`,
    [{brand,memberId,creditCents,creditBsCents,baseCents,totalCents,revision},
      totalCents,q.baseBsCents-creditBsCents,o]);
}
test('Reserva privada · VIVO NC/LC en pedido mixto',async t=>{
  const db=new PGlite();
  try{
    await setupVivoReservation(db);
    await t.test('ningún permiso de tabla ni función para navegadores o servicios',async()=>{
      for(const role of ['authenticated','anon','service_role']){
        for(const fn of [()=>reserve(db),()=>reconcile(db),()=>count(db)])
          await failure(db,'set local role '+role,fn,'42501');
      }
      await failure(db,'update app_private.crm_b6_switch_v1 set enabled=false',()=>reserve(db),'P6311');
      await failure(db,"update user_roles set role='counter'",()=>reserve(db),'P6311');
    });
    await t.test('previo, cliente ajeno, otra reserva, mínimo, titularidad y saldo incoherente se retienen',async()=>{
      for(const sql of [
        "insert into money_movements(order_id,status) values(2,'confirmed')",
        "update mock_balance set pending_reports_count=1 where order_id=2",
        "update crm_play_members set benefit_status='reserved'",
        "insert into crm_play_redemptions(order_id,play_member_id,status) values(42,100,'redeemed')",
        "update clients set advisor_assignment_updated_at=now()",
        "update order_items set line_total_usd=12.99,line_total_bs_snapshot=129.9 where id=2;update orders set total_usd=26.99,total_bs_snapshot=269.9 where id=2",
        "update orders set total_bs_snapshot=269.99 where id=2",
        "update order_items set pricing_fx_rate_snapshot=11 where id=2",
        "update orders set extra_fields=jsonb_set(extra_fields,'{pricing,b6_credit}','{}') where id=2"
      ])await failure(db,sql,()=>reserve(db));
      await failure(db,'update orders set client_id=999 where id=2',()=>reserve(db),'P6311');
      assert.equal(await count(db),0);
    });
    await t.test('la compra de $15 exactos conserva la prebase al reintentar sobre $11',async()=>{
      await sandbox(db,async()=>{
        await db.exec('delete from order_items where order_id=2 and id in (4,5);update orders set total_usd=15,total_bs_snapshot=150 where id=2');
        const q=await reserve(db);
        await attach(db,q);
        assert.equal(q.totalCents,1100);
        assert.deepEqual(await reserve(db),q);
        assert.equal(await count(db),1);
      });
    });
    await t.test('LC y Máster delegado, descuento ordinario antes del cheque y reversión completa',async()=>{
      await sandbox(db,async()=>{
        await db.exec(lc+`
          update orders set source='master',total_usd=26.1,total_bs_snapshot=261,
           extra_fields='{"pricing":{"fx_rate":10,"discount_pct":10,"discount_enabled":true}}' where id=2;
          update user_roles set role='master';
          update order_items set line_total_usd=15,line_total_bs_snapshot=150 where id=2;
        `);
        const q=await reserve(db);
        assert.equal(q.evidence.quote.eligibleCents,1530);
        assert.equal(q.totalCents,2210);
        assert.equal(await count(db),1);
      });
      assert.equal(await count(db),0);
    });
    await t.test('anulación no habilita otra reserva ni una reapertura',async()=>{
      await sandbox(db,async()=>{
        await attach(db,await reserve(db));
        await db.exec("update orders set status='cancelled' where id=2");
        assert.equal((await reconcile(db)).state,'cancelled');
        await db.exec("update orders set status='confirmed' where id=2");
        assert.equal((await reconcile(db)).state,'cancelled');
        await assert.rejects(()=>reserve(db),{code:'P6401'});
      });
    });
    const q=await reserve(db);
    await t.test('la reserva por sí sola no modifica precio, recibo ni comisiones',async()=>{
      assert.equal(q.writable,false);
      assert.equal(q.redeemable,false);
      assert.equal(q.evidence.quote.eligibleCents,1500);
      assert.equal(q.baseCents,2700);
      assert.equal(q.totalCents,2300);
      assert.equal(q.creditBsCents,4000);
      assert.equal(q.evidence.quote.allocationCents.reduce((s,i)=>s+i.advisor,0),100);
      assert.equal(await scalar(db,'select total_usd v from orders where id=2'),'27');
      assert.equal(await scalar(db,'select count(*) v from crm_play_redemptions'),0);
      assert.deepEqual(await reserve(db),q);
    });
    await t.test('incluso con idéntico total se rechazan cambios de líneas, de pedido y de participación',async()=>{
      await failure(db,"update order_items set qty=2 where id=2",()=>reserve(db));
      await failure(db,`update orders set status='cancelled' where id=2;
        insert into orders select 3,client_id,created_at,'confirmed',total_usd,extra_fields,source,
         attributed_advisor_id,total_bs_snapshot from orders where id=2;
        update order_items set order_id=3 where order_id=2;update mock_balance set order_id=3 where order_id=2`,()=>reserve(db,3));
      await failure(db,`insert into crm_play_members select 101,client_id,play_id,advisor_id_snapshot,
         workflow_status,created_at,benefit_status,eligible_at from crm_play_members;
        update app_private.crm_b4_history_v1 set mid=101;update app_private.crm_b4_work_v1 set mid=101`,()=>reserve(db,2,101));
      assert.equal(await count(db),1);
    });
    await attach(db,q);
    await t.test('reintento con recibo exacto, sin doble rebaja, ni sustitución de precio o titular',async()=>{
      assert.deepEqual(await reserve(db),q);
      await failure(db,"update orders set total_usd=19 where id=2",()=>reserve(db));
      await failure(db,"update orders set extra_fields=jsonb_set(extra_fields,'{pricing,b6_credit,revision}','2') where id=2",()=>reserve(db));
      await failure(db,"update order_items set product_id=1 where id=4",()=>reserve(db));
      await failure(db,"update clients set advisor_assignment_updated_at=advisor_assignment_updated_at+interval '1 day'",()=>reserve(db));
      assert.equal((await reconcile(db)).state,'reserved');
    });
    await t.test('entrega parcial, pago total y reverso sin reabrir oportunidad',async()=>{
      await db.exec(`
        update orders set status='delivered' where id=2;
        insert into order_events values(2,'delivered',clock_timestamp());
        insert into money_movements(order_id,confirmed_at,amount_usd_equivalent) values(2,clock_timestamp(),10);
        update mock_balance set payment_status='partial',confirmed_paid_usd=10 where order_id=2;
      `);
      assert.equal((await reconcile(db)).state,'reserved');
      await db.exec(`
        insert into money_movements(order_id,confirmed_at,amount_usd_equivalent) values(2,clock_timestamp(),13);
        update mock_balance set payment_status='paid',confirmed_paid_usd=23 where order_id=2;
      `);
      assert.equal((await reconcile(db)).state,'delivered');
      assert.equal((await reconcile(db)).state,'delivered');
      await db.exec('update mock_balance set voided_movements_count=1 where order_id=2');
      assert.equal((await reconcile(db)).state,'review');
      await db.exec('update mock_balance set voided_movements_count=0 where order_id=2');
      assert.equal((await reconcile(db)).state,'review');
      assert.deepEqual(await scalar(db,'select history v from '+table).then(hist=>hist.map(e=>e.state)),
        ['reserved','delivered','review']);
    });
  }finally{await db.close();}
});

test('Muérdeme · certificado de menú real sobre inventario de ensayo',async t=>{
  const db=new PGlite();
  try{
    const {root,a,b,foreign}=await setupMenu(db);
    await setupAssignment(db,root);
    await db.exec(reservationSql('reserve'));
    const useA=()=>reserve(db,20,41,a);
    await t.test('sin certificado, de otro pedido o con pago previo se retiene',async()=>{
      await assert.rejects(()=>reserve(db,20,41),{code:'P6311'});
      await assert.rejects(()=>reserve(db,20,41,foreign),{code:'42501'});
      await failure(db,'insert into test_md_finance(order_id,confirmed_paid_usd) values(20,1)',useA);
    });
    await t.test('A descuenta solo la diferencia certificada e impide nueva participación',async()=>{
      await sandbox(db,async()=>{
        const q=await useA();
        assert.equal(q.brand,'muerdeme');
        assert.equal(q.creditCents,200);
        assert.equal(q.baseCents,3248);
        assert.equal(q.totalCents,3048);
        assert.equal(q.creditBsCents,176950);
        assert.deepEqual(await useA(),q);
        await attach(db,q,20,41);
        assert.deepEqual(await useA(),q);
        assert.equal((await reconcile(db,20,41)).state,'reserved');
        assert.equal(await count(db),1);
      });
    });
    await t.test('B limita la aplicación a papas y una bombita, segunda bebida a precio normal',async()=>{
      await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
      const q=await reserve(db,20,41,b,12);
      assert.equal(q.creditCents,225);
      assert.equal(q.evidence.bottleItem,12);
      assert.equal(q.totalCents,3023);
      assert.equal(q.evidence.quote.menuDifferenceUsd,1);
      assert.equal(q.evidence.quote.bottleDifferenceUsd,1.25);
      await assert.rejects(()=>reserve(db,20,41,b,13),{code:'P6401'});
      assert.equal(await count(db),1);
      assert.equal(await scalar(db,'select count(*) v from money_movements'),0);
    });
  }finally{await db.close();}
});
