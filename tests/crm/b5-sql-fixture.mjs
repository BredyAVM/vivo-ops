import { readFileSync,readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { prepareDistribution } from '../../src/lib/crm/play-group-plan.ts';

const sql = file => readFileSync(new URL('../../docs/grupos-jugadas/'+file+'.sql',import.meta.url),'utf8');
const migrations = new URL('../../supabase/migrations/',import.meta.url);
const read = prefix => readFileSync(new URL(readdirSync(migrations).find(name=>name.startsWith(prefix)),migrations),'utf8').replaceAll('\r','');
// Reconstruct only the installed candidate routine and its two surgical edits.
// No complete historical migration runs in the synthetic cluster.
const gift = read('20261210135737').split('execute replace(definition,anchor,$body$')[1].split('$body$ || anchor')[0];
const canonical = read('20261012165813').match(/create or replace function app_private\.crm_revision_candidates_v1[\s\S]*?\$function\$;/)[0]
  .replace('play_row.starts_at,play_row.rules_snapshot)','play_row.starts_at,rules)')
  .replace('and not app_private.crm_had_excluded_offer_v1',gift+'and not app_private.crm_had_excluded_offer_v1');
const overlap = read('20260908194907').match(/create or replace function app_private\.crm_play_has_overlap_conflict_v1[\s\S]*?\$\$;/)[0];
const uid = n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const preview = {op:'preview', definition:{name:'Prueba',kind:'custom',brand:'vivo',benefits:[]},
  rules_snapshot:{included_advisor_ids:[uid(2),uid(3)],excluded_client_ids:[6],min_purchase_count:1,exclude_previous_month_gifts:true},
  starts_at:'2027-01-01T04:00:00Z',ends_at:'2027-02-01T04:00:00Z',metric_window:6,
  overlap_policy:'exclusive',compatible_play_ids:[]};
const actorId=uid(1);
export const fixture = `
create role anon; create role authenticated; create role service_role;
create schema app_private;
create schema auth;
grant usage on schema app_private to service_role,authenticated;
alter default privileges in schema app_private grant all on tables to authenticated,anon,service_role;
create table profiles(id uuid primary key,full_name text,is_active boolean);
insert into profiles select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Perfil '||n,n<>5 from generate_series(1,7)n;
create table user_roles(user_id uuid,role text);
insert into user_roles select id,case right(id::text,1) when '2' then 'advisor' when '3' then 'advisor'
  when '4' then 'master' when '6' then 'counter' else 'admin' end from profiles;
create table clients (id bigint primary key,full_name text,primary_advisor_id uuid,is_active boolean);
insert into clients select n,'Prueba '||n,case when n=8 then '${uid(4)}' when n%2=0 then '${uid(2)}' else '${uid(3)}' end::uuid,n<>9 from generate_series(1,115)n;
create table crm_plays(id bigint primary key, starts_at timestamptz, ends_at timestamptz, status text,overlap_policy text,metric_window int,rules_snapshot jsonb);
insert into crm_plays values(7,'2027-01-01','2027-01-20','active','selected_compatible',6,'{}'),(8,'2027-01-01','2027-01-21','active','exclusive',6,'{}');
create table crm_play_members(play_id bigint, client_id bigint,workflow_status text);
insert into crm_play_members values(7,1,'pending'),(7,2,'removed');
create table crm_play_compatibilities(play_id_low bigint,play_id_high bigint);
create table crm_play_benefits(play_id bigint);
insert into crm_play_benefits values(8);
create function auth.uid() returns uuid language sql as $$select '${actorId}'::uuid$$;
create function public.is_master_or_admin() returns boolean language sql as $$select true$$;
create function app_private.crm_offer_rest_bounds_v1(jsonb,timestamptz) returns boolean language sql as $$select true$$;
create function app_private.crm_had_excluded_offer_v1(bigint,timestamptz,jsonb) returns boolean language sql as $$select $1=4$$;
create function app_private.crm_received_gift_last_month_v1(bigint,timestamptz) returns boolean language sql as $$select $1=5$$;
create function app_private.crm_purchased_product_ids_v1(jsonb) returns bigint[] language sql as $$select '{}'::bigint[]$$;
create function app_private.crm_clients_with_products_v1(jsonb,timestamptz) returns table(client_id bigint,matched_product_ids bigint[]) language sql as $$select 2::bigint,'{1}'::bigint[]$$;
create function public.crm_client_metrics_v1(integer,timestamptz) returns table(client_id bigint,
 first_purchase_on date,last_purchase_on date,purchase_count bigint,net_revenue_usd numeric,average_ticket_usd numeric,
 cadence_days numeric,cadence_window_used int,last_advisor_id uuid,last_advisor_name_snapshot text,last_gift_on date,
 days_since_last_purchase int,used_pickup boolean,used_delivery boolean) language sql as $$
 select id,'2026-11-01'::date,'2026-12-10'::date,1+id%3,25::numeric,10::numeric,2::numeric,6,primary_advisor_id,
 'Prueba',null::date,20,id%2=0,id%2<>0 from public.clients$$;
${overlap}
${canonical}
`;

export const queryDraft = (db,payload) => db.query('select public.crm_play_group_draft_v1($1::jsonb) as result',[JSON.stringify({actorId,...payload})]).then(x=>x.rows[0].result);
export async function verify(db) {
  const rpc = req=>queryDraft(db,req);
  const exec = s=>db.exec(s);
  const one = s=>db.query(s).then(r=>r.rows[0]);
  await exec(fixture);
  const preflight=await one(sql('preflight'));
  assert.ok(preflight.matches_sources && preflight.service_schema && preflight.has_dependencies && preflight.unused_names);
  assert.equal(preflight.vivo_metrics,false); // intentionally synthetic replacement
  await exec(sql('install').replace('commit;','rollback;'));
  assert.equal((await one("select to_regclass('app_private.crm_group_cuts_v1') as cuts")).cuts,null);
  await exec(sql('install'));
  assert.deepEqual(await one(sql('postcheck')),{private_rls:true,no_direct_grants:true,api_restricted:true,enabled:false});
  await assert.rejects(exec(sql('install')), /B5:/);
  await exec('rollback');
  await exec('set role service_role');
  await assert.rejects(rpc({op:'list'}),/inactivo/);
  await exec('reset role');
  await exec(sql('enable'));
  for(const role of ['anon','authenticated','service_role']) {
    await exec('set role '+role);
    for(const tn of ['switch','cuts','history']) await assert.rejects(db.query('select * from app_private.crm_group_'+tn+'_v1'),{code:'42501'});
    if(role!=='service_role') {
      await assert.rejects(rpc({op:'list'}),{code:'42501'});
      await assert.rejects(db.query("select app_private.crm_play_group_draft_v1('{}')"),{code:'42501'});
    }
    await exec('reset role');
  }
  const reference=(await db.query('select app_private.crm_revision_candidates_v1(8,$1) as audience',[JSON.stringify(preview.rules_snapshot)])).rows[0].audience;
  await exec('set role service_role');
  for(const n of [2,4,5,6]) await assert.rejects(rpc({...preview,actorId:uid(n)}),{code:'42501'});
  await assert.rejects(rpc({...preview,definition:{...preview.definition,kind:'anniversary'}}),/filtros/);
  const cut=await rpc(preview);
  const {id,seed}=cut;
  assert.equal(cut.version,1);
  assert.deepEqual(cut.audience.map(m=>m.clientId), reference.map(m=>m.client_id));
  assert.equal(cut.audience.length,109);
  assert.deepEqual(await rpc({op:'list'}),[{id,name:'Prueba',version:1}]);
  assert.deepEqual(await rpc({op:'get',id}),cut);
  await assert.rejects(rpc({op:'get',id,actorId:uid(4)}),{code:'42501'});
  const excluded=[2,3];
  const groups=['control','contact','contact'].map((kind,i)=>({id:'g'+i,kind,name:'Grupo '+i,value:[10,45,45][i],message:i?'Mensaje '+i:'',benefits:[]}));
  const plan={mode:'percent',groups,swaps:[]};
  const {original}=prepareDistribution(cut,excluded,plan);
  plan.swaps.push({left:original[0].clientId,right:original.find(o=>o.groupId!==original[0].groupId).clientId,reason:'Revisión'});
  const {assignments}=prepareDistribution(cut,excluded,plan);
  const save={op:'save',id,version:1,excluded,plan,original,assignments};
  await assert.rejects(rpc({...save,excluded:[999]}),/Exclusión/);
  await assert.rejects(rpc({...save,assignments:original}),/intercambios/);
  await assert.rejects(rpc({...save,assignments:assignments.slice(1)}),/elegible/);
  await assert.rejects(rpc({...save,original:[...original.slice(1),original[1]]}),/elegible/);
  await assert.rejects(rpc({...save,plan:{...plan,mode:'count'}}),/cuotas/);
  const saved=await rpc(save);
  assert.deepEqual(saved.assignments,assignments);
  assert.deepEqual(saved.original,original);
  assert.deepEqual(await rpc({op:'get',id}),saved);
  await assert.rejects(rpc(save),{code:'40001'});
  const smaller=await rpc({...preview,id,version:2,rules_snapshot:{...preview.rules_snapshot,fulfillment:'pickup'}});
  assert.equal(smaller.seed,seed);
  assert.deepEqual(smaller.excluded,[2]);
  assert.equal(smaller.plan,null);
  await rpc({op:'save',id,version:3,plan:null,excluded:[2]});
  const refreshed=await rpc({...preview,id,version:4,overlap_policy:'selected_compatible',compatible_play_ids:[7]});
  assert.equal(refreshed.seed,seed);
  assert.deepEqual(refreshed.excluded,[2,3]);
  assert.ok(refreshed.audience.some(a=>a.clientId===1));
  const allControl={mode:'count',groups:[{...groups[0],value:108}],swaps:[]};
  const held=await rpc({op:'save',id,version:5,excluded,plan:allControl,...prepareDistribution(refreshed,excluded,allControl)});
  assert.equal(held.assignments.length,108);
  const md=await rpc({...preview,definition:{...preview.definition,brand:'muerdeme'}});
  const mixed={mode:'percent',swaps:[],groups:['benefit','benefit','contact','control'].map((kind,i)=>({
    id:'abcd'[i],kind,name:'Grupo '+i,value:25,message:i===3?'':'Mensaje '+i,
    benefits:i<2?[{productId:i+1,quantity:1,unitBenefitValueUsd:4,unitAdvisorCostUsd:1,unitCompanyCostUsd:3,upgradeProductIds:[]}]:[]
  }))};
  const mdDraft=await rpc({op:'save',id:md.id,version:1,excluded:[],plan:mixed,...prepareDistribution(md,[],mixed)});
  assert.deepEqual(mdDraft.plan,mixed);
  assert.deepEqual(mixed.groups.map(g=>mdDraft.assignments.filter(a=>a.groupId===g.id).length),[28,27,27,27]);
  const contact={mode:'percent',swaps:[],groups:[{...groups[1],value:100}]};
  const hello=await rpc({op:'save',id:md.id,version:2,excluded:[],plan:contact,...prepareDistribution(md,[],contact)});
  assert.ok(hello.assignments.every(a=>a.groupId===groups[1].id));
  await exec('reset role');
  assert.deepEqual(await one("select (select count(*)::int from crm_plays) as plays,(select count(*)::int from crm_play_members) as members,(select count(*)::int from crm_play_benefits) as benefits,(select count(*)::int from app_private.crm_group_history_v1) as versions,(select count(*)::int from app_private.crm_group_cuts_v1) as cuts"),{plays:2,members:2,benefits:1,versions:9,cuts:4});
  assert.equal((await one("select bool_and(not (audience->0 ? 'clientName')) clean from app_private.crm_group_cuts_v1")).clean,true);
  await exec(sql('disable'));
  await assert.rejects(rpc({op:'get',id}),{code:'42501'});
  await exec(sql('enable'));
  assert.deepEqual(await rpc({op:'get',id}),held);
  return {op:'save',id,version:6,plan:null,excluded};
}
