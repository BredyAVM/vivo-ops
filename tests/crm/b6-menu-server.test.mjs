import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {reviewMuerdemeGroupQuote} from '../../src/lib/crm/group-menu-quote.ts';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';

test('B6 · el servidor resuelve la modalidad congelada y el certificado nativo de Muérdeme',async t=>{
  const db=new PGlite();
  try {
    const {root,a,b,foreign,graph}=await setupMenu(db);
    const group=await setupAssignment(db,root);
    const locked=(cert,bottle=null)=>scalar(db,'select app_private.crm_b6_recheck_order_v1(20,41,$1,$2) v',[cert,bottle]);
    assert.equal((await locked(a)).differenceUsd,2);
    const quote=(cert=a,bottle=null,order=20)=>scalar(db,'select app_private.crm_b6_menu_quote_v1(41,$1,$2,$3) v',[order,cert,bottle]);
    const configureB="update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','\"B\"')";
    const scenario=async (sql,fn)=>{
      await db.exec('begin;'+sql);
      try { await fn(); } finally {await db.exec('rollback');}
    };
    await t.test('A · misma revisión y sabor. Un pedido previo solo VIVO no excluye',async()=>{
      const q=await quote();
      assert.deepEqual([q.arm,q.burgerPaidUsd,q.differenceUsd,q.redeemable,q.writable],['A',5.49,2,false,false]);
      const binding={groupKey:group.id,arm:'A',brand:'muerdeme',entryId:root.entryId,revision:root.revision};
      const original=await scalar(db,'select quote v from app_private.muerdeme_inventory_certificates where id=$1',[a]);
      const compare=await reviewMuerdemeGroupQuote({binding,group,graph,quote:original},
        (s,r)=>scalar(db,'select public.muerdeme_order_quote_v1($1,$2) v',[s,r]));
      assert.equal(q.differenceUsd,compare.differenceUsd);
      assert.deepEqual(q,await quote());
      assert.equal(await scalar(db,'select count(*)::int v from crm_play_redemptions'),0);
    });
    await t.test('B · una porción de papas y exactamente una bombita. Las demás líneas se conservan',async()=>{
      const lines=()=>scalar(db,'select jsonb_agg(to_jsonb(i) order by id) v from order_items i where order_id=20');
      const before=await lines();
      await scenario(configureB,async()=>{
        const q=await quote(b,12);
        assert.deepEqual(await locked(b,12),{...q,writable:false});
        assert.deepEqual([q.arm,q.burgerPaidUsd,q.menuDifferenceUsd,q.bottleDifferenceUsd,q.differenceUsd,q.redeemable],
          ['B',7.49,1,1.25,2.25,false]);
        assert.deepEqual(await lines(),before);
      });
      await scenario(configureB,()=>assert.rejects(quote(b,14),{code:'42501'}));
      await scenario(configureB,()=>assert.rejects(quote(b,15),{code:'42501'}));
    });
    await t.test('No se puede trasladar el pedido, certificado, grupo o revisión',async()=>{
      await assert.rejects(quote(foreign),{code:'42501'});
      await assert.rejects(quote(foreign,null,30),{code:'42501'});
      await scenario("update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,burgers,0,revision}','2')",
        ()=>assert.rejects(quote(),{code:'P6206'}));
      await scenario("update app_private.crm_group_history_v1 set assignments='[]'",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario("update app_private.crm_b6_play_v1 set kind='contact'",()=>assert.rejects(quote(),{code:'42501'}));
    });
    await t.test('Se comprueban roles, venta directa y acceso a la función privada',async()=>{
      await scenario("set local role authenticated",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario("update orders set source='walk_in' where id=20",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario("update clients set advisor_assignment_updated_at='2027-01-06T15:00-04' where id=1",
        ()=>assert.rejects(quote(),{code:'42501'}));
      await scenario(`select set_config('request.jwt.claim.sub','${user(3)}',true)`,()=>assert.rejects(quote(),{code:'42501'}));
      await scenario(`select set_config('request.jwt.claim.sub','${user(4)}',true);update orders set source='master' where id=20`,
        async()=>assert.equal((await quote()).differenceUsd,2));
    });
    const schedule=(date,time,asap=false)=>`update orders set extra_fields=extra_fields||
      '{"schedule":{"date":"${date}","time_24":"${time}","asap":${asap}}}'::jsonb where id=20;`;
    await t.test('Semana y horario locales. El domingo a las 21:00 aún entra',async()=>{
      for(const at of ['2027-01-06T18:00','2027-01-07T16:59','2027-01-10T21:00:01','2027-01-14T17:00'])
        await scenario(`select set_config('test.local_time','${at}-04:00',true)`,()=>assert.rejects(quote(),{code:'P6202'}));
      await scenario(`select set_config('test.local_time','2027-01-10T21:00:00-04:00',true);
        update orders set created_at='2027-01-10T21:00:00-04:00' where id=20;${schedule('2027-01-10','21:00',true)}`,
        async()=>assert.equal((await quote()).differenceUsd,2));
      await scenario(`update orders set extra_fields=extra_fields||'{"schedule":{"date":"2027-01-14"}}'::jsonb where id=20`,
        ()=>assert.rejects(quote(),{code:'P6202'}));
    });
    await t.test('Programación explícita y registro en franja. Cocina y pago no corrigen un registro anticipado',async()=>{
      await scenario(schedule('2027-01-07','17:00',true),async()=>assert.equal((await quote()).differenceUsd,2));
      await scenario(schedule('2027-01-09','20:30'),async()=>assert.equal((await quote()).differenceUsd,2));
      for(const sql of [schedule('2027-01-07','16:59'),schedule('2027-01-08','21:01'),schedule('2027-01-09','19:00',true),
        schedule('2027-01-14','17:00'),schedule('2027-02-30','18:00'),schedule('2027-01-07','17:00','"true"'),
        "update orders set extra_fields=extra_fields-'schedule' where id=20",
        "update orders set created_at='2027-01-07T17:01-04' where id=20",
        `update orders set status='confirmed',created_at='2027-01-07T16:59-04' where id=20;
         insert into order_events values(20,'sent_to_kitchen','2027-01-07T17:00-04');
         insert into test_md_finance select id,total_usd,0,0 from orders where id=20`])
        await scenario(sql,()=>assert.rejects(quote(),{code:'P6202'}));
    });
    const delivered="update orders set client_id=1,status='delivered' where id=30;";
    const paid="insert into test_md_finance select id,total_usd,0,0 from orders where id=30;";
    await t.test('Compra previa exige hamburguesa, entrega y pago completo. Pago parcial o sin entrega queda pendiente',async()=>{
      await scenario(delivered+paid,()=>assert.rejects(quote(),{code:'P6204'}));
      for(const sql of [delivered,delivered+'insert into test_md_finance values(30,1,0,0)',
        delivered+paid+'update test_md_finance set pending_reports_count=1',
        "update orders set client_id=1,status='queued' where id=30;"+paid])
        await scenario(sql,()=>assert.rejects(quote(),{code:'P6210'}));
      await scenario(delivered+paid+'update test_md_finance set voided_movements_count=1',
        ()=>assert.rejects(quote(),{code:'P6212'}));
      await scenario(delivered+paid+'insert into order_balance_adjustments_v1 values(30)',
        ()=>assert.rejects(quote(),{code:'P6212'}));
      await scenario("update orders set client_id=1,status='cancelled' where id=30",async()=>assert.equal((await quote()).differenceUsd,2));
    });
    await t.test('Degustación vigente apartada sin volver compra el importe pagado de VIVO. La liberada no excluye',async()=>{
      const sample=status=>`update orders set status='delivered' where id=10;
        insert into test_md_finance values(10,14,0,0);
        insert into app_private.muerdeme_tasting_uses values(999,10,1,'${status}');`;
      for(const status of ['used','reserved'])await scenario(sample(status),()=>assert.rejects(quote(),{code:'P6211'}));
      await scenario(sample('released'),async()=>assert.equal((await quote()).differenceUsd,2));
      await scenario(sample('used')+delivered+paid,()=>assert.rejects(quote(),{code:'P6204'}));
    });
    await t.test('Reserva previa y descuentos acumulados bloquean la oferta',async()=>{
      for(const status of ['reserved','redeemed']) await scenario(`insert into crm_play_redemptions values(41,'${status}')`,
        ()=>assert.rejects(quote(),{code:'P6203'}));
      await scenario("update orders set extra_fields=jsonb_set(extra_fields,'{pricing,discount_pct}','10') where id=20",
        ()=>assert.rejects(quote(),{code:'P6203'}));
    });
  } finally { await db.close(); }
});
