import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {activate,asRole,draft,group} from './b6-activation-fixture.mjs';
import {actor,payment,row,uid} from './b6-cycle-fixture.mjs';
import {confirmLinked} from './b6-linked-fixture.mjs';
import {setupPublicVivo} from './b6-public-vivo-fixture.mjs';
import {setupPublicMenu} from './b6-public-menu-fixture.mjs';
import {exerciseMenuRefund} from './b6-menu-integral-fixture.mjs';
import {writerCreate,writerItem} from './b6-writer-fixture.mjs';

const sql=readFileSync(new URL('../../docs/grupos-tareas/effectiveness.sql',import.meta.url),'utf8');
const day=86400000;
const report=(db,id=null,d=null,role='authenticated')=>asRole(db,role,async()=>
  (await row(db,'select public.crm_b6_effectiveness_v1($1,$2,$3) x',[id,d?.id??null,d?.version??null])).x);
const first=(output,key)=>output.groups.find(g=>g.id===key).windows[0];
async function laboratory(t,time,run){
  t.mock.timers.enable({apis:['Date'],now:Date.parse(time+'T16:00:00-04:00')});
  const db=new PGlite();
  // Windows worktrees use CRLF, while writer-link checks multiline anchors in
  // LF-normalized function definitions. Keep every server fingerprint gate.
  const execute=db.exec.bind(db);
  db.exec=(source,...rest)=>execute(source.replaceAll('\r\n','\n'),...rest);
  try {await run(db,ms=>t.mock.timers.tick(ms));}
  catch(e){
    if(e.where||e.query)throw Error([e.code,e.message,e.where,e.query?.slice(0,150)].join(' '));
    throw e;
  }finally{await db.close();}
}

test('B6 · lote real VIVO sintético, gestión, canje, venta espontánea y recompra separadas',t=>
 laboratory(t,'2027-01-06',async(db,tick)=>{
  const {d}=await setupPublicVivo(db,'new_client');
  await db.exec(sql);
  assert.equal(await report(db,null,d),null);
  await db.exec('update app_private.crm_b6_switch_v1 set scoped_enabled=true');
  await activate(db,d);
  const target=await row(db,'select id::int mid,client_id::int client,advisor_id_snapshot advisor,play_id::int pid from crm_play_members order by id limit 1');
  for(const role of ['anon','service_role'])
    await assert.rejects(report(db,target.pid,null,role),{code:'42501'});
  for(const n of [2,4,6]){
    await actor(db,uid(n));
    await assert.rejects(report(db,target.pid),{code:'42501'});
  }
  await actor(db,uid(1));
  assert.equal(await report(db,target.pid,d),null);
  assert.equal(await report(db,null,{...d,version:d.version+1}),null);
  const initial=await report(db,target.pid);
  assert.deepEqual(initial,await report(db,null,d));
  assert.deepEqual(initial.groups.map(g=>[g.kind,g.assigned]),[['benefit',2],['control',2]]);
  assert.deepEqual(initial.groups[0].windows.map(w=>w.days),[30,60,90,180]);
  assert.doesNotMatch(JSON.stringify(initial),/clientId|assignments|advisor|snapshot|memberId/);
  assert.deepEqual(first(initial,'promo'),{days:30,mature:false,managed:0,redeemed:0,orders:0,buyers:0,repeatBuyers:0});
  tick(1000);
  const {extra,create}=await confirmLinked(db,target);
  extra.b6_request.expected={usd:400,bs:4000};
  const id=(await create()).orderId;
  await actor(db,uid(1));
  assert.deepEqual(first(await report(db,target.pid),'promo'),{...first(initial,'promo'),managed:1});
  tick(1000);
  await payment(db,10,'USD',id);
  await payment(db,130,'VES',id);
  const deliver=async oid=>{
    for(const status of ['in_kitchen','ready','delivered'])await db.query('update orders set status=$2,last_modified_by=auth.uid() where id=$1',[oid,status]);
    await db.query("insert into order_events(order_id,event,created_at) values($1,'delivered',clock_timestamp())",[oid]);
  };
  await deliver(id);
  const paid=await report(db,target.pid);
  assert.deepEqual(first(paid,'promo'),{days:30,mature:false,managed:1,redeemed:1,orders:1,buyers:1,repeatBuyers:0});
  const {clientId}=d.assignments.find(a=>a.groupId==='base');
  async function ordinary(lines){
    await actor(db,uid(clientId%2?3:2));
    const x=await asRole(db,'authenticated',()=>writerCreate(db,{client:clientId,items:lines}));
    await actor(db,uid(1));
    await payment(db,x.totalUsd,'USD',x.orderId);
    await deliver(x.orderId);
  }
  for(const lines of [[writerItem(13,9)],[writerItem(11,13)],[writerItem(11,13),writerItem(12,2)]]) {
    tick(1000);await ordinary(lines);
  }
  assert.deepEqual(first(await report(db,target.pid),'base'),{days:30,mature:false,managed:0,redeemed:0,orders:2,buyers:1,repeatBuyers:1});
  tick(30*day);
  await ordinary([writerItem(11,13)]);
  const later=await report(db,target.pid);
  assert.deepEqual(later.groups[1].windows.map(w=>[w.orders,w.mature]),[[2,true],[3,false],[3,false],[3,false]]);
  tick(150*day);
  assert.ok((await report(db,target.pid)).groups.every(g=>g.windows.every(w=>w.mature)));
 }));

