import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {asRole} from './b6-activation-fixture.mjs';
import {setupPublicVivo} from './b6-public-vivo-fixture.mjs';
import {setupPublicMenu} from './b6-public-menu-fixture.mjs';
const upgrade=readFileSync(new URL('../../docs/grupos-tareas/schedule-v2.sql',import.meta.url),'utf8');
// Deployments use LF; on a Windows checkout, the historical writer compares
// LF function bodies against literal SQL anchors. Normalize only the local
// PGlite script input so those exact guards run unchanged, as in the B6 suite.
function localLab(){
  const db=new PGlite();
  const exec=db.exec.bind(db);
  db.exec=(script,...args)=>exec(script.replaceAll('\r\n','\n'),...args);
  return db;
}
const plan=(db,d,days,follow,expected=null)=>asRole(db,'authenticated',async()=>{
  const result=await db.query('select public.crm_b6_schedule_v2($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) as data',
    [d.id,d.version,days[0].day,Math.max(...days.map(x=>x.max)),follow,expected===null,
      JSON.stringify(days),expected===null?null:JSON.stringify(expected)]);
  return result.rows[0].data;
});

for(const kind of ['new_client','reconnect'])test('Programación con cheque VIVO y control · '+kind, async()=>{
  const db=localLab();
  try {
    const {d}=await setupPublicVivo(db,kind);
    await db.exec(upgrade);
    const day=(await db.query('select current_date::text d')).rows[0].d;
    const days=[{day,max:2}];
    await assert.rejects(plan(db,d,days,true),{code:'P6107'});
    await db.exec('update app_private.crm_b6_switch_v1 set scoped_enabled=true');
    const report=await plan(db,d,days,true);
    assert.deepEqual(report.budget,{companyCents:600,advisorCents:200,valueCents:800,limitCents:600});
    assert.equal(report.days.reduce((n,x)=>n+x.assigned,0),2);
    await db.exec(`create function app_private.stop_second() returns trigger language plpgsql as $$
      begin if exists(select from app_private.daily_tasks_v1) then raise exception 'interrupción' using errcode='P6999';end if;
      return new;end$$;
      create trigger second_job before insert on app_private.daily_tasks_v1 for each row execute function app_private.stop_second()`);
    await assert.rejects(plan(db,d,days,true,report.days),{code:'P6999'});
    await db.exec('drop trigger second_job on app_private.daily_tasks_v1');
    for (const table of ['daily_tasks_v1','crm_b6_calendar_v2','crm_b6_batch_v1','crm_b6_play_v1'])
      assert.equal((await db.query('select count(*)::int n from app_private.'+table)).rows[0].n,0);
    assert.deepEqual(await plan(db,d,days,true,report.days),report);
    assert.deepEqual(await plan(db,d,days,true,report.days),report);
    assert.equal((await db.query('select count(*)::int n from app_private.daily_tasks_v1')).rows[0].n,2);
  } finally {await db.close();}
});

test('Muérdeme ABCD · 200 asignaciones, dos días seleccionados, 150 tareas y 50 controles privados',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-06T16:00:00-04:00')});
  const db=localLab();
  try{
    const {save}=await setupPublicMenu(db);
    await db.exec(upgrade);
    const d=await save(151.50);
    await db.exec('update app_private.crm_b6_switch_v1 set enabled=true,scoped_enabled=true');
    const days=[{day:'2027-01-06',max:60},{day:'2027-01-08',max:90}];
    await assert.rejects(plan(db,d,days,false),{code:'P6108'});
    for(const [key,cents] of [['A',123],['B',180]])await db.query(`insert into app_private.crm_b6_cost_v1(
      draft,revision,group_key,unit_cents,evidence_ref,valid_until)
      values($1,$2,$3,$4,$5,'2027-01-10T21:00:00-04:00')`,
      [d.id,d.version,key,cents,'05-sintetico-'+key]);
    const report=await plan(db,d,days,false);
    assert.equal(report.count,150);
    assert.deepEqual(report.budget,{companyCents:15150,limitCents:15150,advisorCents:0,valueCents:0});
    assert.equal(report.days.reduce((n,x)=>n+x.assigned,0),150);
    assert.ok(report.days.every(x=>x.assigned+x.used<=x.max));
    assert.ok(report.days.every(x=>Object.keys(x).sort().join(',')==='advisor,assigned,day,max,used'));
    assert.deepEqual(await plan(db,d,days,false,report.days),report);
    const actual=await db.query(`select planned::text as day,advisor,count(*)::int assigned
      from app_private.daily_tasks_v1 where brand='muerdeme' group by 1,2 order by 1,2`);
    assert.deepEqual(actual.rows,report.days.filter(x=>x.assigned).map(({day,advisor,assigned})=>({day,advisor,assigned})));
    assert.deepEqual([...new Set(actual.rows.map(x=>x.day))],days.map(x=>x.day));
    assert.equal((await db.query('select count(*)::int n from public.crm_play_members where id>=1001')).rows[0].n,150);
  }finally{await db.close();}
});
