import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fixture, queryDraft } from './b5-sql-fixture.mjs';
import { prepareDistribution } from '../../src/lib/crm/play-group-plan.ts';

const read = path => readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r','');
const install=read('docs/preferencias-filtros/install.sql');
const uid = n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const preview = {op:'preview',definition:{name:'Prueba',kind:'custom',brand:'vivo',benefits:[]},
  rules_snapshot:{included_advisor_ids:[uid(2),uid(3)],excluded_client_ids:[6],min_purchase_count:1},
  starts_at:'2027-01-01T04:00:00Z',ends_at:'2027-02-01T04:00:00Z',metric_window:6,
  overlap_policy:'exclusive',compatible_play_ids:[]};
const contact={mode:'percent',swaps:[],groups:[
  {id:'a',name:'Habitual',kind:'control',value:50,message:'',benefits:[]},
  {id:'b',name:'Saludo',kind:'contact',value:50,message:'Hola',benefits:[]}
]};
const save=(cut,excluded=[])=>({op:'save',id:cut.id,version:cut.version,excluded,plan:contact,
  ...prepareDistribution(cut,excluded,contact)});

// Extend B5's synthetic schema, then load the actual preference reader/writer.
// Identity and assignment timestamps are synthetic, not a test of authentication.
const stateFixture=`
alter table public.clients add column advisor_assignment_updated_at timestamptz default '2026-01-01',add column phone text;
create function app_private.test_assignment() returns trigger language plpgsql as $$begin return new; end;$$;
create trigger clients_advisor_assignment_guard_v1 before update on public.clients
  for each row execute function app_private.test_assignment();
alter table public.crm_play_members add column id bigserial, add column advisor_id_snapshot uuid,
 add column created_at timestamptz default clock_timestamp(),add column eligible_at timestamptz default clock_timestamp(),
 add column benefit_status text default 'available',add column decision_snapshot jsonb;
create table public.crm_play_no_apply_requests(play_member_id bigint,client_id bigint,reason_code text,requested_at timestamptz,
 requested_by_user_id uuid,status text,id bigserial);
insert into public.crm_play_no_apply_requests values(52,12,'do_not_contact',clock_timestamp(),null,'approved');
`;
const choose=(id,command,brand='all',channel='all')=>`
  insert into app_private.crm_campaign_choice_v1(seq,assignment_at,client_id,actor,request,command,brand,channel,purpose)
  select coalesce((select max(seq) from app_private.crm_campaign_choice_v1 where client_id=c.id),0)+1,
  advisor_assignment_updated_at,c.id,primary_advisor_id,gen_random_uuid(),'${command}','${brand}','${channel}','campaign'
  from public.clients c where c.id=${id};`;
const initialChoices=choose(2,'exclude')+choose(3,'withdraw','vivo','whatsapp')+
  choose(11,'withdraw','muerdeme','whatsapp')+choose(5,'withdraw','vivo','call');

export { stateFixture, choose, initialChoices, preview };

