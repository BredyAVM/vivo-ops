import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {canOfferGroupBenefit,canUseGroupProduct} from '../../src/lib/crm/play-group-benefit.ts';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as couponLib from '../../src/lib/crm/coupon.ts';
import * as playOrder from '../../src/lib/crm/play-order.ts';
import {validateMasterCrmBenefitSelection} from '../../src/lib/crm/master-order-benefit.ts';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r','');
const sql=name=>read('docs/grupos-tareas/'+name+'.sql');
const fragment=(source,from,until)=>{
  const i=source.indexOf(from),j=source.indexOf(until,i);
  assert.ok(i>=0 && j>i,from);
  return source.slice(i,j);
};
const advisor='00000000-0000-0000-0000-000000000001';
const master='00000000-0000-0000-0000-000000000002';
const rules={b6:true,b6_brand:'vivo',b6_contact_only:false};
test('Pedidos · solo beneficio VIVO B6, sin ocultar la cartera ni cambiar las Jugadas tradicionales',()=>{
  assert.equal(canOfferGroupBenefit({}),true);
  assert.equal(canOfferGroupBenefit(rules),true);
  assert.equal(canOfferGroupBenefit({...rules,b6_contact_only:true}),false);
  assert.equal(canOfferGroupBenefit({...rules,b6_brand:'muerdeme'}),false);
  assert.equal(canOfferGroupBenefit({b6:true}),false);
  assert.equal(canUseGroupProduct(rules,{commercial_brand:'muerdeme'}),false);
  assert.equal(canUseGroupProduct(rules,{muerdeme_menu_entry_id:'fixture'}),false);
  assert.equal(canUseGroupProduct(rules,{commercial_brand:'vivo'}),true);
});

