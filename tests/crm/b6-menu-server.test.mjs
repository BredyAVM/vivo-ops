import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {menuDocument} from '../brands/menu-fixtures.ts';
import {stocks,stockRecipes} from '../brands/inventory-menu-fixtures.ts';
import {decodeOrderMenuGraph,defaultMenuOrderSelection,menuQuoteDetailLines,quoteMenuOrder} from '../../src/lib/brands/order-menu.ts';
import {bindDraftTerms} from '../../src/lib/crm/play-group-terms.ts';
import {reviewMuerdemeGroupQuote} from '../../src/lib/crm/group-menu-quote.ts';

const read=name=>readFileSync(new URL('../../'+name+'.sql',import.meta.url),'utf8').replaceAll('\r','');
const migration=name=>read('supabase/migrations/'+name);
const sample=name=>read('tests/brands/fixtures/'+name);
const file=name=>read('docs/grupos-tareas/'+name);
const user=n=>'00000000-0000-4000-8000-00000000000'+n;
const scalar=async(db,query,args=[])=>(await db.query(query,args)).rows[0].v;

async function setupMenu(db) {
  for(const f of ['foundation-schema','inventory-menu-schema']) await db.exec(sample(f));
  for(const f of ['20261028185749_commercial_brand_foundation_v1','20261028193056_muerdeme_menu_drafts_v1',
    '20261029154907_muerdeme_order_configurator_v1']) await db.exec(migration(f));
  for(const item of stocks)await db.query('insert into inventory_items(id,name,unit_name,current_stock_units)values($1,$2,$3,$4)',
    [item.id,item.name,item.unitName,item.currentStock]);
  await db.exec(sample('inventory-diagnostics-baseline'));
  await db.exec(migration('20261029163705_muerdeme_kitchen_inventory_v1'));
  const drink=migration('20261030145549_muerdeme_shared_vivo_drinks_v1');
  const start=drink.indexOf('create function app_private.muerdeme_vivo_drink_entry_v1');
  const tasting=migration('20261202173510_muerdeme_tasting_campaign_v1');
  const has=tasting.indexOf('create or replace function app_private.muerdeme_order_has_burger_v1');
  assert.ok(start>0 && has>0);
  await db.exec(`
    alter table products add column inventory_group text default 'other';
    insert into products(id,name,sku,inventory_group,source_price_amount,source_price_currency,inventory_enabled)
    values(222,'Bombita de ensayo','COKE355ML','beverages',1.25,'USD',true);
    insert into inventory_items(id,name,unit_name,current_stock_units) values(115,'Bombita','botella',50);
    insert into product_inventory_links values(222,115,1,1);
    ${drink.slice(start,drink.indexOf('$f$;',start)+4)}
    ${tasting.slice(has,tasting.indexOf('$$;',has)+3)}
    alter table clients add column is_active boolean default true;
    alter table orders add column source text default 'advisor';
    insert into clients(id,full_name,primary_advisor_id) values (2,'Prueba 2','${user(2)}');
    insert into orders(id,client_id) values (20,1),(30,2);
    insert into order_items(id,order_id,product_id,qty,pricing_origin_amount,line_total_usd)
      values(12,20,222,1,1.25,1.25),(13,20,222,1,1.25,1.25),(14,30,222,1,1.25,1.25),(15,20,1,1,14,14);
    select set_config('request.jwt.claim.sub','${user(1)}',false);
    set role authenticated;
  `);
  const save=async doc=>(await scalar(db,'select public.admin_muerdeme_menu_save_v1(null,0,$1,$2) v',[doc,randomUUID()])).entryId;
  const fries=await save(menuDocument('fries','Papas',2));
  const doc=menuDocument('burger','Oklahoma',5.49);
  doc.variants=['single','double','single_fries','double_fries'].map(key=>{
    const double=key.startsWith('double'),side=key.endsWith('_fries');
    return {key,label:key,priceUsd:(549+(double?200:0)+(side?100:0))/100,burger:{...doc.variants[0].burger,
      pattyCount:double?2:1,includedFries:side?{entryId:fries,variantKey:'standard',quantity:1}:null}};
  });
  const id=await save(doc);
  for(const name of ['Big Tasty','Cheeseburger','Muérdeme']) await save({...doc,name});
  const graph=decodeOrderMenuGraph(await scalar(db,'select public.muerdeme_order_menu_graph_v1($1) v',[id]));
  const root=graph.entries.find(e=>e.entryId===id);
  for (const r of stockRecipes(graph))await db.query('select public.admin_muerdeme_inventory_recipe_save_v1($1,$2,1,0,$3,$4)',
    [r.entryId,r.variantKey,r.document,randomUUID()]);
  await db.exec(`reset role; update app_private.commercial_brands set sales_enabled=true where code='muerdeme';
    select set_config('request.jwt.claim.sub','${user(2)}',false); set role authenticated;`);
  const insert=async(line,order,key)=>{
    const q=quoteMenuOrder(graph,defaultMenuOrderSelection(root,key));
    await db.query('insert into order_items(id,order_id,product_id,qty,notes,pricing_origin_amount) values($1,$2,$3,1,$4,$5)',
      [line,order,q.productId,menuQuoteDetailLines(q).join('\n'),q.unitUsd]);
    return scalar(db,'select id v from app_private.muerdeme_inventory_certificates where order_item_id=$1',[line]);
  };
  const a=await insert(101,20,'double'),b=await insert(102,20,'double_fries'),foreign=await insert(103,30,'single');
  await db.exec('reset role');
  return {root,a,b,foreign,graph};
}

