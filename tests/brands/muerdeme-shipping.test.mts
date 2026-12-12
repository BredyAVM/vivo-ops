import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { burgerShipping, shippingPrice } from '../../src/lib/brands/muerdeme-shipping.ts';

const fee = { productId:218, skuSnapshot:'DEL_V2_2', qty:1, sourcePriceAmount:3.5 };
const base = {unitUsd:3.5,lineUsd:3.5,unitBs:3010,lineBs:3010};
const zero = {unitUsd:0,lineUsd:0,unitBs:0,lineBs:0};
const burger = (tasting=false) => ({productId:232, qty:1,sourcePriceAmount:7.49,
  editableDetailLines:['@muerdeme|'+JSON.stringify({version:1,brand:'muerdeme',title:'Oklahoma',
    productId:232,unitUsd:7.49,revisions:{},detailLines:[],selection:{
      entryId:'dc92f492-8984-43fe-b18a-b50e8919f209',variantKey:'single',removed:[],extras:[],friesUpgrade:null,slots:[],
      ...(tasting ? {tastingAdvisorId:'00000000-0000-4000-8000-000000000002'} : {}),
    }})]});
test('A paid burger unlocks shipping with another CRM gift; only the correct tariffs change',()=>{
  const mixed=[fee,burger(),{productId:1,qty:1,sourcePriceAmount:0,crmPlayMemberId:5}];
  for (const day of ['2026-12-12','2026-12-13']) assert.ok(burgerShipping('delivery',day,mixed));
  assert.ok(!burgerShipping('pickup','2026-12-12',mixed));
  assert.ok(!burgerShipping('delivery','2026-12-14',mixed));
  assert.ok(!burgerShipping('delivery','2026-12-12',[fee,burger(true)]));
  assert.ok(!burgerShipping('delivery','2026-12-12',[fee]));
  assert.deepEqual(shippingPrice(true,fee,base,860),zero);
  assert.deepEqual(shippingPrice(false,fee,zero,860),base);
  assert.deepEqual(shippingPrice(true,{...fee,productId:217,skuSnapshot:'DEL_V2_1'},base,860),zero);
  for(const skuSnapshot of ['DEL_Z1','DEL_Z2','DEL_V2_3','DEL_V2_4','DEL_V2_5']) {
    assert.deepEqual(shippingPrice(true,{...fee,skuSnapshot},base,860),base);
  }
  assert.deepEqual(shippingPrice(true,{...fee,crmPlayMemberId:42},base,860),base);
  assert.deepEqual(shippingPrice(true,{...fee,rewardGrantId:42},base,860),base);
});