test('El cargador compartido Asesor/Máster omite el saludo sin perder la opción anterior ni ejecutar el cupón',async()=>{
  const exports={};
  const deps={'server-only':{},'./coupon':couponLib,'./play-group-benefit':{canOfferGroupBenefit,canUseGroupProduct},
    '@/lib/crm/play-order':playOrder};
  const code=ts.transpileModule(read('src/lib/crm/advisor-order-context.ts'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText;
  runInNewContext(code,{exports,require:id=>deps[id]});
  const member=(id,metadata)=>({id,client_id:2,advisor_id_snapshot:advisor,workflow_status:'pending',
    benefit_status:'available',client:{id:2},play:{id,name:'Prueba',status:'active',rules_snapshot:metadata}});
  const tables={
    crm_play_members:[member(3,{...rules,b6_contact_only:true}),member(2,rules),member(1,{})],
    crm_play_benefits:[{id:22,product_id:10,play_id:2,quantity:1,unit_benefit_value_usd:4,
      product:{name:'Producto',is_active:true,extra_fields:{commercial_brand:'vivo'}}}],
    crm_play_member_benefit_selections:[],crm_play_benefit_upgrades:[],
  };
  const supabase={from(table){
    let data=tables[table];
    return {select(){return this;},order(){return this;},eq(k,v){data=data.filter(row=>row[k]===v);return this;},
      neq(k,v){data=data.filter(row=>row[k]!==v);return this;},in(k,ids){data=data.filter(row=>ids.includes(row[k]));return this;},
      limit(n){data=data.slice(0,n);return this;},then(resolve){resolve({data,error:null});}};
  },rpc(){assert.fail('La lectura del saludo no debe sincronizar un cupón.');}};
  const request={supabase,clientId:2,advisorUserId:advisor};
  assert.equal((await exports.loadAdvisorCrmOrderContext(request)).playMemberId,2);
  assert.equal(await exports.loadAdvisorCrmOrderContext({...request,advisorUserId:master}),null);
  assert.equal(await exports.loadAdvisorCrmOrderContext({...request,playMemberId:3}),null);
  assert.equal(await exports.loadMasterCrmOrderContext({supabase,clientId:2,playMemberId:3}),null);
  const context=await exports.loadMasterCrmOrderContext({supabase,clientId:2,playMemberId:2});
  const selection={context,clientId:2,advisorUserId:advisor,commercialSubtotalUsd:0,
    items:[{crmPlayMemberId:2,crmPlayBenefitId:22,productId:10,qty:1}]};
  validateMasterCrmBenefitSelection(selection);
  assert.throws(()=>validateMasterCrmBenefitSelection({...selection,advisorUserId:master}),/asesor/);
  tables.crm_play_benefits[0].product.extra_fields.commercial_brand='muerdeme';
  assert.equal(await exports.loadAdvisorCrmOrderContext(request),null);
});

// Reuse the installed-function fixture, the native selection, price, reservation,
// release, delivery and cancellation functions. No Auth, PostgREST or real orders.
async function install(db) {
  const catalog=read('tests/crm/catalog-gift-db.mjs');
  const coupon=read('tests/crm/coupon-postgres.test.mjs');
  await db.exec(fragment(catalog,'create role anon;',String.fromCharCode(96)+');'));
  await db.exec(fragment(coupon,'alter table profiles add column',String.fromCharCode(96)+');'));
  await db.exec(read('tests/crm/fixtures/coupon-installed-functions.sql'));
  for(const name of ['20261109185549_crm_shared_coupon_v1','20261109191708_crm_coupon_catalog_options_v1','20261109193045_crm_coupon_dynamic_families_v1'])
    await db.exec(read('supabase/migrations/'+name+'.sql'));
  const lifecycle=read('supabase/migrations/20260912001929_crm_benefit_reservation_delivery_lifecycle_v1.sql');
  for(const name of ['crm_finalize_order_benefits_on_delivery_v1','crm_void_play_redemptions_on_order_cancel_v1'])
    await db.exec(fragment(lifecycle,'create or replace function app_private.'+name+'(','$$;')+'$$;');
  await db.exec(fragment(coupon,'create trigger a_crm_guard','insert into products(id,sku'));
  await db.exec(`
    alter table profiles add column is_active boolean default true;
    alter table products add column base_price_bs numeric, add column fx_rate numeric, add column is_counter_direct_sale boolean default false;
    alter table orders add column is_price_locked boolean default false;
    alter table order_items add column override_reason text,add column override_approved_by uuid,
      add column override_approved_at timestamptz,add column admin_price_override_at timestamptz,
      add column admin_price_override_reason text,add column admin_price_override_by_user_id uuid;
    -- This fixture tests new lines only. Existing price reductions and note edits are outside the scenario.
    create function app_private.order_item_reduced_commercial_terms_v1(jsonb,jsonb,numeric) returns boolean language sql as $$select false$$;
    create function app_private.order_item_same_commercial_terms_v1(jsonb,jsonb) returns boolean language sql as $$select false$$;
    create table user_roles(user_id uuid,role text);
    insert into user_roles values ('${advisor}','advisor'),('${master}','master');
    create or replace function public.is_master_or_admin() returns boolean language sql as
      $$select exists(select from public.user_roles where user_id=auth.uid() and role in ('master','admin'))$$;
    create table app_private.crm_b6_play_v1(play_id bigint primary key,draft uuid,group_key text,brand text,kind text);
    create table app_private.crm_b6_batch_v1(draft uuid,revision int,first_day date,per_day int);
    create table app_private.crm_group_history_v1(id uuid,version int,cut_id uuid,plan jsonb,assignments jsonb);
    create table app_private.crm_group_cuts_v1(cut_id uuid,source jsonb,audience jsonb);
    insert into app_private.crm_b6_batch_v1 values('${advisor}',1,current_date,4);
    insert into app_private.crm_group_cuts_v1 values('${advisor}','{"definition":{"brand":"vivo"}}',
      '[{"clientId":2,"advisorId":"${advisor}"},{"clientId":3,"advisorId":"${advisor}"}]');
    insert into app_private.crm_group_history_v1 values('${advisor}',1,'${advisor}',
      '{"groups":[{"id":"gift","kind":"benefit","benefits":[{"productId":1,"quantity":1,
       "unitBenefitValueUsd":4,"unitCompanyCostUsd":2.5,"unitAdvisorCostUsd":1.5,"upgradeProductIds":[]}]},
       {"id":"hello","kind":"contact","benefits":[]},{"id":"control","kind":"control","benefits":[]}]}',
      '[{"clientId":2,"groupId":"gift"},{"clientId":3,"groupId":"control"}]');
    insert into crm_plays(id,name,status,starts_at,ends_at,rules_snapshot) values
      (2,'Beneficio','active',now()-interval '1 day',now()+interval '1 day','${JSON.stringify(rules)}'),
      (3,'Saludo','active',now()-interval '1 day',now()+interval '1 day','${JSON.stringify({...rules,b6_contact_only:true})}');
    insert into app_private.crm_b6_play_v1 values (2,'${advisor}','gift','vivo','benefit'),(3,'${advisor}','hello','vivo','contact');
    insert into crm_play_members(id,play_id,client_id,advisor_id_snapshot) values(2,2,2,auth.uid()),(3,3,3,auth.uid()),(4,2,3,auth.uid());
    insert into crm_play_benefits(id,play_id,product_id) values(2,2,1);
    insert into orders(id,client_id,attributed_advisor_id,source) values(4,2,auth.uid(),'master'),(5,2,auth.uid(),'walk_in'),(6,3,auth.uid(),'advisor');
    insert into crm_play_member_benefit_selections values(1,1,1,auth.uid(),now()),(2,2,2,auth.uid(),now()),(4,2,2,auth.uid(),now());
  `);
  await db.exec(fragment(sql('handoff'),'create function app_private.crm_b6_queue_v1','commit;'));
  await db.exec(sql('benefits'));
  await db.exec(sql('benefits-guards'));
}
test('B6 · contrato privado y reserva CRM en PGlite',async t=>{
  const db=new PGlite();
  const validate=id=>db.query('select app_private.crm_b6_validate_offer_v1($1)',[id]);
  const add=(order,member=2,option=2)=>db.query(
    'insert into order_items(order_id,product_id,crm_play_member_id,crm_play_benefit_id) values ($1,1,$2,$3)',[order,member,option]);
  const rows=async query=>(await db.query(query)).rows;
  const identity=id=>db.query("select set_config('test.uid',$1,false)",[id]);
  try {
    await install(db);
    await t.test('Corte válido, acceso interno únicamente, sin opción espuria para solo contacto',async()=>{
      await validate(2); await validate(3);
      await db.exec('set role authenticated');
      await assert.rejects(validate(2),{code:'42501'});
      await db.exec('reset role');
      await assert.rejects(db.exec('insert into crm_play_benefits(id,play_id,product_id) values(3,3,1)'),{code:'42501'});
      await assert.rejects(add(6,3),/beneficio|jugada/i);
      await assert.rejects(add(6,4),{code:'42501'});
      assert.equal((await rows('select id from order_items')).length,0);
    });
    await t.test('Importes manipulados y cambio de catálogo detienen el canje',async()=>{
      await db.exec('update crm_play_benefits set quantity=2 where id=2');
      await assert.rejects(validate(2),{code:'P6105'});
      await db.exec("update crm_play_benefits set quantity=1 where id=2; update products set extra_fields='{\"commercial_brand\":\"muerdeme\"}' where id=1");
      await assert.rejects(validate(2),{code:'P6104'});
      await db.exec("update products set extra_fields='{}' where id=1");
    });
    await t.test('El menú MD no permite regalar una doble o la bebida suelta en nombre del grupo',async()=>{
      await db.exec(`begin;
        update app_private.crm_group_cuts_v1 set source='{"definition":{"brand":"muerdeme"}}';
        update app_private.crm_b6_play_v1 set brand='muerdeme';
        update crm_plays set rules_snapshot=rules_snapshot||'{"b6_brand":"muerdeme"}'::jsonb where id in(2,3);`);
      try { await validate(3); await assert.rejects(validate(2),{code:'P6103'}); }
      finally { await db.exec('rollback'); }
    });
    await t.test('Cupón familiar instalado · tope compartido y familias, sin asumir el cheque de enero',async()=>{
      // The current native publisher deliberately excludes B6 coupons. Verify
      // its independent private precondition only, not publication or spending.
      await db.exec(`begin;
        update products set type='product',inventory_group='beverages' where id=1;
        update crm_plays set rules_snapshot=rules_snapshot||'{"coupon_draft":{
          "maximum_discount_usd":4,"execution_support":"shared_cap_v1","eligibility_mode":"families",
          "eligible_categories":["beverages"],"auto_include_new_products":false,
          "economics":{"advisor_contribution_usd":1.5,"company_contribution_usd":2.5,"review_status":"approved"}}}'::jsonb
        where id=2;
        update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0}',
          '{"id":"gift","kind":"benefit","benefits":[],"coupon":{"capUsd":4,"families":["beverages"],
          "advisorContributionUsd":1.5,"costsReviewed":true}}');`);
      try {
        await validate(2);
        await db.exec("update products set inventory_group='food' where id=1");
        await assert.rejects(validate(2),{code:'P6106'});
      } finally { await db.exec('rollback'); }
    });
    await t.test('Venta directa y asesor ajeno rechazados. Aniversario ordinario sigue funcionando',async()=>{
      await assert.rejects(add(5),{code:'42501'});
      await identity(master);
      await db.exec("update user_roles set role='advisor' where user_id=auth.uid()");
      await assert.rejects(add(2),{code:'42501'});
      await db.exec("update user_roles set role='master' where user_id=auth.uid()");
      await identity(advisor); await add(1,1,1);
      assert.equal((await rows('select status from crm_play_redemptions where order_id=1'))[0].status,'reserved');
    });
    await t.test('Pedido Asesor, duplicado, retiro, Máster delegado, entrega y cancelación',async()=>{
      await add(2);
      await assert.rejects(add(2));
      await db.exec('delete from order_items where order_id=2');
      await identity(master); await add(4);
      const [r]=await rows("select reserved_by_user_id,advisor_charge_usd,company_cost_usd from crm_play_redemptions where order_id=4 and status='reserved'");
      assert.equal(r.reserved_by_user_id,master);
      assert.deepEqual([Number(r.advisor_charge_usd),Number(r.company_cost_usd)],[1.5,2.5]);
      await db.exec("update orders set status='delivered' where id=4");
      assert.equal((await rows("select status from crm_play_redemptions where order_id=4"))[0].status,'redeemed');
      await db.exec("update orders set status='cancelled' where id=4");
      assert.equal((await rows("select status from crm_play_redemptions where order_id=4"))[0].status,'voided');
    });
  } finally { await db.close(); }
});

test('MD · el guardia canónico exige la cotización de menú sin rebaja ni referencia CRM',async()=>{
  const db=new PGlite();
  try {
    // Extract only the commercial guard. A synthetic trusted quote isolates
    // the price/CRM restriction from the kitchen graph and stock certificate.
    const base=read('supabase/migrations/20261029154907_muerdeme_order_configurator_v1.sql');
    const guard=fragment(base,'create function app_private.muerdeme_order_item_guard_v1()','create trigger zzz_muerdeme_order_item_guard');
    const quote={selection:{entryId:advisor,variantKey:'double'},revisions:{},productId:10,unitUsd:8,title:'Prueba MD',detailLines:['Doble']};
    await db.exec(`
      create schema app_private;
      create table products(id bigint,extra_fields jsonb);
      create table orders(id bigint,extra_fields jsonb);
      create table app_private.muerdeme_menu_order_products(entry_id uuid,product_id bigint);
      create table app_private.commercial_brands(code text,sales_enabled boolean);
      create table order_items(id bigint,created_at timestamptz,order_id bigint,product_id bigint,qty numeric,
        notes text,pricing_origin_currency text,pricing_origin_amount numeric,admin_price_override_usd numeric,
        override_unit_price_usd numeric,crm_play_member_id bigint,reward_grant_id bigint,unit_price_usd_snapshot numeric,
        line_total_usd numeric,pricing_fx_rate_snapshot numeric,unit_price_bs_snapshot numeric,line_total_bs_snapshot numeric,product_name_snapshot text);
      insert into products values(10,'{"commercial_brand":"muerdeme"}');
      insert into orders values(1,'{"pricing":{"fx_rate":100}}');
      insert into app_private.muerdeme_menu_order_products values('${advisor}',10);
      insert into app_private.commercial_brands values('muerdeme',true);
      create function app_private.muerdeme_menu_check_v1(ok boolean,msg text) returns void language plpgsql as $$
        begin if ok is not true then raise exception '%',msg; end if; end $$;
      create function public.muerdeme_order_quote_v1(jsonb,jsonb) returns jsonb language sql as $$select '${JSON.stringify(quote)}'::jsonb$$;
      ${guard}
      create trigger zzz_muerdeme_order_item_guard before insert on order_items
        for each row execute function app_private.muerdeme_order_item_guard_v1();
    `);
    const line=(amount,member)=>db.query(`insert into order_items(order_id,product_id,qty,notes,pricing_origin_currency,pricing_origin_amount,crm_play_member_id)
      values(1,10,1,$1,'USD',$2,$3) returning line_total_usd`,['@muerdeme|'+JSON.stringify(quote),amount,member]);
    assert.equal(Number((await line(8,null)).rows[0].line_total_usd),8);
    await assert.rejects(line(6,null),/sin beneficios VIVO/);
    await assert.rejects(line(8,2),/sin beneficios VIVO/);
    assert.equal((await db.query('select * from order_items')).rows.length,1);
  } finally { await db.close(); }
});
