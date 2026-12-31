// Synthetic B5 candidates and catalog. No manual insert into CRM, groups or agenda.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {draft,group,setupActivation,asRole} from './b6-activation-fixture.mjs';
import {actor,payment,uid} from './b6-cycle-fixture.mjs';
import {writerCreate,writerItem} from './b6-writer-fixture.mjs';
import {installLinkedWriters} from './b6-linked-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';

export async function setupPublicVivo(db,kind){
  await setupActivation(db);
  await db.exec(`set timezone='America/Caracas';
    update app_private.crm_b6_switch_v1 set enabled=true;
    update clients set is_active=false where id not between 21 and 24`);
  const restoreWriters=await installLinkedWriters(db);
  for(const file of ['writer-economics','order-preview','recovery','recovery-admin'])await db.exec(reservationSql(file));
  await db.exec(`update products set inventory_enabled=false,inventory_policy='none' where id=14;
    update product_inventory_links set product_id=13 where product_id=14`);
  // One past purchase per customer before the NC cut. The historical timestamps
  // are backdated in the fixture only. Metrics, role sessions and FX are synthetic.
  if(kind==='new_client')for(const client of [21,22,23,24]){
    await actor(db,uid(client%2?3:2));
    const first=await asRole(db,'authenticated',()=>writerCreate(db,{
      client,request:randomUUID(),items:[writerItem(11,13)],extra:{}}));
    assert.equal(first.totalUsd,13);
    await actor(db,uid(1));
    await payment(db,13,'USD',first.orderId);
    await db.query("update orders set created_at=now()-interval '2 days',status='delivered' where id=$1",[first.orderId]);
    await db.query("insert into order_events(order_id,event,created_at) values($1,'delivered',now()-interval '1 day')",[first.orderId]);
    await db.query("update money_movements set confirmed_at=now()-interval '30 hours' where order_id=$1",[first.orderId]);
  }
  const make=(plannedBudgetUsd,definition={})=>draft(db,[
    {...group('promo','benefit',50),benefits:[],cheque:{kind,minimumCents:1500,valueCents:400,version:1}},
    group('base','control',50)
  ],'vivo',{kind,minimumOrderAmountUsd:15,purchaseRequirementMode:'minimum_order',plannedBudgetUsd,...definition});
  const d=await make(6);
  assert.deepEqual(d.assignments.map(a=>a.clientId).sort(),[21,22,23,24]);
  return {d,make,restoreWriters};
}
