import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {setupActivation,asRole,group} from './b6-activation-fixture.mjs';
import {setupMenu,scalar,user} from './b6-menu-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {installFinance,installRefund} from './b6-public-menu-finance-fixture.mjs';
import {queryDraft} from './b5-sql-fixture.mjs';
import {preview} from './b3-filtros-fixture.mjs';
import {bindDraftTerms} from '../../src/lib/crm/play-group-terms.ts';
import {prepareDistribution} from '../../src/lib/crm/play-group-plan.ts';
import {decodeOrderMenuGraph} from '../../src/lib/brands/order-menu.ts';

// Merge the two reduced schemas in a fresh synthetic lab only. Preserve the
// menu profiles, JWT actor stub, RLS, certified catalog, stock and orders.
// Every B5 and B6 function, including activation, is loaded unchanged.
export async function setupPublicMenu(db){
  if(!(db instanceof PGlite)){
    assert.equal(await scalar(db,`select current_setting('vivo.synthetic_lab',true)='groups-b6'
      and current_database()='groups_b6' and inet_server_addr()='127.0.0.1'::inet
      and current_user='vivo_synthetic_admin' and current_setting('server_version_num')::int=170012
      and to_regclass('public.orders') is null as v`),true,'Requires empty dedicated PostgreSQL 17 lab');
  }
  const {root}=await setupMenu(db);
  const actor=n=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[user(n)]);
  await actor(1);
  await db.exec(`
    set timezone='America/Caracas';
    -- New orders must use their own creation time. The standalone menu sample
    -- fixes this field at 17:00, which predates any later recovery decision.
    alter table orders alter column created_at set default now();
    grant usage on schema app_private to service_role,authenticated;
    alter table profiles add column full_name text;
    insert into profiles(id,is_active) values('${user(6)}',true);
    insert into user_roles(user_id,role) values('${user(6)}','counter');
    update profiles set full_name='Perfil '||right(id::text,1);
    alter table clients add column phone text;
    insert into clients(id,full_name,primary_advisor_id,advisor_assignment_updated_at)
      select n,'Prueba '||n,'${user(2)}','2026-12-01 12:00-04' from generate_series(101,300)n;
    create domain public.currency_code as text;
    create function public.get_active_exchange_rate() returns numeric language sql as $$select 884.75::numeric$$;
  `);
  let merged=false;
  await setupActivation({exec:async sql=>{
    if(!merged){
      const schema=sql.indexOf('create function auth.jwt()');
      const metrics=sql.indexOf('create function app_private.crm_offer_rest_bounds_v1');
      const triggers=sql.indexOf('create function app_private.test_assignment()');
      assert.ok(schema>0 && metrics>schema && triggers>metrics);
      const crm=sql.slice(schema,sql.indexOf('create function auth.uid()'))
        .replace(/create table public\.orders\([^;]+;/,'')
        .replace(/create table public\.order_items\([^;]+;/,'');
      const sources=sql.slice(metrics,sql.indexOf('alter table public.clients add column advisor_assignment_updated_at'));
      merged=true;
      return db.exec(crm+sources+sql.slice(triggers));
    }
    return db.exec(sql);
  }});
  for(const name of ['menu','recheck','reserve','writer-credit','recovery','recovery-admin','order-preview'])
    await db.exec(reservationSql(name));
  await installMenuWriters(db);
  const schema=readFileSync(new URL('../../supabase/migrations/20260324215850_initial_schema.sql',import.meta.url),'utf8');
  const start=schema.indexOf('create policy "orders_insert_policy"');
  assert.ok(start>0);
  await db.exec(schema.slice(start,schema.indexOf(';',start)+1));
  // The menu test's client_read is older than the SELECT policy verified
  // in b6-guards.test.mjs on 31 Dec. Use the same expression in this lab.
  await db.exec(`drop policy client_read on clients;
    create policy clients_select_authenticated on clients for select to authenticated using(true);`);
  if(db instanceof PGlite){
    await installFinance(db);
    await installRefund(db);
  }
  await actor(1);
  const catalog={
    search:page=>scalar(db,"select public.muerdeme_order_menu_search_v1('','burger',$1) v",[page]),
    graph:async id=>decodeOrderMenuGraph(await scalar(db,'select public.muerdeme_order_menu_graph_v1($1) v',[id])),
  };
  const groups=['A','B'].map(arm=>({...group(arm,'benefit',25),benefits:[],
    menuOffer:{arm,weekStartsOn:'2027-01-07',burgers:[]}}));
  groups.push(group('C','contact',25),group('D','control',25));
  const plan=await bindDraftTerms({mode:'percent',swaps:[],groups},catalog,false);
  assert.deepEqual(await bindDraftTerms(plan,catalog,true),plan);
  const save=(plannedBudgetUsd=200)=>asRole(db,'service_role',async()=>{
    const cut=await queryDraft(db,{...preview,starts_at:'2027-01-06T04:00:00Z',ends_at:'2027-01-11T04:00:00Z',
      rules_snapshot:{...preview.rules_snapshot,excluded_client_ids:[1,2]},
      definition:{...preview.definition,brand:'muerdeme',plannedBudgetUsd,startsOn:'2027-01-06',endsOn:'2027-01-10',
        evaluationWindowDays:90,benefitSelectionMode:'single',purchaseRequirementMode:'none',benefitStackPolicy:'one_per_order'}});
    const d=await queryDraft(db,{op:'save',id:cut.id,version:cut.version,plan,excluded:[],...prepareDistribution(cut,[],plan)});
    assert.equal(d.assignments.length,200);
    return d;
  });
  return {actor,root,save,plan};
}
