import {readFileSync,readdirSync} from 'node:fs';
import {fixture,queryDraft} from './b5-sql-fixture.mjs';
import {stateFixture,initialChoices,preview} from './b3-filtros-fixture.mjs';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r','');
const docs=path=>read('docs/'+path+'.sql');
const files=readdirSync(new URL('../../supabase/migrations/',import.meta.url));
const migration=prefix=>read('supabase/migrations/'+files.find(n=>n.startsWith(prefix)));
function part(prefix,from,to) {
  const s=migration(prefix), i=s.toLowerCase().indexOf(from), j=s.indexOf(to,i);
  if(i<0||j<0)throw Error('Missing fixture fragment '+from);
  return s.slice(i,j);
}
function routine(prefix,name,delimiter='$$;'){
  return part(prefix,'create or replace function '+name+'(',delimiter)+delimiter;
}
const historical='20260822153453', edits='20261012165813', foundation='20260908194907', economics='20260827193000';
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
export const identity=n=>"create or replace function auth.uid() returns uuid language sql as $$select '"+uid(n)+"'::uuid$$;";
// Test only. Preserve identity columns, NOT NULL on the original gift anchor,
// FK, unique keys, frozen snapshots, product economics and native status guards.
// Synthetic client metrics, product data, exchange rate, role relation and history.
// No replay of data fixes, notifications, background jobs or complete migrations.
const schema=`
create type public.currency_code as enum ('VES','USD');
create table public.products(id bigint primary key,name text,sku text,type text,is_active boolean,
 inventory_group text,extra_fields jsonb,base_price_usd numeric,source_price_currency public.currency_code,source_price_amount numeric);
insert into public.products values
 (1,'Producto ficticio','TEST-1','product',true,'main','{"commercial_brand":"vivo"}',4,'USD',4),
 (2,'Alternativa ficticia','TEST-2','product',true,'main','{"commercial_brand":"vivo"}',4,'USD',4);
create function public.get_active_exchange_rate() returns numeric language sql as $$select 10::numeric$$;
create function auth.jwt() returns jsonb language sql as $$select '{"role":"authenticated"}'::jsonb$$;
${part(historical,'create table public.crm_plays (','create table public.crm_play_redemptions (')}
${part('20260826183026','create table public.crm_play_benefits (','insert into public.crm_play_benefits')}
${part('20260826185515','alter table public.crm_plays','update public.crm_play_benefits option_row')}
${part(economics,'alter table public.crm_plays','update public.crm_play_benefits option_row')}
${part(economics,'alter table public.crm_play_benefits\n  add constraint crm_play_benefits_economics','create table public.crm_play_member_benefit_selections (')}
${part(foundation,'alter table public.crm_plays','-- Existing confirmed plays')}
${part(foundation,'alter table public.crm_plays\n  add constraint crm_plays_pricing_snapshot_check','create index crm_plays_copied_from_play_id_idx')}
${part(foundation,'alter table public.crm_play_benefits','alter table public.crm_play_compatibilities enable')}
${part('20260908195847','create table public.crm_play_benefit_upgrades (','create index crm_play_benefit_upgrades_play_id_idx')}
alter table public.crm_plays add column benefit_recurrence_mode text default 'once',
 add column benefit_fulfillment text default 'any',add column greeting_template text;
alter table public.crm_play_members drop constraint crm_play_members_workflow_status_check,
 add column workflow_closed_at timestamptz,add column last_note text,add column last_event_at timestamptz,
 add column responded_at timestamptz,add column accepted_at timestamptz,add column converted_at timestamptz,
 add column last_contact_at timestamptz,add column next_follow_up_at timestamptz,add column play_launched_at timestamptz,
 add column contact_attempt_count int default 0,add column last_contact_channel text;
create table app_private.crm_outreach_undo(member_id bigint primary key,actor_id uuid,kind text,previous_values jsonb,recorded_at timestamptz,token uuid default gen_random_uuid());
create table public.crm_play_member_events(id bigserial,play_member_id bigint,event_type text,from_status text,to_status text,channel text,
 note text,follow_up_at timestamptz,actor_user_id uuid,created_at timestamptz);
create table public.crm_play_redemptions(id bigserial,play_member_id bigint,status text,order_id bigint,
 play_benefit_upgrade_id bigint,reserved_by_user_id uuid,play_benefit_id bigint,product_id bigint);
create table public.orders(id bigint primary key,source text,client_id bigint,attributed_advisor_id uuid);
create table public.order_items(crm_play_member_id bigint);
create table public.crm_play_amendments(play_id bigint,amendment_type text,client_id bigint,advisor_id_snapshot uuid,
 previous_values jsonb,new_values jsonb,reason text,created_by_user_id uuid,created_at timestamptz);
create function app_private.crm_refresh_published_play_summary_v1(bigint) returns void language sql as $$select null::void$$;
${routine(edits,'app_private.crm_play_guard_v1','$function$;')}
${routine(edits,'app_private.crm_play_member_guard_v1','$function$;')}
create trigger crm_plays_guard before update on public.crm_plays for each row execute function app_private.crm_play_guard_v1();
create trigger crm_play_members_guard before insert or update or delete on public.crm_play_members for each row execute function app_private.crm_play_member_guard_v1();
${routine(economics,'public.crm_refresh_play_preview_summary_v1')}
${routine(edits,'public.crm_confirm_play_v1','$function$;')}
${routine('20260911150336','public.crm_rebuild_play_members_v1')}
${routine('20260909152336','public.crm_search_manual_play_clients_v1')}
${routine('20260909152336','public.crm_add_manual_play_member_v1')}
${routine(edits,'public.crm_revise_play_audience_v1')}
${routine('20260910135830','public.crm_record_play_member_action_v1')}
${routine('20261215173003','public.crm_record_play_member_action_v3')}
`;
export async function setupActivation(db,extensions=['bridge','benefits','benefits-guards','privacy'],strictPg=true){
  await db.exec(fixture.slice(0,fixture.indexOf('create table crm_plays('))+schema+
    fixture.slice(fixture.indexOf('create function auth.uid()'))+
    stateFixture.slice(0,stateFixture.indexOf('alter table public.crm_play_members'))+
    stateFixture.slice(stateFixture.indexOf('create table public.crm_play_no_apply_requests')));
  // Preserve the historical B3 no-apply example (member 52) without reusing its id.
  await db.exec('alter table public.crm_play_members alter column id restart with 1001');
  for(const name of ['grupos-jugadas/install','grupos-jugadas/enable','preferencias/install',
    'preferencias-filtros/install','preferencias-filtros/legacy','preferencias/enable','tareas-diarias/install'])
    await db.exec(docs(name));
  const guards=docs('gestion-b4/guards');
  // By default require the actual B4 fingerprints and both legacy guards.
  await db.exec(docs('gestion-b4/base')+docs('gestion-b4/work')+docs('gestion-b4/plan')+
    docs('gestion-b4/statistics')+(strictPg?guards:guards.slice(0,guards.indexOf('do $guard$'))+'commit;'));
  await db.exec(initialChoices+'insert into app_private.daily_tasks_enabled_v1 values(true); insert into app_private.crm_b4_switch_v1 values(true);');
  for(const name of ['review','handoff','activate',...extensions])await db.exec(docs('grupos-tareas/'+name));
}
export async function asRole(db,role,fn){
  await db.exec('set role '+role);
  try{return await fn();}finally{await db.exec('reset role').catch(e=>{if(e.code!=='25P02') throw e;});}
}
export const group=(id,kind,value,productId=1)=>({id,name:id,kind,value,
  message:kind==='control'?'':kind==='contact'?'Hola [nombre]':'Hola [nombre], {beneficio}',
  benefits:kind==='benefit'?[{productId,quantity:1,unitBenefitValueUsd:4,unitAdvisorCostUsd:1,unitCompanyCostUsd:3,upgradeProductIds:[]}]:[]});
export async function draft(db,groups,brand='vivo',extra={}){
  return asRole(db,'service_role',async()=>{
    const dates=(await db.query("select date_trunc('month',now() at time zone 'America/Caracas')::date::text first")).rows[0];
    const starts_at=dates.first+'T04:00:00Z',ends_at=new Date(Date.parse(starts_at)+60*86400000).toISOString();
    const cut=await queryDraft(db,{...preview,starts_at,ends_at,definition:{...preview.definition,brand,
      evaluationWindowDays:90,benefitSelectionMode:'single',purchaseRequirementMode:'none',benefitStackPolicy:'one_per_order',...extra}});
    const plan={mode:'percent',groups,swaps:[]};
    return queryDraft(db,{op:'save',id:cut.id,version:cut.version,plan,excluded:[],...prepareDistribution(cut,[],plan)});
  });
}
export async function activate(db,d,{max=500,follow=true,preview=false,day=null,role='authenticated'}={}){
  return asRole(db,role,async()=>(await db.query(`select public.crm_b6_activate_v1($1,$2,
    coalesce($3::date,(now() at time zone 'America/Caracas')::date),$4,$5,$6) result`,
    [d.id,d.version,day,max,follow,preview])).rows[0].result);
}