async function setupAssignment(db,root) {
  // Deliberately synthesize a closed group because the real B6 launch is still blocked.
  // The original work queue, menu resolver, quote, inventory and certificate triggers run.
  const queue=file('handoff');
  await db.exec(`
    create table app_private.crm_b6_switch_v1(enabled boolean);
    insert into app_private.crm_b6_switch_v1 values(true);
    create table app_private.crm_b6_play_v1(play_id bigint,draft uuid,group_key text,brand text,kind text);
    create table app_private.crm_b6_batch_v1(draft uuid,revision int,first_day date,per_day int);
    create table app_private.crm_group_history_v1(id uuid,version int,cut_id uuid,op text,plan jsonb,assignments jsonb);
    create table app_private.crm_group_cuts_v1(cut_id uuid,source jsonb,audience jsonb);
    create table crm_plays(id bigint,status text,rules_snapshot jsonb,starts_at timestamptz,ends_at timestamptz);
    create table crm_play_members(id bigint,play_id bigint,client_id bigint,advisor_id_snapshot uuid,workflow_status text,benefit_status text);
    create table crm_play_redemptions(play_member_id bigint,status text);
    insert into app_private.crm_b6_play_v1 values (42,'${user(1)}','group8','muerdeme','benefit');
    insert into app_private.crm_b6_batch_v1 values('${user(1)}',2,'2027-01-06',10);
    insert into app_private.crm_group_cuts_v1 values('${user(1)}',
      '{"definition":{"brand":"muerdeme"},"starts_at":"2027-01-06T04:00:00Z","ends_at":"2027-01-11T04:00:00Z"}',
      '[{"clientId":1,"advisorId":"${user(2)}"}]');
    insert into crm_plays values (42,'active','{"b6":true,"b6_brand":"muerdeme","b6_contact_only":false}',
      '2027-01-06T04:00:00Z','2027-01-11T04:00:00Z');
    insert into crm_play_members values (41,42,1,'${user(2)}','pending','available');
    ${queue.slice(queue.indexOf('create function app_private.crm_b6_queue_v1'),queue.indexOf('commit;'))}
    select set_config('test.local_time','2027-01-07T17:00:00-04:00',false);
  `);
  const catalog={
    search:page=>scalar(db,"select public.muerdeme_order_menu_search_v1('','burger',$1) v",[page]),
    graph:async id=>decodeOrderMenuGraph(await scalar(db,'select public.muerdeme_order_menu_graph_v1($1) v',[id])),
  };
  const plan=await bindDraftTerms({groups:[{id:'group8',kind:'benefit',benefits:[],menuOffer:{arm:'A',weekStartsOn:'2027-01-07',burgers:[]}}]},catalog,false);
  assert.equal(plan.groups[0].menuOffer.burgers.length,4);
  assert.ok(plan.groups[0].menuOffer.burgers.some(v=>v.entryId===root.entryId));
  await db.query(`insert into app_private.crm_group_history_v1 values($1,2,$1,'save',$2,'[{"clientId":1,"groupId":"group8"}]')`,[user(1),plan]);
  // Verify the exact production candidate compiles, then substitute only the clock in memory.
  const source=file('menu');
  await db.exec(source);
  await db.exec(source.replace('create function app_private.crm_b6_menu_quote_v1','create or replace function app_private.crm_b6_menu_quote_v1')
    .replace('at_time timestamptz:=clock_timestamp()', "at_time timestamptz:=current_setting('test.local_time')::timestamptz"));
  await db.exec(file('recheck'));
  return plan.groups[0];
}

