import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {setupLinked} from './b6-linked-fixture.mjs';
import {row,uid,actor} from './b6-cycle-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {writerLines} from './b6-writer-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';

// Restore the two exact SQL writers in an isolated database. Keep the
// persistent receipt protections and the audit, just as in a functional rollback.
const capture=async db=>(await db.query(`
  select pg_get_functiondef(oid) routine,md5(replace(prosrc,chr(13),'')) digest,prosecdef
  from pg_proc where oid in (
    'public.advisor_create_order_atomic_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint)'::regprocedure,
    'app_private.update_order_core_atomic_v1(bigint,timestamptz,jsonb,jsonb)'::regprocedure)
  order by proname`)).rows;
async function restore(db,defs) {
  assert.ok(db instanceof PGlite);
  assert.equal(defs.length,2);
  await db.exec('begin;\n'+defs.map(d=>d.routine).join(';\n')+';\ncommit;');
  assert.deepEqual(await capture(db),defs);
}
async function cycle(db,{create,admin,advisor,mid,net,credit,rollback,arm}) {
  const who=profile=>arm ? db.query("select set_config('request.jwt.claim.sub',$1,false)",[profile]) : actor(db,profile);
  const candidate=await capture(db);
  const {orderId:id}=await create();
  await who(admin);
  await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
  await db.query("update orders set status='cancelled' where id=$1",[id]);
  const ref=randomUUID();
  const rpc=async(q,params)=>asRole(db,'authenticated',()=>scalar(db,q,params));
  const read=()=>rpc('select public.crm_b6_recovery_read_v1($1) v',[id]);
  const shown=await read();
  assert.equal(shown.status,'pending');
  const approve=()=>rpc('select public.crm_b6_recovery_decide_v1($1,$2,$3,true,$4) v',
    [id,ref,shown.fingerprint,'Incidencia del local conciliada antes de cobro y entrega']);
  assert.deepEqual(await approve(),{id:ref,recorded:true});
  assert.equal((await read()).status,'authorized');
  const snapshot=()=>row(db,`select r.recovery_ref,r.state,r.history,r.evidence,
    o.status,o.total_usd::float usd,o.extra_fields#>'{pricing,b6_credit}' receipt,
    (select count(*)::int from order_timeline_events where order_id=o.id and event_type='crm_b6_recovery_approved') approvals,
    (select count(*)::int from app_private.crm_b6_reservation_v1 where member_id=$2) uses,
    (select count(*)::int from orders) orders
    from app_private.crm_b6_reservation_v1 r join orders o on r.order_id=o.id where r.order_id=$1`,[id,mid]);
  const held=await snapshot();
  assert.deepEqual([held.recovery_ref,held.state,held.usd,held.approvals,held.uses],[ref,'cancelled',net,1,1]);
  await db.exec('update app_private.crm_b6_switch_v1 set enabled=false,recovery_enabled=false');
  assert.equal(await read(),null);
  await rollback();
  const previous=await capture(db);
  assert.deepEqual(previous.map(x=>[x.digest,x.prosecdef]),[
    ['71d146289c48745a161b62ec31f92ffa',false],['9eae870c2d411100fb587b96858c63ce',true]]);
  await who(advisor);
  const retry=randomUUID();
  await assert.rejects(create(retry),{code:'P6516'});
  await assert.rejects(db.query("update orders set status='created' where id=$1",[id]),{code:'P6516'});
  await assert.rejects(db.query("update orders set total_usd=total_usd+1 where id=$1",[id]),{code:'P6516'});
  assert.deepEqual(await snapshot(),held);
  await restore(db,candidate);
  await assert.rejects(create(retry));
  assert.deepEqual(await snapshot(),held);
  await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
  const replacement=await create(retry);
  assert.equal(replacement.totalUsd,net);
  assert.deepEqual(await create(retry),{...replacement,replayed:true});
  await assert.rejects(create());
  const end=await snapshot();
  assert.deepEqual([end.state,end.recovery_ref,end.approvals,end.uses,end.orders],
    ['superseded',ref,1,2,held.orders+1]);
  assert.deepEqual(end.receipt,held.receipt);
  assert.deepEqual(end.evidence,held.evidence);
  assert.deepEqual(end.history.slice(0,held.history.length),held.history);
  assert.deepEqual(await row(db,`select prior_order_id::int old_id,revision,state,credit_cents::int credit,
      evidence#>>'{quote,arm}' arm from app_private.crm_b6_reservation_v1 where order_id=$1 and member_id=$2`,
    [replacement.orderId,mid]),{old_id:id,revision:2,state:'reserved',credit,arm});
  await who(admin);
  await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
  assert.equal((await read()).status,'replaced');
  assert.deepEqual(await approve(),{id:ref,recorded:true});
  assert.deepEqual(await snapshot(),end);
  return previous;
}

test('B6 · reversión y regreso de escritores tras conciliación sin cobrar ni entregar',async t=>{
  let previous;
  await t.test('VIVO LC',async()=>{
    const db=new PGlite();
    try{
      const {create,target,restoreWriters}=await setupLinked(db);
      await db.exec(sql('recovery'));
      await db.exec(sql('recovery-admin'));
      previous=await cycle(db,{create:(request=randomUUID())=>create({request}),admin:uid(1),advisor:target.advisor,
        mid:target.mid,net:23,credit:400,arm:null,rollback:restoreWriters});
    }finally{await db.close();}
  });
  // Both brands use these same two writers. writer-link.sql itself checks
  // their original signatures, hashes and invoker/definer modes before linking.
  for(const [arm,item,key,usd,bs,net,credit] of [
    ['A',101,'double',23.99,21225.16,21.99,200],
    ['B',102,'double_fries',24.99,22109.91,22.74,225],
  ])await t.test('Muérdeme '+arm,async()=>{
    const db=new PGlite();
    try{
      const {root}=await setupMenu(db);
      await setupAssignment(db,root);
      if(arm==='B')await db.exec("update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','\"B\"')");
      for(const file of ['reserve','writer-credit'])await db.exec(sql(file));
      // Match the fixed local service clock already used by this menu fixture.
      for(const file of ['recovery','recovery-admin'])await db.exec(sql(file)
        .replace('clock_timestamp()', "current_setting('test.local_time')::timestamptz"));
      await installMenuWriters(db);
      const items=(await writerLines(db,20)).filter(i=>[12,13,15,item].includes(Number(i.id)));
      const extra=await scalar(db,'select extra_fields v from orders where id=20');
      const fields={...extra,b6_request:{memberId:41,entryId:root.entryId,variantKey:key}};
      const create=(request=randomUUID())=>asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
        $1,1,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
        [request,usd,bs,fields,JSON.stringify(items)]));
      await cycle(db,{create,admin:user(1),advisor:user(2),mid:41,net,credit,arm,rollback:()=>restore(db,previous)});
    }finally{await db.close();}
  });
});