// Load only specific routine definitions from the local migrations. No historical
// data repairs, event jobs or external connections. Billing and notices are absent.
const files=readdirSync(new URL('../../supabase/migrations/',import.meta.url));
const migration=prefix=>read('supabase/migrations/'+files.find(f=>f.startsWith(prefix)));
function routine(prefix,name,end='$$;'){
  const sql=migration(prefix);
  const from=sql.toLowerCase().indexOf('create or replace function public.'+name+'(');
  const to=sql.indexOf(end,from);
  assert.ok(from>=0 && to>from,name);
  return sql.slice(from,to+end.length);
}
const legacyFixture=`
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create or replace function public.is_master_or_admin() returns boolean language sql as $$select auth.uid()='${uid(1)}'::uuid$$;
create function app_private.crm_refresh_published_play_summary_v1(bigint) returns void language sql as $$select null::void$$;
alter table public.crm_plays add column created_by_user_id uuid,add column selection_summary jsonb;
alter table public.crm_play_members alter column workflow_status set default 'pending',
 add column first_purchase_on date,add column last_purchase_on date,add column purchase_count int,
 add column net_revenue_usd numeric,add column average_ticket_usd numeric,add column cadence_days numeric,
 add column cadence_window int,add column last_advisor_id uuid,add column last_advisor_name_snapshot text,
 add column last_gift_on date,add column days_since_last_purchase int,add column used_pickup boolean,add column used_delivery boolean,
 add column eligibility_reasons text[],add column workflow_closed_at timestamptz,
 add column last_note text,add column last_event_at timestamptz,add column contacted_at timestamptz,add column responded_at timestamptz,
 add column last_contact_at timestamptz,add column next_follow_up_at timestamptz,add column play_launched_at timestamptz,
 add column contact_attempt_count int default 0,add column last_contact_channel text;
create table app_private.crm_outreach_undo(member_id bigint primary key,actor_id uuid,kind text,previous_values jsonb,recorded_at timestamptz,token uuid default gen_random_uuid());
create table public.crm_play_member_events(play_member_id bigint,event_type text,from_status text,to_status text,channel text,
 note text,follow_up_at timestamptz,actor_user_id uuid,created_at timestamptz);
create table public.crm_play_benefit_upgrades(play_id bigint);
create table public.crm_play_redemptions(play_member_id bigint,status text);
create table public.order_items(crm_play_member_id bigint);
create table public.crm_play_amendments(play_id bigint,amendment_type text,client_id bigint,advisor_id_snapshot uuid,
 previous_values jsonb,new_values jsonb,reason text,created_by_user_id uuid,created_at timestamptz);
update public.crm_plays set starts_at=now()-interval '1 day', ends_at=now()+interval '7 days';
update public.crm_play_members set advisor_id_snapshot='${uid(3)}' where client_id=1;
insert into public.crm_plays(id,starts_at,ends_at,status,overlap_policy,metric_window,rules_snapshot)
 values(9,now()+interval '1 year',now()+interval '2 years','draft','exclusive',6,'{}');
insert into public.crm_play_benefits values(9);
${routine('20260911150336','crm_rebuild_play_members_v1')
  .replace('and metric.purchase_count >= minimum_purchases',
   'and not app_private.crm_had_excluded_offer_v1(metric.client_id,play_row.starts_at,rules) and metric.purchase_count >= minimum_purchases')}
${routine('20260909152336','crm_search_manual_play_clients_v1')}
${routine('20260909152336','crm_add_manual_play_member_v1')}
${routine('20261012165813','crm_confirm_play_v1','$function$;')}
${routine('20261012165813','crm_revise_play_audience_v1')}
${routine('20261215173003','crm_record_play_member_action_v3')}
`;

