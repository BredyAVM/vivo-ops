import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {actor,row,uid} from './b6-cycle-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';

test('B6 · Administración documenta la conciliación sin modificar la vigencia ni exponer la asignación',async()=>{
 const db=new PGlite();
 try {
   const {create,target}=await setupLinked(db);
   for(const file of ['recovery','recovery-admin'])await db.exec(reservationSql(file));
   const {orderId:id}=await create(),ref=randomUUID();
   const rpc=async(q,args)=>(await asRole(db,'authenticated',()=>row(db,q,args))).x;
   const read=(oid=id)=>rpc('select public.crm_b6_recovery_read_v1($1) x',[oid]);
   const reason='Falla de cocina conciliada internamente';
   const decide=(token,confirmed=true,note=reason,key=ref)=>rpc('select public.crm_b6_recovery_decide_v1($1,$2,$3,$4,$5) x',[id,key,token,confirmed,note]);
   const event=()=>row(db,`select count(*)::int n,max(message) msg,max(payload::text) payload
     from order_timeline_events where order_id=$1 and event_type='crm_b6_recovery_approved'`,[id]);
   const snapshot=()=>row(db,`select r.recovery_ref,r.history,s.ends_at,s.starts_at
      from app_private.crm_b6_reservation_v1 r join crm_play_members m on m.id=r.member_id
      join crm_plays s on s.id=m.play_id where r.order_id=$1`,[id]);
   await actor(db,uid(1));
   assert.equal(await read(),null);
   await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
   assert.equal(await read(),null);
   await db.query("update orders set status='cancelled' where id=$1",[id]);
   for(const who of [uid(4),uid(6),target.advisor]){
     await actor(db,who);
     await assert.rejects(read(),{code:'42501'});
     await assert.rejects(decide('a'.repeat(32)),{code:'42501'});
   }
   await actor(db,uid(1));
   await db.query('update profiles set is_active=false where id=$1',[uid(1)]);
   await assert.rejects(read(),{code:'42501'});
   await db.query('update profiles set is_active=true where id=$1',[uid(1)]);
   assert.equal(await read(id+100),null);
   const shown=await read(),token=shown.fingerprint;
   assert.deepEqual(shown,{orderId:id,brand:'vivo',creditCents:400,status:'pending',fingerprint:token});
   assert.match(token,/^[0-9a-f]{32}$/);
   const initial=await snapshot();
   await assert.rejects(decide(token,false),{code:'22023'});
   await assert.rejects(decide(token,true,'breve'),{code:'22023'});
   await assert.rejects(decide('0'.repeat(32)),{code:'P6404'});
   await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=false');
   assert.equal(await read(),null);
   await assert.rejects(decide(token),{code:'P6404'});
   await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
   await db.exec('update orders set last_modified_at=clock_timestamp() where id=601');
   await assert.rejects(decide(token),{code:'P6404'});
   const latest=(await read()).fingerprint;
   await db.exec("create function public.fail_recovery_log() returns trigger language plpgsql as $$begin raise exception 'fallo de cronología';end$$;create trigger fail_recovery_log before insert on order_timeline_events for each row execute function public.fail_recovery_log()");
   await assert.rejects(decide(latest),/fallo de cronología/);
   await db.exec('drop trigger fail_recovery_log on order_timeline_events');
   assert.deepEqual(await snapshot(),initial);
   assert.equal((await event()).n,0);
   assert.deepEqual(await decide(latest),{id:ref,recorded:true});
   assert.deepEqual(await decide(latest),{id:ref,recorded:true});
   await assert.rejects(decide(latest,true,reason+' nuevo'),{code:'P6404'});
   await assert.rejects(decide(latest,true,reason,randomUUID()),{code:'P6404'});
   assert.equal((await read()).status,'authorized');
   const log=await event(),saved=await snapshot();
   assert.equal(log.n,1);
   assert.deepEqual(JSON.parse(log.payload),{local_failure:true,reference:ref});
   assert.ok(!log.msg.includes(reason));
   assert.equal(saved.history.at(-1).detail,reason);
   assert.equal(saved.history.at(-1).actor,uid(1));
   assert.equal(saved.history.at(-1).fingerprint,latest);
   assert.equal(saved.history.at(-1).reference,ref);
   assert.equal(saved.recovery_ref,ref);
   assert.deepEqual([saved.starts_at,saved.ends_at],[initial.starts_at,initial.ends_at]);
   await actor(db,target.advisor);
   assert.equal((await create({request:randomUUID()})).totalUsd,23);
   await actor(db,uid(1));
   assert.equal((await read()).status,'replaced');
   assert.deepEqual(await decide(latest),{id:ref,recorded:true});
   assert.equal((await event()).n,1);
 }finally{await db.close();}
});
