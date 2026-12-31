import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {setupActivation,activate,asRole,group} from './b6-activation-fixture.mjs';
import {preview} from './b3-filtros-fixture.mjs';
import {queryDraft} from './b5-sql-fixture.mjs';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';

test('B6 descuenta otras tandas, tareas y marcas sin limitar cuándo se trabaja',async()=>{
  const db=new PGlite();
  try{
    await setupActivation(db);
    const q=async(sql,params=[])=>(await db.query(sql,params)).rows;
    await db.exec("set timezone='America/Caracas'; update app_private.crm_b6_switch_v1 set enabled=true;");
    const [{d:day,e:end}]=await q("select (date_trunc('month',now())+interval '1 month')::date::text as d,(date_trunc('month',now())+interval '1 month 3 days')::date::text as e");
    const make=(brand,people)=>asRole(db,'service_role',async()=>{
      const cut=await queryDraft(db,{...preview,starts_at:day+'T04:00:00Z',ends_at:end+'T04:00:00Z',
        definition:{...preview.definition,brand,evaluationWindowDays:90,benefitSelectionMode:'single',purchaseRequirementMode:'none',benefitStackPolicy:'one_per_order'}});
      const excluded=cut.audience.map(m=>m.clientId).filter(id=>!people.includes(id));
      const plan={mode:'percent',groups:[group('x','contact',100)],swaps:[]};
      const req=prepareDistribution(cut,excluded,plan);
      assert.equal(req.assignments.length,people.length);
      return queryDraft(db,{op:'save',id:cut.id,version:cut.version,plan,excluded,...req});
    });
    const first=await make('vivo',[22,24,26]);
    const second=await make('muerdeme',[28,30]);
    const owner=first.audience.find(m=>m.clientId===22).advisorId;
    await q(`insert into app_private.daily_tasks_v1(advisor,brand,kind,title,planned,original_day,status,reason)
      values ($1,'muerdeme','other','Prueba',$2,$2,'open',null),($1,'vivo','other','Retirada',$2,$2,'withdrawn','Retirada')`,[owner,day]);
    assert.equal((await activate(db,first,{day,max:2})).count,3);
    const before=await q('select id,planned from app_private.daily_tasks_v1 order by 1');
    // A second batch cannot overwrite the lower ceiling of the prior commitments.
    assert.equal((await activate(db,second,{day,max:10,preview:true})).count,2);
    assert.deepEqual(await q('select id,planned from app_private.daily_tasks_v1 order by 1'),before);
    await activate(db,second,{day,max:10});
    await activate(db,first,{day,max:2});
    const load=await q("select planned-$1::date offset_day,count(*)::int n from app_private.daily_tasks_v1 where status='open' group by 1 order by 1",[day]);
    assert.deepEqual(load,[0,1,2].map(offset_day=>({offset_day,n:2})));
    const third=await make('vivo',[32]);
    for(const preview of [true,false])await assert.rejects(activate(db,third,{day,max:2,preview}),{code:'P6005'});
    assert.equal((await q("select count(*)::int n from app_private.crm_b6_batch_v1"))[0].n,2);
  }finally{await db.close();}
});