test('B6 · el servidor resuelve la modalidad congelada y el certificado nativo de Muérdeme',async t=>{
  const db=new PGlite();
  try {
    const {root,a,b,foreign,graph}=await setupMenu(db);
    const group=await setupAssignment(db,root);
    const locked=(cert,bottle=null)=>scalar(db,'select app_private.crm_b6_recheck_order_v1(20,41,$1,$2) v',[cert,bottle]);
    assert.equal((await locked(a)).differenceUsd,2);
    const quote=(cert=a,bottle=null,order=20)=>scalar(db,'select app_private.crm_b6_menu_quote_v1(41,$1,$2,$3) v',[order,cert,bottle]);
    const configureB="update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','\"B\"')";
    const scenario=async (sql,fn)=>{
      await db.exec('begin;'+sql);
      try { await fn(); } finally {await db.exec('rollback');}
    };
    await t.test('A · misma revisión y sabor. Un pedido previo solo VIVO no excluye',async()=>{
      const q=await quote();
      assert.deepEqual([q.arm,q.burgerPaidUsd,q.differenceUsd,q.redeemable],['A',5.49,2,false]);
      const binding={groupKey:group.id,arm:'A',brand:'muerdeme',entryId:root.entryId,revision:root.revision};
      const original=await scalar(db,'select quote v from app_private.muerdeme_inventory_certificates where id=$1',[a]);
      const compare=await reviewMuerdemeGroupQuote({binding,group,graph,quote:original},
        (s,r)=>scalar(db,'select public.muerdeme_order_quote_v1($1,$2) v',[s,r]));
      assert.equal(q.differenceUsd,compare.differenceUsd);
      assert.deepEqual(q,await quote());
      assert.equal(await scalar(db,'select count(*)::int v from crm_play_redemptions'),0);
    });
    await t.test('B · una porción de papas y exactamente una bombita. Las demás líneas se conservan',async()=>{
      const lines=()=>scalar(db,'select jsonb_agg(to_jsonb(i) order by id) v from order_items i where order_id=20');
      const before=await lines();
      await scenario(configureB,async()=>{
        const q=await quote(b,12);
        assert.deepEqual(await locked(b,12),{...q,writable:false});
        assert.deepEqual([q.arm,q.burgerPaidUsd,q.menuDifferenceUsd,q.bottleDifferenceUsd,q.differenceUsd,q.redeemable],
          ['B',7.49,1,1.25,2.25,false]);
        assert.deepEqual(await lines(),before);
      });
      await scenario(configureB,()=>assert.rejects(quote(b,14),{code:'42501'}));
      await scenario(configureB,()=>assert.rejects(quote(b,15),{code:'42501'}));
    });
    await t.test('No se puede trasladar el pedido, certificado, grupo o revisión',async()=>{
      await assert.rejects(quote(foreign),{code:'42501'});
      await assert.rejects(quote(foreign,null,30),{code:'42501'});
      await scenario("update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,burgers,0,revision}','2')",
        ()=>assert.rejects(quote(),{code:'P6206'}));
      await scenario("update app_private.crm_group_history_v1 set assignments='[]'",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario("update app_private.crm_b6_play_v1 set kind='contact'",()=>assert.rejects(quote(),{code:'42501'}));
    });
    await t.test('Se comprueban roles, venta directa y acceso a la función privada',async()=>{
      await scenario("set local role authenticated",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario("update orders set source='walk_in' where id=20",()=>assert.rejects(quote(),{code:'42501'}));
      await scenario(`select set_config('request.jwt.claim.sub','${user(3)}',true)`,()=>assert.rejects(quote(),{code:'42501'}));
      await scenario(`select set_config('request.jwt.claim.sub','${user(4)}',true);update orders set source='master' where id=20`,
        async()=>assert.equal((await quote()).differenceUsd,2));
    });
    await t.test('La hora del servidor y la semana asignada limitan la oferta',async()=>{
      for(const at of ['2027-01-06T18:00','2027-01-07T16:59','2027-01-10T21:00:01','2027-01-14T17:00'])
        await scenario(`select set_config('test.local_time','${at}-04:00',true)`,()=>assert.rejects(quote(),{code:'P6202'}));
      await scenario("select set_config('test.local_time','2027-01-10T21:00:00-04:00',true)",
        async()=>assert.equal((await quote()).differenceUsd,2));
      await scenario(`update orders set extra_fields=extra_fields||'{"schedule":{"date":"2027-01-14"}}'::jsonb where id=20`,
        ()=>assert.rejects(quote(),{code:'P6202'}));
    });
    await t.test('Compra previa MD, orden pendiente, reserva previa y descuentos acumulados bloquean la oferta',async()=>{
      for (const status of ['delivered','queued'])await scenario(`update orders set client_id=1,status='${status}' where id=30`,
        ()=>assert.rejects(quote(),{code:'P6204'}));
      await scenario("update orders set client_id=1,status='cancelled' where id=30",async()=>assert.equal((await quote()).differenceUsd,2));
      for(const status of ['reserved','redeemed']) await scenario(`insert into crm_play_redemptions values(41,'${status}')`,
        ()=>assert.rejects(quote(),{code:'P6203'}));
      await scenario("update orders set extra_fields=jsonb_set(extra_fields,'{pricing,discount_pct}','10') where id=20",
        ()=>assert.rejects(quote(),{code:'P6203'}));
    });
  } finally { await db.close(); }
});
