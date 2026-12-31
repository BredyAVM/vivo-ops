import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {setupActivation,activate,asRole,group,identity} from './b6-activation-fixture.mjs';
import {preview} from './b3-filtros-fixture.mjs';
import {queryDraft} from './b5-sql-fixture.mjs';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';

const sql = name => readFileSync(new URL('../../docs/grupos-tareas/'+name+'.sql',import.meta.url),'utf8');
test('B6 · distribución personalizada dentro del escritor instalado',async t=>{
 const db=new PGlite();
 const q=async(sql,params=[])=>(await db.query(sql,params)).rows;
 try {
  await setupActivation(db);
  await db.exec(sql('schedule-v2'));
  await db.exec("set timezone='America/Caracas'");
  const [{d:day,e:second,f:last,g:end}]=await q(`select d::text d,(d+1)::text e,(d+2)::text f,(d+3)::text g
   from (select (date_trunc('month',now())+interval '1 month')::date d) s`);
  const make=(brand,people,kind='contact')=>asRole(db,'service_role',async()=>{
    const cut=await queryDraft(db,{...preview,starts_at:day+'T04:00:00Z',ends_at:end+'T04:00:00Z',
        definition:{...preview.definition,brand,evaluationWindowDays:90,benefitSelectionMode:'single',purchaseRequirementMode:'none',benefitStackPolicy:'one_per_order'}});
    const excluded=cut.audience.map(m=>m.clientId).filter(id=>!people.includes(id));
    const plan={mode:'percent',groups:[group('x',kind,100)],swaps:[]};
    const req=prepareDistribution(cut,excluded,plan);
    assert.equal(req.assignments.length,people.length);
    return queryDraft(db,{op:'save',id:cut.id,version:cut.version,plan,excluded,...req});
  });
  const first=await make('vivo',[22,24,26]);
  const other=await make('muerdeme',[28]);
  const legacy=await make('vivo',[30]);
  const owner=first.audience.find(m=>m.clientId===22).advisorId;
  const calendar=[{day,max:1},{day:last,max:3}];
  const run=(d,{days=calendar,expected=null,preview=expected===null,role='authenticated',
    max=Math.max(1,...days.map(x=>+x.max||1)),start=day,follow=true}={})=>asRole(db,role,async()=>{
    const [row]=await q('select public.crm_b6_schedule_v2($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) result',
      [d.id,d.version,start,max,follow,preview,JSON.stringify(days),expected===null?null:JSON.stringify(expected)]);
    return row.result;
  });
  const total=async table=>(await q('select count(*)::int n from app_private.'+table))[0].n;
  const untouched=async()=>{
    assert.equal(await total('crm_b6_batch_v1'),0);
    assert.equal(await total('crm_b6_calendar_v2'),0);
    assert.equal(await total('crm_b6_play_v1'),0);
  };
  await t.test('El interruptor apagado, permisos y roles siguen protegiendo el calendario',async()=>{
    await assert.rejects(run(first),{code:'42501'});
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
    for(const role of ['anon','service_role']) await assert.rejects(run(first,{role}),{code:'42501'});
    await db.exec(identity(2));
    await assert.rejects(run(first),{code:'42501'});
    await db.exec(identity(1));
    await assert.rejects(asRole(db,'authenticated',()=>total('crm_b6_calendar_v2')),{code:'42501'});
    const [acl]=await q(`select has_function_privilege('authenticated',
      'app_private.crm_b6_publish_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb)','EXECUTE') visible`);
    assert.equal(acl.visible,false);
    await untouched();
  });
  await t.test('Días vacíos, repetidos, desordenados, fuera de campaña o sin cupo no escriben',async()=>{
    for (const days of [[],[{day,max:0}],[{day,max:501}],[{day,max:'4'}],[{day,max:3,other:true}],
      [{day,max:10},{day,max:2}],[{day,max:4},{day:end,max:1}],[{day,max:4},{day:last,max:2},{day:second,max:1}],
      [{day,max:4},{day:'2027-02-30',max:1}],[{day,max:2}]])
      await assert.rejects(run(first,{days}),{code:'P6005'});
    for (const opts of [{preview:false},{start:second},{max:5},{days:[{day,max:2}],expected:[]}])
      await assert.rejects(run(first,opts),{code:'P6005'});
    await untouched();
  });
  const shown=await run(first);
  await t.test('Solo carga agregada por asesor y día, sin tocar las tablas',async()=>{
    assert.deepEqual(shown,{ok:true,count:3,days:[{day,advisor:owner,used:0,max:1,assigned:1},
      {day:last,advisor:owner,used:0,max:3,assigned:2}]});
    await untouched();
  });
  await q(`insert into app_private.daily_tasks_v1(advisor,brand,kind,title,planned,original_day,status,reason)
    values ($1,'muerdeme','other','Prueba',$2,$2,'open',null),($1,'vivo','other','Retirada',$2,$2,'withdrawn','Retirada')`,[owner,day]);
  await t.test('Carga distinta tras revisar cancela incluso el registro de cierre',async()=>{
    await assert.rejects(run(first,{expected:shown.days}),{code:'P6010'});
    await untouched();
    assert.equal(await total('daily_tasks_v1'),2);
    await q("update app_private.daily_tasks_v1 set status='withdrawn',reason='Retirada' where status='open'");
  });
  await t.test('Solo primer y tercer días elegidos, reintento idempotente y recepción sin duplicados',async()=>{
    assert.deepEqual(await run(first,{expected:shown.days}),shown);
    assert.deepEqual(await run(first,{expected:shown.days}),shown);
    assert.equal(await total('crm_b6_calendar_v2'),1);
    assert.deepEqual(await q("select planned::text as day,count(*)::int n from app_private.daily_tasks_v1 where status='open' group by 1 order by 1"),[{day,n:1},{day:last,n:2}]);
    await assert.rejects(run(first,{days:[calendar[0],{day:second,max:3}],expected:shown.days}),{code:'P6004'});
    await assert.rejects(run(first,{expected:[]}),{code:'P6004'});
    await assert.rejects(activate(db,first,{day,max:3}),{code:'P6004'});
  });
  await t.test('La API anterior y la nueva respetan el tope menor por fecha entre ambas marcas',async()=>{
    const days=[{day,max:10},{day:last,max:10}];
    const report=await run(other,{days});
    assert.deepEqual(report.days,[{day,advisor:owner,used:1,max:1,assigned:0},
      {day:last,advisor:owner,used:2,max:3,assigned:1}]);
    assert.deepEqual(await run(other,{days,expected:report.days}),report);
    assert.deepEqual(await activate(db,legacy,{day,max:10}),{ok:true,count:1});
    assert.deepEqual(await activate(db,legacy,{day,max:10}),{ok:true,count:1});
    const load=await q("select planned::text as day,count(*)::int n from app_private.daily_tasks_v1 where status='open' group by 1 order by 1");
    assert.deepEqual(load,[{day,n:1},{day:second,n:1},{day:last,n:3}]);
  });
  await t.test('Control puro no aparece entre los cupos y no genera tareas',async()=>{
    const hidden=await make('vivo',[32],'control');
    const before=await total('daily_tasks_v1');
    assert.deepEqual(await run(hidden),{ok:true,count:0,days:[]});
    assert.deepEqual(await run(hidden,{expected:[]}),{ok:true,count:0,days:[]});
    assert.equal(await total('daily_tasks_v1'),before);
  });
  await t.test('Retirada de v2 conserva los compromisos, bloqueo de otro reparto y compatibilidad v1',async()=>{
    const before=(await q('select * from app_private.crm_b6_calendar_v2 order by draft'));
    const tasks=await q('select * from app_private.daily_tasks_v1 order by id');
    await db.exec(sql('schedule-v2-rollback'));
    await assert.rejects(run(first),{code:'42501'});
    await assert.rejects(activate(db,first,{day,max:3}),{code:'P6004'});
    assert.deepEqual(await activate(db,legacy,{day,max:10}),{ok:true,count:1});
    assert.deepEqual(await q('select * from app_private.crm_b6_calendar_v2 order by draft'),before);
    assert.deepEqual(await q('select * from app_private.daily_tasks_v1 order by id'),tasks);
  });
 } finally {await db.close();}
});