test('PostgreSQL checks certified contents, restores the tariff on edits and closes tasting quotas', async()=>{
  const db=new PGlite();
  const read=(file:string)=>readFileSync(file,'utf8').replaceAll('\r','');
  const migration=readdirSync('supabase/migrations').find(name=>name.endsWith('_muerdeme_weekend_shipping_dec12_v1.sql'))!;
  try {
    await db.exec(read('tests/brands/fixtures/commercial-intake-schema.sql'));
    await db.exec(`
      create table app_private.muerdeme_tasting_uses(status text);
      create table app_private.muerdeme_inventory_certificates(order_item_id bigint,order_id bigint,quote jsonb,snapshot jsonb);
      create function app_private.muerdeme_tasting_item_v1() returns trigger language plpgsql as $$
      declare owner uuid; existing app_private.muerdeme_inventory_certificates;
      begin if owner is null and existing.order_item_id is null then return null; end if; return null; end $$;
      create function public.muerdeme_order_quote_without_tasting_v1(jsonb,jsonb) returns jsonb language sql as $$ select $1 $$;
      create function app_private.update_order_core_atomic_v1(p_order_id bigint,timestamptz,v_extra jsonb,jsonb)
      returns numeric language plpgsql as $$
      declare v_new_fulfillment text:='delivery'; v_order public.orders; n integer; amount numeric; bs numeric;
      begin
  select
    count(*)::integer,
    pg_catalog.round(coalesce(sum(item.line_total_usd), 0), 2),
    sum(item.line_total_bs_snapshot) into n,amount,bs from public.order_items item where item.order_id=p_order_id;
        update public.orders set extra_fields=v_extra where id=p_order_id;
        return amount;
      end $$;
      insert into public.products(id,sku,source_price_currency,source_price_amount,base_price_usd)
        values(217,'DEL_V2_1','USD',2.5,2.5),(218,'DEL_V2_2','USD',3.5,3.5),(219,'DEL_V2_3','USD',4,4),
          (232,'MDM-1','USD',7.49,7.49),(233,'MDM-2','USD',5.49,5.49),(234,'PREMIUM','USD',4,4);
      insert into public.orders(id,fulfillment,status,extra_fields)
        select n,'delivery','queued','{"pricing":{"fx_rate":860},"schedule":{"date":"2026-12-12"}}'::jsonb from generate_series(2,7)n;
      create function app_private.order_item_reduced_commercial_terms_v1(jsonb,jsonb,numeric)returns boolean language sql as $$select false$$;
      create function app_private.order_item_same_commercial_terms_v1(jsonb,jsonb)returns boolean language sql as $$select true$$;
      create function app_private.order_item_operational_quantity_v1(jsonb,jsonb)returns boolean language sql as $$select false$$;
      create function app_private.apply_agreed_draft_item_v1(public.order_items)returns public.order_items language sql as $$select null::public.order_items$$;
      create function public.test_certificate()returns trigger language plpgsql as $$
      begin
        if new.notes like '@muerdeme|%' then
          insert into app_private.muerdeme_inventory_certificates values(new.id,new.order_id,'{"selection":{}}',
            jsonb_build_object('status','ready','kitchen',jsonb_build_array(jsonb_build_object('kind',split_part(new.notes,'|',2),'quantity',1))));
        end if; return new;
      end $$;
      create trigger zzzz_test_certificate before insert on public.order_items for each row execute function public.test_certificate();
    `);
    await db.exec(read('tests/brands/fixtures/counter-pricing-20261102.sql'));
    await db.exec('create trigger pricing before insert or update on public.order_items for each row execute function public.trg_order_items_set_pricing()');
    await db.exec(read('supabase/migrations/'+migration).replaceAll('statement_timestamp()', "timestamptz '2026-12-12 20:00+00'"));
    const one=async(sql:string)=>(await db.query<{v:unknown}>(sql)).rows[0].v;
    assert.deepEqual(await one('select app_private.muerdeme_tasting_balances_v1() v'),[]);
    await assert.rejects(one(`select public.muerdeme_order_quote_v1('{"tastingAdvisorId":"x"}','{}') v`),/finalizó/);
    assert.deepEqual(await one(`select public.muerdeme_order_quote_v1('{"paid":true}','{}') v`),{paid:true});
    await db.exec(`insert into public.order_items(order_id,product_id,qty,notes,crm_play_member_id,unit_price_usd_snapshot)
      values(2,218,1,null,null,3.5),(2,232,1,'@muerdeme|burger',null,7.49),(2,233,1,'@muerdeme|burger',null,5.49),(2,234,1,null,10,0),
      (3,232,1,'@muerdeme|burger',null,7.49),(3,217,1,null,null,2.5),
      (4,232,1,'@muerdeme|fries',null,7.49),(4,217,1,null,null,2.5),
      (5,232,1,'@muerdeme|burger',null,7.49),(5,219,1,null,null,4);`);
    const price=(order:number)=>one(`select jsonb_build_array(line_total_usd,line_total_bs_snapshot,muerdeme_delivery_vivo_usd) v from order_items where order_id=${order} and product_id between 217 and 219`);
    assert.deepEqual(await price(2),[0,0,3.5]);
    assert.deepEqual(await price(3),[0,0,2.5]);
    assert.deepEqual(await price(4),[2.5,2150,null]);
    assert.deepEqual(await price(5),[4,3440,null]);
    const edit=(day:number)=>one(`select app_private.update_order_core_atomic_v1(2,now(),'{"pricing":{"fx_rate":860},"schedule":{"date":"2026-12-${day}"}}','[]')::float v`);
    assert.equal(await edit(13),12.98);
    assert.equal(await edit(14),16.48);
    assert.deepEqual(await price(2),[3.5,3010,null]);
    assert.equal(await edit(12),12.98);
    await assert.rejects(db.exec('delete from order_items where order_id=2 and product_id in(232,233)'),/hamburguesa/);
    await db.exec('begin; delete from order_items where order_id=2 and product_id in(232,233)');
    assert.equal(await edit(12),3.5);
    await db.exec('commit');
    assert.deepEqual(await price(2),[3.5,3010,null]);
    assert.equal(await one('select count(*)::int v from order_items where order_id=2 and crm_play_member_id=10'),1);
    await assert.rejects(db.exec(`insert into order_items(order_id,product_id,qty,notes,crm_play_member_id)
      values(6,218,1,null,1),(6,232,1,'@muerdeme|burger',null)`),/VIVO cubre/);
  } finally {await db.close();}
});
