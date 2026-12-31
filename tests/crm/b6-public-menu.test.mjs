import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {activate,asRole} from './b6-activation-fixture.mjs';
import {setupPublicMenu} from './b6-public-menu-fixture.mjs';
import {exerciseMenuRefund} from './b6-menu-integral-fixture.mjs';
import {scalar,user} from './b6-menu-fixture.mjs';
import {writerLines} from './b6-writer-fixture.mjs';

const opts={max:75,follow:false,day:'2027-01-06'};
const certificate=(db,d,key,cost)=>db.query(`insert into app_private.crm_b6_cost_v1(
  draft,revision,group_key,unit_cents,evidence_ref,valid_until)
  values($1,$2,$3,$4,$5,'2027-01-10T21:00:00-04:00')`,
  [d.id,d.version,key,cost,'05-sintetico-'+key]);

for(const arm of ['A','B'])test('B6 · Muérdeme ABCD pública, menú, pedido y devolución '+arm,async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-06T16:00:00-04:00')});
  const db=new PGlite();
  try{
    const {actor,root,save}=await setupPublicMenu(db);
    const d=await save(151.5);
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true,scoped_enabled=true');
    // Unit costs are synthetic. Neither matches the USD 2 / 2.25 retail credits.
    await certificate(db,d,'A',123);
    await certificate(db,d,'B',180);
    const expected={ok:true,count:150,budget:{companyCents:15150,limitCents:15150,advisorCents:0,valueCents:0}};
    assert.deepEqual(await activate(db,d,{...opts,preview:true}),expected);
    assert.deepEqual(await activate(db,d,opts),expected);
    assert.deepEqual(await activate(db,d,opts),expected);
    const members=await db.query(`select m.id::int mid,m.client_id::int client,x.group_key k,t.planned::text as day
      from crm_play_members m join app_private.crm_b6_play_v1 x on x.play_id=m.play_id
      join app_private.crm_b4_link_v1 l on l.member=m.id and l.live
      join app_private.daily_tasks_v1 t on t.id=l.task and t.advisor=m.advisor_id_snapshot and t.brand='muerdeme'
      where x.draft=$1 order by m.client_id`,[d.id]);
    assert.equal(members.rows.length,150);
    assert.equal(await scalar(db,'select count(*)::int v from crm_play_members'),150);
    assert.equal(await scalar(db,'select count(*)::int v from app_private.daily_tasks_v1'),150);
    assert.equal(await scalar(db,'select count(*)::int v from crm_play_benefits'),0);
    for(const assignment of d.assignments){
      const rows=members.rows.filter(r=>r.client===assignment.clientId);
      assert.deepEqual(rows.map(r=>r.k),assignment.groupId==='D'?[]:[assignment.groupId]);
    }
    for(const day of ['06','07'])assert.equal(members.rows.filter(r=>r.day==='2027-01-'+day).length,75);
    const member=members.rows.find(r=>r.k===arm&&r.day<='2027-01-07');
    assert.ok(member);
    await actor(2);
    t.mock.timers.tick(25*3600000);
    const agenda=await asRole(db,'authenticated',()=>scalar(db,`select public.crm_b4_agenda_v1(
      jsonb_build_object('op','list','scope','advisor','from','2027-01-06','until','2027-01-07')) v`));
    assert.deepEqual(agenda.tasks.map(x=>x.outreach.member).sort((a,b)=>a-b),members.rows.map(x=>x.mid).sort((a,b)=>a-b));
    assert.ok(!JSON.stringify(agenda).includes('05-sintetico'));
    for(const group of ['C','D']){
      const recipient=d.assignments.find(a=>a.groupId===group);
      assert.equal(await asRole(db,'authenticated',()=>scalar(db,
        "select public.crm_b6_order_preview_v1($1,$2,null,'{}') v",[recipient.clientId,user(2)])),null);
    }
    for(const [version,step] of [[1,'contact'],[2,'launched']]){
      const result=await asRole(db,'authenticated',()=>scalar(db,
        'select public.crm_b4_record_v1($1,$2,$3,null,null) v',[member.mid,version,step]));
      assert.equal(result.ok,true,JSON.stringify(result));
    }
    await exerciseMenuRefund(db,arm,root.entryId,()=>t.mock.timers.tick(1000),
      {memberId:member.mid,clientId:member.client});
    const another=members.rows.find(r=>r.k===arm&&r.mid!==member.mid);
    await delegatedRecovery(db,actor,another,arm,root.entryId,()=>t.mock.timers.tick(1000));
  }catch(e){
    if(e.where||e.query)throw Error([e.code,e.message,e.where,e.query?.slice(0,150)].join(' '));
    throw e;
  }finally{await db.close();}
});