test('B6 · solo control se lee por revisión exacta, sin jugada visible ni contacto',t=>
 laboratory(t,'2027-01-06',async(db,tick)=>{
  await setupPublicVivo(db,'reconnect');
  const d=await draft(db,[group('base','control',100)]);
  await db.exec(sql);
  await activate(db,d,{day:'2027-01-07'});
  const pending=await report(db,null,d);
  assert.equal(pending.groups[0].assigned,d.assignments.length);
  assert.equal(first(pending,'base').buyers,null);
  tick(day);
  const read=await report(db,null,d);
  assert.deepEqual(first(read,'base'),{days:30,mature:false,managed:0,redeemed:0,orders:0,buyers:0,repeatBuyers:0});
  assert.equal((await row(db,'select count(*)::int n from crm_play_members')).n,0);
 }));

test('B6 · tanda Muérdeme A/B/C/D, gestión de contacto, compra certificada, reverso a revisión',t=>
 laboratory(t,'2027-01-06',async(db,tick)=>{
  const {actor,root,save}=await setupPublicMenu(db);
  const d=await save(151.5);
  // The reduced menu fixture omits the B4 statistics helper installed in B6.
  const read=file=>readFileSync(new URL('../../'+file,import.meta.url),'utf8');
  const source=read('docs/grupos-tareas/writer-b4.sql');
  await db.exec(`alter table public.crm_play_redemptions add column if not exists order_item_id bigint,
    add column if not exists product_id bigint,add column if not exists redeemed_at timestamptz`);
  await db.exec(source.slice(source.indexOf('create function app_private.crm_b6_delivered_at_v1'),source.indexOf('do $integration$')));
  if(!(await row(db,"select to_regprocedure('app_private.crm_paid_products_subtotal_v1(bigint)') is not null ok")).ok){
    const minimum=read('supabase/migrations/20261006141222_crm_daily_benefits_and_paid_products_minimum.sql');
    for(const name of ['crm_is_delivery_product_v1','crm_paid_products_subtotal_v1']){
      const start=minimum.indexOf('create function app_private.'+name);
      await db.exec(minimum.slice(start,minimum.indexOf('$$;',start)+3));
    }
    const scope=read('supabase/migrations/20261202154034_muerdeme_vivo_crm_goal_scope_v1.sql');
    await db.exec(scope.slice(scope.indexOf('do $minimum$'),scope.indexOf('$minimum$;')+10));
  }
  await db.exec(sql);
  await db.exec('update app_private.crm_b6_switch_v1 set enabled=true,scoped_enabled=true');
  for(const [key,cost] of [['A',123],['B',180]])await db.query(`insert into app_private.crm_b6_cost_v1(
    draft,revision,group_key,unit_cents,evidence_ref,valid_until)
    values($1,$2,$3,$4,$5,'2027-01-10T21:00:00-04:00')`,[d.id,d.version,key,cost,'05-sintetico-'+key]);
  await activate(db,d,{max:75,follow:false,day:'2027-01-06'});
  const member=key=>row(db,`select m.id::int mid,m.client_id::int client,m.play_id::int pid
    from crm_play_members m join app_private.crm_b6_play_v1 x on x.play_id=m.play_id
    where x.group_key=$1 order by m.client_id limit 1`,[key]);
  const a=await member('A'),c=await member('C');
  const initial=await report(db,c.pid);
  assert.equal(initial.brand,'muerdeme');
  assert.deepEqual(initial.groups.map(g=>[g.id,g.assigned]),[['A',50],['B',50],['C',50],['D',50]]);
  await actor(2);tick(25*3600000);
  const action=(mid,rev,step,reason=null)=>asRole(db,'authenticated',()=>row(db,
    'select public.crm_b4_record_v1($1,$2,$3,null,$4) v',[mid,rev,step,reason]));
  assert.equal((await action(c.mid,1,'contact')).v.ok,true);
  assert.equal((await action(a.mid,1,'contact')).v.ok,true);
  await actor(1);
  const active=await report(db,a.pid);
  assert.equal(first(active,'C').managed,1);
  assert.equal(first(active,'A').managed,0);
  await actor(2);
  assert.equal((await action(c.mid,2,'clear_contact','Corrección de ensayo')).v.ok,true);
  assert.equal((await action(a.mid,2,'launched')).v.ok,true);
  // The stock fixture also supplies order_item_id later. Observe the read
  // model on delivery, while the cash is still fully reconciled.
  const execute=db.exec.bind(db);
  let delivered;
  db.exec=async (source,...args)=>{
    const value=await execute(source.replace('alter table crm_play_redemptions add column order_item_id bigint;',
      'alter table crm_play_redemptions add column if not exists order_item_id bigint;'),...args);
    if(source.startsWith('insert into order_events(')) delivered=await report(db,a.pid);
    return value;
  };
  await exerciseMenuRefund(db,'A',root.entryId,()=>tick(1000),{memberId:a.mid,clientId:a.client});
  assert.deepEqual(first(delivered,'A'),{days:30,mature:false,managed:1,redeemed:1,orders:1,buyers:1,repeatBuyers:0});
  await actor(1);
  const after=await report(db,null,d);
  assert.equal(first(after,'C').managed,0);
  assert.equal(first(after,'A').managed,1);
  assert.equal(first(after,'A').buyers,null);
  assert.equal(first(after,'D').buyers,0);
 }));
