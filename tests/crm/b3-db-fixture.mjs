import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read = path => readFileSync(new URL('../../'+path,import.meta.url),'utf8')
const sql = name => read('docs/preferencias/'+name+'.sql')
const migration = read('supabase/migrations/20260822022047_client_primary_advisor_assignment_v1.sql')
const guard = migration.slice(migration.indexOf('create or replace function public.is_current_active_advisor_v1'),
  migration.indexOf('create or replace function public.trg_clients_set_updated_at'))
const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0')
export const identity = (n=1) => `set role authenticated; set test.uid='${id(n)}';`
// In-memory / disposable cluster only. auth.uid and the master identity for synthetic
// reassignment are substitutes. Reuse the canonical client assignment trigger verbatim.
export const fixture = `
create role anon; create role authenticated; create role service_role;
create schema app_private; grant usage on schema app_private to authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function public.is_master_or_admin() returns boolean language sql as $$select current_user<>'authenticated'$$;
create table public.profiles(id uuid primary key,is_active boolean,full_name text);
create table public.user_roles(user_id uuid,role text);
create table public.clients(id bigint primary key,primary_advisor_id uuid,phone text,is_active boolean,
 advisor_assignment_source text, advisor_assignment_evidence_at timestamptz, advisor_assignment_reason text,
 advisor_assignment_updated_at timestamptz, advisor_assignment_batch_key text);
create table public.crm_play_members(id bigint primary key,play_id bigint,client_id bigint,advisor_id_snapshot uuid,
 eligible_at timestamptz default clock_timestamp(),created_at timestamptz default clock_timestamp(),
 workflow_status text default 'pending',benefit_status text default 'available',decision_snapshot jsonb);
create table public.crm_plays(id bigint primary key,status text,starts_at timestamptz,ends_at timestamptz);
create table public.crm_play_no_apply_requests(id bigint primary key,client_id bigint,play_member_id bigint,
 requested_by_user_id uuid,reason_code text,status text,requested_at timestamptz default clock_timestamp());
${guard}
insert into public.profiles values ('${id(1)}',true,'Uno'),('${id(2)}',true,'Dos'),('${id(3)}',true,'Tres');
insert into public.user_roles values ('${id(1)}','advisor'),('${id(2)}','advisor'),('${id(3)}','master');
insert into public.clients(id,primary_advisor_id,phone,is_active)
 values (1,'${id(1)}','synthetic',true),(2,'${id(2)}','synthetic',true),(3,'${id(1)}','synthetic',true);
insert into public.crm_plays values (1,'active',now()-interval '1 day',now()+interval '1 day');
insert into public.crm_play_members(id,play_id,client_id,advisor_id_snapshot)
 values(10,1,1,'${id(1)}'),(20,1,2,'${id(2)}'),(30,1,3,'${id(1)}'),(11,1,1,'${id(1)}');
update public.crm_play_members set benefit_status='reserved' where id=11;
`
const scalar = async(db,q,params=[]) => (await db.query('select '+q+' as value',params)).rows[0].value
export const record = (db,r) => scalar(db,'public.crm_preference_record_v1($1::jsonb)',[JSON.stringify(r)])
export const profile = (db,c=1) => scalar(db,'public.crm_preference_profile_v1($1)',[c])

