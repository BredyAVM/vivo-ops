import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {setupActivation,activate,group,draft} from './b6-activation-fixture.mjs';
import {bindDraftTerms} from '../../src/lib/crm/play-group-terms.ts';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';

const rows=['Big Tasty','Cheeseburger','Muérdeme','Oklahoma'].map((name,i)=>({
  name,entryId:'entry-'+i,kind:'burger',productId:600+i
}));
const catalog={
  search:async p=>({rows:rows.slice((p-1)*2,p*2),hasNext:p===1}),
  graph:async id=>({entries:rows.filter(r=>r.entryId===id).map(r=>({...r,revision:3,
    document:{name:r.name,kind:'burger',variants:[1,2].flatMap(pattyCount=>[null,{quantity:1}].map(includedFries=>({burger:{pattyCount,includedFries}})))}}))})
};
const md={mode:'percent',swaps:[],groups:[...['A','B'].map(arm=>({...group(arm,'benefit',25),benefits:[],
  menuOffer:{arm,weekStartsOn:'2027-01-07',burgers:[]}})),group('C','contact',25),group('D','control',25)]};

test('B6 vincula versiones y rechaza una variante ausente, duplicada o sustituida tras revisión',async()=>{
  const plan=await bindDraftTerms(md,catalog,false);
  assert.equal(plan.groups[1].menuOffer.burgers.length,4);
  assert.deepEqual(await bindDraftTerms(plan,catalog,true),plan);
  await assert.rejects(bindDraftTerms(md,catalog,true),/menú/);
  for(const duplicate of [true,false]) await assert.rejects(bindDraftTerms(md,{...catalog,graph:async id=>{
    const g=await catalog.graph(id); const v=g.entries[0].document.variants;
    if(duplicate)v.push(v[0]);else v.pop();return g;
  }},false),/variantes/);
  plan.groups[0].menuOffer.burgers[0].revision++;
  await assert.rejects(bindDraftTerms(plan,catalog,true),/menú/);
});

test('B6 guarda las condiciones en B5 sin crear ofertas, tareas ni asignaciones activas',async()=>{
  const db=new PGlite();
  try{
    await setupActivation(db);
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
    const plan=await bindDraftTerms(md,catalog,false);
    const d=await draft(db,plan.groups,'muerdeme',{startsOn:'2027-01-01',endsOn:'2027-01-31'});
    assert.deepEqual(d.plan,plan);
    const bad=structuredClone(plan);
    bad.groups[0].menuOffer.weekStartsOn='2027-02-04';
    assert.throws(()=>prepareDistribution(d,[],bad),/jueves/);
    const all=[d];
    for(const kind of ['new_client','reconnect']){
      const cheque={version:1,kind,valueCents:400,minimumCents:1500};
      const g=[{...group('nc','benefit',50),benefits:[],cheque},group('base','control',50)];
      const v=await draft(db,g,'vivo',{kind});
      assert.deepEqual(v.plan.groups[0].cheque,cheque);
      assert.throws(()=>prepareDistribution(v,[],plan),/jueves/);
      all.push(v);
    }
    for(const p of all)for(const preview of [true,false])await assert.rejects(activate(db,p,{preview}),{code:'P6107'});
    for(const table of ['crm_b6_batch_v1','daily_tasks_v1'])
      assert.equal((await db.query('select count(*)::int n from app_private.'+table)).rows[0].n,0);
  }finally{await db.close();}
});