async function verifyLegacy(t,db){
  const exec=s=>db.exec(s);
  const rows=s=>db.query(s).then(r=>r.rows);
  const first=s=>rows(s).then(r=>r[0].result);
  const rebuild=()=>first('select public.crm_rebuild_play_members_v1(9) result');
  const add=id=>first("select public.crm_add_manual_play_member_v1(8,"+id+",null,'Prueba') result");
  const review=()=>first("select public.crm_revise_play_audience_v1(8,'{}') result");
  const legacy=read('docs/preferencias-filtros/legacy.sql');
  await exec(legacyFixture);
  const before=await rebuild();
  await exec(legacy);
  await t.test('selección previa a la confirmación y revisión de preferencias en el cierre',async()=>{
    await assert.rejects(exec(legacy),/verificar versión/);
    await exec('rollback');
    const after=await rebuild();
    assert.equal(after.total,before.total-3);
    await exec(choose(7,'exclude'));
    await assert.rejects(db.query('select public.crm_confirm_play_v1(9)'),{code:'P3001'});
    assert.equal(await first('select status result from crm_plays where id=9'),'draft');
  });
  await t.test('búsqueda, alta manual y revisión no otorgan excepciones sobre una baja',async()=>{
    const hits=await rows("select client_id::int from crm_search_manual_play_clients_v1(8,'Prueba 1',20)");
    assert.ok(hits.some(h=>h.client_id===11) && hits.every(h=>h.client_id!==12));
    for(const id of [2,3,12]) await assert.rejects(add(id),{code:'P3001'});
    const a=await add(11);
    assert.equal(a.client_id,11);
    await assert.rejects(add(11),{code:'23505'});
    await exec("update crm_play_members set benefit_status='reserved' where id="+a.play_member_id+";"+choose(11,'exclude'));
    const pending=await review();
    assert.ok(pending.clients.some(c=>c.client_id===11 && c.action==='protected'));
    assert.ok(!pending.clients.some(c=>[2,3,7,12].includes(c.client_id)));
    const apply=()=>db.query("select crm_revise_play_audience_v1(8,'{}',true,$1,'Prueba') result",[pending.token]);
    await exec(choose(13,'exclude'));
    await assert.rejects(apply(),{code:'40001'});
    await exec(choose(13,'resume'));
    await assert.rejects(apply(),{code:'40001'});
    await exec(choose(13,'exclude'));
    const next=await review();
    await db.query("select crm_revise_play_audience_v1(8,'{}',true,$1,'Prueba')",[next.token]);
    assert.deepEqual(await rows('select client_id::int,benefit_status from crm_play_members where play_id=8 and client_id in(2,3,7,11,12,13)'),
      [{client_id:11,benefit_status:'reserved'}]);
  });
  await t.test('retirada entre confirmación y activación mantiene el reparto sin sugerir contacto',async()=>{
    await exec("begin; update public.crm_plays set status='frozen' where id=7;");
    try {
      await exec("create or replace function auth.uid() returns uuid language sql as $$select '"+uid(3)+"'::uuid$$;");
      const list=()=>first('select public.crm_preference_list_v1(array[1]::bigint[]) result');
      const audience=()=>rows('select * from public.crm_play_members where play_id=7 order by id');
      const original=await audience();
      assert.deepEqual(await list(),[]);
      await exec(choose(1,'withdraw','vivo','whatsapp'));
      await exec("update public.crm_plays set status='active' where id=7 and status='frozen'");
      for(const stage of ['active','paused','active']){
        await exec("update public.crm_plays set status='"+stage+"' where id=7");
        assert.deepEqual(await list(),[]);
        assert.deepEqual(await audience(),original);
      }
      assert.deepEqual(await rows('select event_type from crm_play_member_events'),[]);
    } finally { await exec('rollback'); }
  });
  await t.test('seguimiento real v3 distingue nueva promoción de una respuesta del cliente',async()=>{
    await exec("create or replace function auth.uid() returns uuid language sql as $$select '"+uid(3)+"'::uuid$$;");
    const action=(name,channel='other')=>db.query("select public.crm_record_play_member_action_v3(1,$1,'Prueba',null,$2) result",[name,channel]).then(r=>r.rows[0].result);
    const firstContact=await action('contact');
    assert.equal(firstContact.client_id,1);
    assert.equal(await first('select channel result from crm_play_member_events'),'other');
    await exec(choose(1,'withdraw','vivo','instagram'));
    await assert.rejects(action('contact'),{code:'P3001'});
    assert.equal((await action('contact','whatsapp')).client_id,1);
    await exec(choose(1,'withdraw','vivo','whatsapp'));
    for(const name of ['contact','launched','later']) await assert.rejects(action(name),{code:'P3001'});
    await assert.rejects(action('contact',null),{code:'P3001'});
    await assert.rejects(action('contact','whatsapp'),{code:'P3001'});
    assert.equal((await action('responded')).workflow_status,'responded');
    assert.deepEqual(await rows('select event_type from crm_play_member_events order by event_type'),[{event_type:'contact'},{event_type:'responded'}]);
  });
}

