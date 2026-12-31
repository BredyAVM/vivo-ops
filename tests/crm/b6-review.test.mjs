import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {fixture,queryDraft} from './b5-sql-fixture.mjs';
import {stateFixture,preview,choose,initialChoices} from './b3-filtros-fixture.mjs';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';
import {reviewGroupDraft} from '../../src/lib/crm/play-group-review.ts';

const sql=name=>readFileSync(new URL('../../docs/'+name+'.sql',import.meta.url),'utf8').replaceAll('\r','');
const products=new Map([[1,'Doble'],[2,'Papas'],[3,'Coca-Cola bombita de 355 ml']]);
const item=productId=>({productId,quantity:1,unitBenefitValueUsd:4,unitAdvisorCostUsd:1,unitCompanyCostUsd:3,upgradeProductIds:[]});
const group=(id,kind,value,ids=[])=>({id,name:id,kind,value,benefits:ids.map(item),
  message:kind==='control'?'':id+' Hola [nombre] de {asesor} hasta {vigencia}'+(kind==='benefit'?' {beneficio}':'')});
const role=n=>"create or replace function auth.uid() returns uuid language sql as $$select '00000000-0000-4000-8000-00000000000"+n+"'::uuid$$;";
const hello=group('Hola','contact',50), quiet=group('Habitual','control',50);
test('B6 · Diseñador B5 + preferencias B3 + revisión y agenda sintéticas',async t=>{
 const db=new PGlite();
 const run=async (role,fn)=>{
  await db.exec('set role '+role);
  try{return await fn();}finally{await db.exec('reset role').catch(e=>{if(e.code!=='25P02') throw e;});}
 };
 const rpc=req=>run('service_role',()=>queryDraft(db,req));
 const check=(d,who='authenticated')=>run(who,async()=>(await db.query('select public.crm_b6_review_v1($1,$2) as data',[d.id,d.version])).rows[0].data);
 const project=async d=>reviewGroupDraft(d,await check(d),products);
 const cut=(brand='vivo')=>rpc({...preview,ends_at:'2099-02-01T04:00:00Z',definition:{...preview.definition,brand,endsOn:'2099-01-31'}});
 const save=(d,groups,excluded=[],swaps=[])=>{
   const plan={mode:'percent',groups,swaps};
   return rpc({op:'save',id:d.id,version:d.version,excluded,plan,...prepareDistribution(d,excluded,plan)});
 };
 try {
  await db.exec(fixture+stateFixture+'alter table public.crm_play_members add primary key(id);');
  for(const script of ['grupos-jugadas/install','grupos-jugadas/enable','preferencias/install','preferencias-filtros/install','preferencias/enable','tareas-diarias/install']) await db.exec(sql(script));
  // Isolate the real B4 task writer from unrelated checkout, response and CRM endpoints.
  const base=sql('gestion-b4/base');
  await db.exec(base.slice(base.indexOf('create table app_private.crm_b4_switch'),base.indexOf('-- Reconcile only')));
  await db.exec(initialChoices+'insert into app_private.daily_tasks_enabled_v1 values(true); insert into app_private.crm_b4_switch_v1 values(true);');
  await db.exec(sql('grupos-tareas/review'));
  await db.exec(sql('grupos-tareas/handoff'));
  const pin=(d,max=5,day='2099-01-01')=>db.query('select app_private.crm_b6_pin_v1($1,$2,$3,$4) ok',[d.id,d.version,day,max]).then(r=>r.rows[0].ok);
  const queue=d=>db.query('select * from app_private.crm_b6_queue_v1($1)',[d.id]).then(r=>r.rows);
  let fresh=await cut();
  const saved=await save(fresh,[quiet,hello],[7]);
  await t.test('Permisos, revisión obsoleta, baja por canal, baja global y baja por marca',async()=>{
    await assert.rejects(check(fresh),{code:'P6001'});
    await assert.rejects(check(saved,'anon'),{code:'42501'});
    await assert.rejects(check(saved,'service_role'),{code:'42501'});
    for(const user of [2,4,5,6]){await db.exec(role(user));await assert.rejects(check(saved),{code:'42501'});}
    await db.exec(role(1));
    const result=await project(saved);
    assert.ok(result.summary.total>100);
    assert.equal(result.work.length,Math.floor(result.summary.total/2));
    assert.ok(result.work.every(x=>x.contactOnly && x.step==='contact' && !x.offer && !x.message.includes('{')));
    assert.ok(!saved.assignments.some(x=>[2,3,7,12].includes(x.clientId)));
    assert.ok(saved.assignments.some(x=>x.clientId===11));
    assert.doesNotMatch(JSON.stringify(result.summary),/clientId|advisorId|Prueba [0-9]|Perfil [0-9]|seed/);
    assert.deepEqual(await project(saved),result);
  });
  await t.test('Cambio de titular y regreso, rechazo posterior en otra marca y en la propia',async()=>{
    const id=saved.assignments[0].clientId;
    await db.exec('begin;'+choose(id,'withdraw','muerdeme','whatsapp'));
    await project(saved);
    await db.exec(choose(id,'withdraw','vivo','whatsapp'));
    await assert.rejects(check(saved),{code:'P6003'});
    await db.exec('rollback;begin;update public.clients set advisor_assignment_updated_at=clock_timestamp() where id='+id);
    await assert.rejects(check(saved),{code:'P6003'});
    await db.exec('rollback');
    assert.deepEqual(await rpc({op:'get',id:saved.id}),saved);
  });
  await t.test('Intercambio justificado, varias plantillas y versión anterior inutilizable tras ida y vuelta',async()=>{
    const a=saved.original[0],b=saved.original.find(x=>x.groupId!==a.groupId);
    const changed=await save(saved,[quiet,hello],[7],[{left:a.clientId,right:b.clientId,reason:'Ajuste de prueba'}]);
    const r=await project(changed);
    assert.equal(r.work.some(x=>x.clientId===a.clientId),b.groupId===hello.id);
    const restored=await save(changed,[quiet,hello],[7]);
    await assert.rejects(check(saved),{code:'P6001'});
    const checkNow=await check(restored);
    assert.throws(()=>reviewGroupDraft({...restored,assignments:changed.assignments},checkNow,products));
    const dual=await save(restored,[hello,group('Variante','contact',50)]);
    const messages=await project(dual);
    assert.equal(messages.work.length,messages.summary.total);
    assert.equal(new Set(messages.work.map(x=>x.message.split(' ')[0])).size,2);
    const only=await save(dual,[group('Solo','control',100)]);
    assert.deepEqual((await project(only)).work,[]);
    assert.equal(await pin(only),true);
    assert.deepEqual(await queue(only),[]);
    await assert.rejects(save(only,[hello,quiet]),{code:'P6004'});
  });
  await t.test('Muérdeme A/B/C/D · sin filtración al control, sin mezclar productos ni activar canje',async()=>{
    const md=await save(await cut('muerdeme'),[group('A','benefit',25,[1]),group('B','benefit',25,[2,3]),group('C','contact',25),group('D','control',25)]);
    const r=await project(md);
    assert.ok(!md.assignments.some(x=>[2,11,12].includes(x.clientId)));
    assert.ok(md.assignments.some(x=>x.clientId===3));
    const byClient=new Map(r.work.map(w=>[w.clientId,w]));
    for(const a of md.assignments){
      const w=byClient.get(a.clientId);
      if(a.groupId==='D'){assert.equal(w,undefined);continue;}
      assert.equal(w.brand,'muerdeme');assert.equal(w.channel,'whatsapp');
      if(a.groupId==='C'){assert.equal(w.offer,null);continue;}
      assert.deepEqual(w.offer.benefits.map(x=>x.productId),a.groupId==='A'?[1]:[2,3]);
      assert.equal(w.message.includes('bombita'),a.groupId==='B');
    }
    const totals=await check(md);
    assert.throws(()=>reviewGroupDraft(md,totals,new Map()));
    assert.throws(()=>reviewGroupDraft(md,{...totals,brand:'vivo'},products));
    await assert.rejects(run('authenticated',()=>pin(md)),{code:'42501'});
    await assert.rejects(run('authenticated',()=>queue(md)),{code:'42501'});
    await assert.rejects(run('service_role',()=>queue(md)),{code:'42501'});
    await assert.rejects(pin(md,1,'2099-01-31'),{code:'P6005'});
    assert.deepEqual(await queue(md),[]);
    assert.equal(await pin(md),true);
    assert.equal(await pin(md),false);
    await assert.rejects(pin(md,3),{code:'P6004'});
    await assert.rejects(rpc({...preview,id:md.id,version:md.version}),{code:'P6004'});
    const jobs=await queue(md);
    assert.equal(jobs.length,r.work.length);
    for(const j of jobs){
      const w=byClient.get(Number(j.client));
      assert.equal(j.brand,w.brand);assert.equal(j.advisor,w.advisor);
      assert.equal(j.step,w.step);assert.equal(j.group_key,w.message.charAt(0));
    }
    assert.deepEqual(await rpc({op:'get',id:md.id}),md);
  });
  await t.test('VIVO · la revisión no crea tareas. El adaptador ficticio entrega solo acciones al escritor real B4',async()=>{
    const d=await save(await cut(),[group('Control','control',50),group('Saludo','contact',25),group('Propuesta','benefit',25,[1])]);
    const {work,summary}=await project(d);
    assert.equal((await db.query('select count(*)::int n from app_private.daily_tasks_v1')).rows[0].n,0);
    await db.exec('begin');
    assert.equal(await pin(d),true);
    const slots=new Map();
    for(const j of await queue(d)){
      const key=j.advisor+String(j.work_day);
      slots.set(key,1+(slots.get(key)??0));
      const w=work.find(x=>x.clientId===Number(j.client));
      assert.equal(j.step,w.step); assert.equal(j.advisor,w.advisor);
      const mid=(await db.query("insert into public.crm_play_members(play_id,client_id,workflow_status,advisor_id_snapshot) values(8,$1,'pending',$2) returning id",[w.clientId,w.advisor])).rows[0].id;
      await db.query('insert into app_private.crm_b4_work_v1(mid,advisor,contact_only,allow_follow) values($1,$2,$3,false)',[mid,w.advisor,w.contactOnly]);
      await db.query("select app_private.crm_b4_plan_task_v1($1,$2,$3,'schedule')",[mid,j.step,j.work_day]);
    }
    assert.equal(Math.max(...slots.values()),5);
    const rows=(await db.query('select m.client_id,l.step,t.title,t.brand,t.advisor,t.status from app_private.daily_tasks_v1 t join app_private.crm_b4_link_v1 l on t.id=l.task join public.crm_play_members m on m.id=l.member')).rows;
    assert.equal(rows.length,summary.actions);
    assert.equal(new Set(rows.map(x=>x.client_id)).size,rows.length);
    for(const row of rows){
      const g=d.assignments.find(x=>x.clientId===Number(row.client_id)).groupId;
      assert.ok(g!=='Control' && row.brand==='vivo' && row.status==='open');
      assert.equal(row.title,g==='Saludo'?'Saludar':'Presentar propuesta');
      assert.equal(row.advisor,d.audience.find(x=>x.clientId===Number(row.client_id)).advisorId);
    }
    await db.exec('rollback');
    assert.deepEqual(await queue(d),[]);
  });
 }finally{await db.close();}
});
