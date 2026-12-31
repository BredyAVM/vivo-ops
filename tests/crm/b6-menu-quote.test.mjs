import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {menuDocument} from '../brands/menu-fixtures.ts';
import {decodeOrderMenuGraph,defaultMenuOrderSelection,quoteMenuOrder} from '../../src/lib/brands/order-menu.ts';
import {reviewMuerdemeGroupQuote} from '../../src/lib/crm/group-menu-quote.ts';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r','');
const sql=name=>read('supabase/migrations/'+name+'.sql');
const option=productId=>({productId,quantity:1,upgradeProductIds:[]});
const names=['Oklahoma','Cheeseburger','Big Tasty','Muérdeme'];

test('B6 · lectura del menú nativo, sin escribir pedidos ni convertir la diferencia en un canje',async t=>{
  const db=new PGlite();
  const one=async (statement,params=[]) => (await db.query(statement,params)).rows[0].value;
  const save=async doc=>(await one('select public.admin_muerdeme_menu_save_v1(null,0,$1,$2) as value',[doc,randomUUID()])).entryId;
  const quote=(selection,revisions)=>one('select public.muerdeme_order_quote_v1($1,$2) as value',[selection,revisions]);
  const graphFor=async id=>decodeOrderMenuGraph(await one('select public.muerdeme_order_menu_graph_v1($1) as value',[id]));
  try {
    // Only this private in-memory fixture is set up. Keep the normal menu SQL
    // and its actual shared-drink inventory resolver. Prices here are examples.
    for(const f of ['foundation-schema','inventory-menu-schema']) await db.exec(read('tests/brands/fixtures/'+f+'.sql'));
    for(const f of ['20261028185749_commercial_brand_foundation_v1','20261028193056_muerdeme_menu_drafts_v1',
      '20261029154907_muerdeme_order_configurator_v1']) await db.exec(sql(f));
    const drinkSql=sql('20261030145549_muerdeme_shared_vivo_drinks_v1');
    const start=drinkSql.indexOf('create function app_private.muerdeme_vivo_drink_entry_v1');
    assert.ok(start>0);
    await db.exec(`
      alter table products add column inventory_group text default 'other';
      insert into products(id,name,sku,inventory_group,source_price_amount,source_price_currency,inventory_enabled)
      values(222,'Bombita de ensayo','COKE355ML','beverages',1.25,'USD',true);
      insert into inventory_items(id,name,unit_name,current_stock_units) values(115,'Bombita de ensayo','botella',50);
      insert into product_inventory_links values(222,115,1,1);
      ${drinkSql.slice(start,drinkSql.indexOf('$f$;',start)+4)}
      select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
      set role authenticated;
    `);
    const friesId=await save(menuDocument('fries','Papas',2));
    const extraId=await save(menuDocument('extra','Queso',0.75));
    const entries=[];
    for(const name of names) {
      const doc=menuDocument('burger',name,5.99);
      const model=doc.variants[0];
      doc.variants=['single','double','single_fries','double_fries'].map(key=>{
        const double=key.startsWith('double'), fries=key.endsWith('_fries');
        return {...model,key,label:key,priceUsd:((name==='Oklahoma'?549:599)+(double?200:0)+(fries?100:0))/100,
          burger:{...model.burger,pattyCount:double?2:1,extras:[{entryId:extraId,variantKey:'standard',maxQty:2}],
            includedFries:fries?{entryId:friesId,variantKey:'standard',quantity:1}:null}};
      });
      entries.push(await save(doc));
    }
    await db.exec('reset role; begin read only; set local role authenticated');
    const bottle=await one(`select jsonb_build_object('sku',p.sku,'entry',app_private.muerdeme_vivo_drink_entry_v1(p.id),
      'sourceCurrency',p.source_price_currency,'sourceAmount',p.source_price_amount,'fxRate',100) as value from products p where p.id=222`);
    assert.equal(bottle.entry.document.variants[0].priceUsd,0);
    const make=async(index,arm,key,extras=[])=>{
      const graph=await graphFor(entries[index]);
      const root=graph.entries.find(e=>e.entryId===entries[index]);
      const fries=graph.entries.find(e=>e.entryId===friesId);
      const configured=quoteMenuOrder(graph,{...defaultMenuOrderSelection(root,key),extras});
      const certified=await quote(configured.selection,configured.revisions);
      const group={id:'cohorte-7',kind:'benefit',benefits:(arm==='A'?[root.productId]:[fries.productId,222]).map(option)};
      const binding={brand:'muerdeme',groupKey:group.id,entryId:root.entryId,revision:root.revision,arm};
      return {binding,group,graph,quote:certified,...(arm==='B'?{bottle}:{})};
    };
    await t.test('A · misma hamburguesa, doble por sencilla, cuatro sabores y extras cobrados',async()=>{
      for(let i=0;i<4;i++){
        const input=await make(i,'A','double');
        const result=await reviewMuerdemeGroupQuote(input,quote);
        assert.equal(result.burgerPaidUsd,i===0?5.49:5.99);
        assert.equal(result.differenceUsd,2);
        assert.equal(result.redeemable,false);
      }
      const extra=await make(0,'A','double',[{entryId:extraId,variantKey:'standard',quantity:1}]);
      assert.equal((await reviewMuerdemeGroupQuote(extra,quote)).burgerPaidUsd,6.24);
    });
    await t.test('B · una papa incluida, una bombita a precio real de catálogo, segunda botella y VIVO intactos',async()=>{
      for(const key of ['single_fries','double_fries']) {
        const input=await make(1,'B',key);
        const basket=[{brand:'vivo',amount:13},{brand:'vivo',amount:1.25},{brand:'delivery',amount:3},
          {brand:'muerdeme',quote:input.quote},{brand:'muerdeme',bottle:input.bottle}];
        const before=structuredClone(basket);
        const result=await reviewMuerdemeGroupQuote(input,quote);
        assert.deepEqual(basket,before);
        assert.deepEqual([result.burgerPaidUsd,result.menuDifferenceUsd,result.bottleDifferenceUsd,result.differenceUsd],
          [key==='single_fries'?5.99:7.99,1,1.25,2.25]);
        assert.equal(result.redeemable,false);
        assert.equal(Object.hasOwn(result,'discountPct'),false);
        const ves=await reviewMuerdemeGroupQuote({...input,bottle:{...bottle,sourceCurrency:'VES',sourceAmount:125}},quote);
        assert.equal(ves.bottleDifferenceUsd,1.25);
      }
    });
    await t.test('C/D, cruce de marca o grupo, modalidad incorrecta, lata y vínculo distinto se rechazan',async()=>{
      const input=await make(1,'B','single_fries');
      for(const arm of ['C','D']) await assert.rejects(reviewMuerdemeGroupQuote({...input,binding:{...input.binding,arm}},quote),/grupo/);
      for(const change of [{brand:'vivo'},{groupKey:'otro'},{arm:'A'}])
        await assert.rejects(reviewMuerdemeGroupQuote({...input,binding:{...input.binding,...change}},quote),/grupo|modalidad/);
      await assert.rejects(reviewMuerdemeGroupQuote({...input,bottle:{...bottle,sku:'LATA'}},quote),/bombita/);
      const swapped=structuredClone(input);
      swapped.bottle.entry.sharedStock.lines[0].inventoryItemId=116;
      await assert.rejects(reviewMuerdemeGroupQuote(swapped,quote),/inventario/);
      await assert.rejects(reviewMuerdemeGroupQuote(await make(1,'B','single'),quote),/modalidad/);
      await assert.rejects(reviewMuerdemeGroupQuote(await make(0,'A','single'),quote),/modalidad/);
    });
    await t.test('Revisión o precio adulterados, error del servidor y degustación no se convierten en beneficio',async()=>{
      const input=await make(0,'A','double');
      await assert.rejects(reviewMuerdemeGroupQuote({...input,binding:{...input.binding,revision:100}},quote),/versión/);
      await assert.rejects(reviewMuerdemeGroupQuote({...input,quote:{...input.quote,unitUsd:0}},quote),/cotización/);
      await assert.rejects(reviewMuerdemeGroupQuote(input,async (s,r)=>({...await quote(s,r),unitUsd:100})),/cotización/);
      await assert.rejects(reviewMuerdemeGroupQuote(input,async()=>{throw Error('sin conexión');}),/conexión/);
      input.quote.selection.tastingAdvisorId=entries[0];
      await assert.rejects(reviewMuerdemeGroupQuote(input,quote),/degustaciones/);
    });
    await db.exec('rollback');
  } finally { await db.close(); }
});