export async function verify(db,t={test:async(_name,fn)=>fn()}){
  const exec=s=>db.exec(s);
  const rpc=async payload=>{
    await exec('set role service_role');
    try {return await queryDraft(db,payload);} finally {await exec('reset role');}
  };
  const ids=cut=>cut.audience.map(a=>a.clientId);
    await exec(fixture+stateFixture);
    await exec(read('docs/grupos-jugadas/install.sql'));
    await exec(read('docs/grupos-jugadas/enable.sql'));
    const baseline=await rpc(preview);
    await exec(read('docs/preferencias/install.sql'));
    await exec(install);
    await t.test('apagado inicial idéntico, sin acceso directo y sin reinstalación',async()=>{
      assert.deepEqual((await rpc(preview)).audience,baseline.audience);
      await assert.rejects(exec(install),{code:'42723'});
      await exec('rollback;set role service_role');
      await assert.rejects(db.query("select app_private.crm_preference_candidate_v1(2,'vivo',null)"),{code:'42501'});
      await exec('reset role');
    });
    await exec(read('docs/preferencias/enable.sql')+initialChoices);
    const cut=await rpc(preview);
    await t.test('se excluye en ambas marcas por valoración global y por canal solo en la marca elegida',async()=>{
      const md=await rpc({...preview,definition:{...preview.definition,brand:'muerdeme'}});
      assert.deepEqual(ids(cut),ids(baseline).filter(id=>![2,3,12].includes(id)));
      assert.deepEqual(ids(md),ids(baseline).filter(id=>![2,11,12].includes(id)));
      assert.ok(ids(cut).includes(5) && ids(md).includes(3) && ids(cut).includes(11));
      await assert.rejects(rpc(save(baseline)),{code:'P3001'});
      assert.deepEqual(await rpc({op:'get',id:baseline.id}),baseline);
    });
    await t.test('baja y vuelta a permitir invalidan el corte, pero se puede excluir a la persona',async()=>{
      await exec(choose(5,'exclude'));
      await assert.rejects(rpc(save(cut)),{code:'P3001'});
      const saved=await rpc(save(cut,[5]));
      assert.equal(saved.version,2);
      assert.ok(!saved.assignments.some(a=>a.clientId===5));
      await exec(choose(5,'resume'));
      await assert.rejects(rpc(save(saved)),{code:'P3001'});
      const fresh=await rpc({...preview,id:saved.id,version:2});
      assert.equal(fresh.seed,cut.seed);
      assert.deepEqual(fresh.excluded,[5]);
      const restored=await rpc(save(fresh));
      assert.ok(restored.assignments.some(a=>a.clientId===5));
    });
    await t.test('rechazo después del reparto y traspaso conservan la foto del grupo y el asesor de origen',async()=>{
      const saved=await rpc(save(await rpc(preview)));
      const assigned=saved.assignments.find(a=>a.groupId==='b');
      assert.ok(assigned);
      const cid=assigned.clientId;
      const snapshot=await rpc({op:'get',id:saved.id});
      await exec('begin');
      try {
        await exec(choose(cid,'withdraw','vivo','whatsapp'));
        await exec(`update public.clients set primary_advisor_id=case when primary_advisor_id='${uid(2)}' then '${uid(3)}'::uuid else '${uid(2)}'::uuid end,
          advisor_assignment_updated_at=clock_timestamp() where id=${cid}`);
        assert.deepEqual(await rpc({op:'get',id:saved.id}),snapshot);
        assert.equal(ids(await rpc(preview)).includes(cid),false);
        assert.equal((await db.query("select state from app_private.crm_campaign_state_v1($1,'vivo','whatsapp')",[cid])).rows[0].state,'withdrawn');
      } finally { await exec('rollback'); }
    });
    await t.test('reasignación de ida y vuelta invalida el corte, apagar la edición protege bajas',async()=>{
      const fresh=await rpc(preview);
      await exec("update public.clients set advisor_assignment_updated_at=clock_timestamp() where id=5;"+read('docs/preferencias/disable.sql'));
      await assert.rejects(rpc(save(fresh)),{code:'P3001'});
      assert.deepEqual(ids(await rpc(preview)),ids(cut));
      assert.deepEqual((await db.query('select play_id::int,client_id::int,workflow_status from crm_play_members order by client_id')).rows,
        [{play_id:7,client_id:1,workflow_status:'pending'},{play_id:7,client_id:2,workflow_status:'removed'}]);
    });
    await verifyLegacy(t,db);
}

export async function verifyConcurrent(a,b,waitBlocked){
  await a.query("insert into public.clients(id,primary_advisor_id,is_active) values(117,'"+uid(3)+"',true),(118,'"+uid(2)+"',true);"+read('docs/preferencias/enable.sql'));
  await b.query("set role service_role");
  const cut=await queryDraft(b,preview);
  assert.ok(cut.audience.some(a=>a.clientId===117));
  await a.query('begin;set local role authenticated');
  try {
    const stamp=(await a.query("select public.crm_preference_profile_v1(117)->>'assignmentUpdatedAt' stamp")).rows[0].stamp;
    const req={client:117,assignmentUpdatedAt:stamp,lastChoice:0,request:uid(711),command:'exclude',
      purpose:'campaign',brand:'all',channel:'all',reference:null};
    assert.equal((await a.query('select public.crm_preference_record_v1($1::jsonb) result',[JSON.stringify(req)])).rows[0].result.sequence,1);
    const response=queryDraft(b,save(cut)).then(()=>null,e=>e.code);
    assert.ok(await waitBlocked());
    await a.query('commit');
    assert.equal(await response,'P3001');
    const revised=await queryDraft(b,save(cut,[117]));
    assert.equal(revised.version,2);
    assert.ok(!revised.assignments.some(a=>a.clientId===117));
  } catch(e){await a.query('rollback');throw e;}
}