export async function verify(db){
 const run=s=>db.exec(s)
 const check=(client=1,member=10,brand='vivo',channel='whatsapp')=>
   scalar(db,"public.crm_preference_check_v1($1,$2,$3,'campaign',$4)",[client,member,channel,brand])
 const state=async(brand,channel)=>(await profile(db)).states.find(s=>s.brand===brand&&s.channel===channel).state
 await run(fixture)
 await run(sql('install'))
 await run(identity())
 assert.equal(await profile(db),null)
 assert.equal(await check(),true)
 await run('reset role;'+sql('enable')+identity())
 const initial=await profile(db)
 const base={client:1,assignmentUpdatedAt:initial.assignmentUpdatedAt,lastChoice:0,
   request:id(100),brand:'vivo',channel:'whatsapp',purpose:'campaign',command:'withdraw',reference:null}
 assert.equal(initial.owner,id(1))
 assert.equal(initial.states.length,8)
 assert.ok(initial.states.every(s=>s.state==='default'))
 assert.equal(await profile(db,2),null)
 assert.equal(await check(2,20),false)
 assert.equal(await check(null),false)
 assert.equal(await check(1,10,'muerdeme'),false)
 assert.equal(await check(1,11),false)
 assert.deepEqual(await scalar(db,'public.crm_preference_list_v1(array[10,11,20,30,10,999])'),[10,30])
 await run(`reset role; update public.crm_play_members set workflow_status='unreachable' where id=10;
   update public.crm_play_members set advisor_id_snapshot='${id(1)}' where id=20;${identity()}`)
 assert.equal(await check(1,10),true)
 assert.equal(await check(2,20),false)
 await run(`reset role;update public.crm_play_members set decision_snapshot='{"manual_inclusion":true,"primary_advisor_id":"${id(2)}"}' where id=20;${identity()}`)
 assert.equal(await check(2,20),true)
 assert.equal(await profile(db,2),null)
 await run(`reset role;update public.clients set primary_advisor_id='${id(1)}' where id=2;
   update public.clients set primary_advisor_id='${id(2)}' where id=2;${identity()}`)
 assert.equal(await check(2,20),false)
 assert.equal(await scalar(db,'public.crm_preference_list_v1(array_fill(10,array[251]))'),null)
 for(const stmt of ['select * from app_private.crm_campaign_choice_v1','select * from app_private.crm_campaign_proof_v1',
   'select * from app_private.crm_campaign_state_v1(1,\'vivo\',\'call\')','delete from app_private.crm_preference_switch_v1']){
   await assert.rejects(db.query(stmt),{code:'42501'})
 }
 for(const delta of [{client:2},{client:null},{lastChoice:1},{lastChoice:null},{request:'bad'},{actor:id(2)},
   {request:'00000000-0000-0000-0000-000000000000'},
   {assignmentUpdatedAt:'2000-01-01T00:00:00Z'},{brand:'alien'},{purpose:'sales'},{command:'affirm',reference:id(99)}])
   assert.equal(await record(db,{...base,...delta}),null)
 // A profile mismatch for one offer is not an objection to future contact.
 await run(`reset role;
   insert into public.crm_plays values (2,'active',now()-interval '1 day',now()+interval '1 day');
   insert into public.crm_play_members(id,play_id,client_id,advisor_id_snapshot)
     values(13,2,1,'${id(1)}');
   insert into public.crm_play_no_apply_requests values(8,1,13,'${id(1)}','other','pending');
   ${identity()}`)
 assert.equal(await check(1,13),false)
 assert.equal(await check(1,10),true)
 assert.equal((await profile(db)).excluded,false)
 assert.equal(await state('vivo','whatsapp'),'default')
 assert.equal(await state('muerdeme','whatsapp'),'default')
 await run('reset role')
 const original=(await db.query('select * from public.crm_play_members where id in (10,11) order by id')).rows
 await run(identity())
 const first=await record(db,base)
 assert.equal(first.sequence,1)
 assert.deepEqual(await record(db,base),first)
 assert.equal(await record(db,{...base,channel:'call'}),null)
 assert.equal(await record(db,{...base,request:id(200)}),null)
 assert.equal(await check(),false)
 assert.equal(await check(1,10,'vivo','call'),true)
 assert.equal(await state('vivo','whatsapp'),'withdrawn')
 assert.equal(await state('muerdeme','whatsapp'),'default')
 const rating={...base,brand:'all',channel:'all',command:'exclude',request:id(101),lastChoice:1}
 assert.equal((await record(db,rating)).sequence,2)
 assert.equal((await profile(db)).excluded,true)
 assert.equal(await check(1,10,'vivo','call'),false)
 assert.equal((await record(db,{...rating,command:'resume',lastChoice:2,request:id(102)})).sequence,3)
 assert.equal((await profile(db)).excluded,false)
 assert.equal(await state('vivo','whatsapp'),'withdrawn')
 assert.equal(await check(1,10,'vivo','call'),false) // old campaign stays blocked
 await run(`reset role; update public.clients set primary_advisor_id='${id(2)}' where id=1;${identity()}`)
 assert.equal(await profile(db),null)
 await run(identity(2))
 assert.equal(await state('vivo','whatsapp'),'withdrawn')
 assert.deepEqual((await profile(db)).history,[])
 assert.equal(await check(1,10),false)
 await run('reset role')
 assert.deepEqual((await db.query('select * from public.crm_play_members where id in (10,11) order by id')).rows,original)
 assert.equal(original[1].benefit_status,'reserved')
 // Reconstruct the precise decision on a pre-existing card without leaking
 // another advisor's history or inferring an actual WhatsApp delivery.
 const cause=await db.query(`select e.command,e.channel,e.brand,e.seq::int as seq
   from public.crm_play_members m join app_private.crm_campaign_choice_v1 e on e.client_id=m.client_id
   where m.id=10 and e.recorded>=m.created_at and e.brand in ('all','vivo')
     and e.channel in ('all','whatsapp') and e.command in ('withdraw','exclude')
   order by e.seq limit 1`)
 assert.deepEqual(cause.rows,[{command:'withdraw',channel:'whatsapp',brand:'vivo',seq:1}])
 await run(`reset role; update public.clients set primary_advisor_id='${id(1)}' where id=1;${identity()}`)
 assert.equal(await record(db,{...rating,lastChoice:3,request:id(103)}),null)
 const proof={...base,assignmentUpdatedAt:(await profile(db)).assignmentUpdatedAt,
   command:'affirm',reference:id(500),request:id(104),lastChoice:3}
 assert.equal(await record(db,proof),null)
 await run(`reset role;insert into app_private.crm_campaign_proof_v1
  (reference,client_id,brand,channel,purpose,affirmative,source,version,verified_by,occurred,phone_binding)
  values ('${id(500)}',1,'vivo','whatsapp','campaign',true,'message','1','${id(3)}',clock_timestamp(),
    sha256(convert_to('${id(500)}:synthetic','UTF8')));${identity()}`)
 assert.equal(await record(db,{...proof,brand:'muerdeme'}),null)
 assert.equal((await record(db,proof)).sequence,4)
 assert.equal(await state('vivo','whatsapp'),'allowed')
 assert.equal(await check(),false)
 await run(`reset role;insert into public.crm_play_members(id,play_id,client_id,advisor_id_snapshot)
 values(12,1,1,'${id(1)}');${identity()}`)
 assert.equal(await check(1,12),true)
 await run("reset role; update app_private.crm_campaign_proof_v1 set revoked_at=clock_timestamp();"+identity())
 assert.equal(await check(1,12),false)
 assert.equal(await state('vivo','whatsapp'),'review')
 await run(`reset role; insert into public.crm_play_no_apply_requests values(1,1,10,'${id(1)}','do_not_contact','rejected');${identity()}`)
 assert.equal(await state('muerdeme','call'),'review')
 await run('reset role;'+sql('disable')+identity())
 assert.equal(await profile(db),null)
 assert.equal(await record(db,{...proof,command:'withdraw',lastChoice:4,request:id(105),reference:null}),null)
 assert.equal(await check(1,12),false)
 await run('reset role')
 assert.equal(await scalar(db,"(select benefit_status from public.crm_play_members where id=11)"),'reserved')
 assert.equal(await scalar(db,"(select count(*)::int from app_private.crm_campaign_choice_v1)"),4)
 assert.equal(await scalar(db,"(select enabled from app_private.crm_preference_switch_v1)"),false)
 await run(sql('enable')+identity(3))
 assert.equal(await profile(db),null)
 await run(`reset role; update public.profiles set is_active=false where id='${id(1)}'; ${identity()}`)
 assert.equal(await profile(db),null)
 assert.equal(await check(3,30),false)
 await run(`reset role; update public.profiles set is_active=true where id='${id(1)}'; ${identity()}`)
 return {...base,client:3,assignmentUpdatedAt:(await profile(db,3)).assignmentUpdatedAt,request:id(106)}
}