async function delegatedRecovery(db,actor,member,arm,entryId,tick){
  const a=arm==='A';
  const lines=(await writerLines(db,20)).filter(i=>[12,13,15,a?101:102].includes(Number(i.id)));
  const extra=await scalar(db,'select extra_fields v from orders where id=20');
  const payload={...extra,b6_delegated_advisor:user(2),ui:{quote_only:false},
    b6_request:{memberId:member.mid,entryId,variantKey:a?'double':'double_fries'}};
  const create=(key=randomUUID())=>asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_atomic_v1(
    $1,$2,'pickup',$3,$4,null,null,null,null,$5,$6,null) v`,
    [key,member.client,a?23.99:24.99,a?21225.16:22109.91,payload,JSON.stringify(lines)]));
  await actor(6);
  await assert.rejects(create(),{code:'42501'});
  await actor(4);
  tick();
  const first=await create();
  assert.equal(first.totalUsd,a?21.99:22.74);
  assert.deepEqual(await scalar(db,`select jsonb_build_array(o.created_by_user_id,o.attributed_advisor_id,
    fc.team,fc.initiator,fc.source) v from orders o join app_private.order_first_contact_v1 fc on fc.order_id=o.id
    where o.id=$1`,[first.orderId]),[user(4),user(2),'master','client','automatic']);
  await db.query("update orders set status='cancelled' where id=$1",[first.orderId]);
  await assert.rejects(create(),{code:'P6401'});
  await db.exec('update app_private.crm_b6_switch_v1 set recovery_enabled=true');
  const read=()=>asRole(db,'authenticated',()=>scalar(db,'select public.crm_b6_recovery_read_v1($1) v',[first.orderId]));
  await assert.rejects(read(),{code:'42501'});
  await actor(1);
  const {status,fingerprint}=await read();
  assert.equal(status,'pending');
  const ref=randomUUID();
  const approve=()=>asRole(db,'authenticated',()=>scalar(db,`select public.crm_b6_recovery_decide_v1(
    $1,$2,$3,true,'Incidencia del local verificada en ensayo') v`,[first.orderId,ref,fingerprint]));
  assert.deepEqual(await approve(),{id:ref,recorded:true});
  assert.deepEqual(await approve(),{id:ref,recorded:true});
  await actor(4);
  tick();
  const req=randomUUID(),second=await create(req);
  assert.deepEqual(await create(req),{...second,replayed:true});
  assert.equal(second.totalUsd,first.totalUsd);
  await assert.rejects(create());
  assert.deepEqual(await scalar(db,`select jsonb_agg(jsonb_build_array(revision,state,evidence#>>'{quote,arm}')
    order by revision) v from app_private.crm_b6_reservation_v1 where member_id=$1`,[member.mid]),
    [[1,'superseded',arm],[2,'reserved',arm]]);
  assert.equal(await scalar(db,'select count(*)::int v from money_movements where order_id in ($1,$2)',
    [first.orderId,second.orderId]),0);
}

test('B6 · fallo de costos, vigencia, rol, catálogo o reparto detiene el lote entero',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-06T16:00:00-04:00')});
  const db=new PGlite();
  try{
    const {actor,save}=await setupPublicMenu(db);
    const d=await save(151.5);
    const empty=async()=>{
      const counts=await scalar(db,`select jsonb_build_array(
        (select count(*) from app_private.crm_b6_batch_v1),(select count(*) from app_private.crm_b6_play_v1),
        (select count(*) from crm_play_members),(select count(*) from crm_plays),
        (select count(*) from app_private.daily_tasks_v1),(select count(*) from app_private.crm_b6_reservation_v1)) v`);
      assert.deepEqual(counts,[0,0,0,0,0,0]);
    };
    const blocked=async(code,extra={},source=d)=>{
      for(const preview of [true,false]){
        await assert.rejects(activate(db,source,{...opts,...extra,preview}),{code});
        await empty();
      }
    };
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
    await blocked('P6107');
    await db.exec('update app_private.crm_b6_switch_v1 set scoped_enabled=true');
    for(const id of [2,4,6]){
      await actor(id);
      await blocked('42501');
      await assert.rejects(asRole(db,'authenticated',()=>certificate(db,d,'A',1)),{code:'42501'});
    }
    await actor(1);
    await blocked('P6108');
    await certificate(db,d,'A',123);
    await blocked('P6108');
    await certificate(db,d,'B',180);
    await blocked('P6109',{follow:true});
    await blocked('P6005',{day:'2027-01-10'});
    for(const budget of [null,0,151.49]){
      const bad=await save(budget);
      await certificate(db,bad,'A',123);
      await certificate(db,bad,'B',180);
      await blocked('P6108',{},bad);
    }
    const shown=await activate(db,d,{...opts,preview:true});
    assert.equal(shown.budget.companyCents,15150);
    await empty();
    await assert.rejects(db.query("update app_private.crm_b6_cost_v1 set unit_cents=1 where group_key='A'"),{code:'P6108'});
    await assert.rejects(db.query("delete from app_private.crm_b6_cost_v1 where group_key='B'"),{code:'P6108'});
    await db.exec("update app_private.crm_b6_cost_v1 set valid_until='2027-01-10 20:59:59-04' where group_key='B'");
    await blocked('P6108');
    await db.exec("update app_private.crm_b6_cost_v1 set valid_until='2027-01-10 21:00:00-04' where group_key='B'");
    await db.exec("update app_private.commercial_brands set sales_enabled=false where code='muerdeme'");
    await blocked('P6109');
    await db.exec("update app_private.commercial_brands set sales_enabled=true where code='muerdeme'");
    await db.exec('update products set is_active=false where id=222');
    await blocked('P6109');
  }finally{await db.close();}
});
