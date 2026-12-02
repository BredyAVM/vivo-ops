import test from 'node:test';
import assert from 'node:assert/strict';
import { orderMenuGraph,ids } from './order-menu-fixtures.ts';
import { defaultMenuOrderSelection,quoteMenuOrder,menuQuoteDetailLines,readMenuOrderQuote,decodeOrderMenuGraph,menuUnit } from '../../src/lib/brands/order-menu.ts';
import { getVisibleEditableDetailLines } from '../../src/lib/orders/order-composer.ts';
import { repeatMenuQuote, refreshMenuLines, muerdemeConfigurationsChanged } from '../../src/lib/brands/order-menu-repeat.ts';
import { isInternalOrderDetailLine } from '../../src/lib/crm/play-order.ts';
const root=(key:'burger'|'combo'|'fries'|'drink',graph=orderMenuGraph())=>graph.entries.find(e=>e.entryId===ids[key])!;

test('repeat refreshes current prices but retains independent burger choices and never copies a stock certificate',async()=>{
 const graph=orderMenuGraph();const selection=defaultMenuOrderSelection(root('burger',graph));
 selection.removed=['pickle'];selection.extras=[{entryId:ids.extra,variantKey:'standard',quantity:1}];
 const old=quoteMenuOrder(graph,selection);root('burger',graph).revision=2;root('burger',graph).document.variants[0].priceUsd=6;
 const next=repeatMenuQuote(graph,old);assert.equal(next.unitUsd,6.75);assert.equal(old.unitUsd,5.75);assert.deepEqual(next.selection,old.selection);
 let reads=0;const lines=[...menuQuoteDetailLines(old),'@muerdeme-stock|old-certificate'];
 const refreshed=await refreshMenuLines([lines,lines,['50 Mini tequeños']],async()=>{reads++;return graph;});
 assert.equal(reads,1);assert.equal(refreshed[0].quote!.unitUsd,6.75);assert.equal(refreshed[2].quote,null);
 assert.ok(!menuQuoteDetailLines(refreshed[0].quote!).some(l=>l.startsWith('@muerdeme-stock|')));
 root('burger',graph).document.variants[0].burger!.extras=[];
 const failed=await refreshMenuLines([lines],async()=>graph);assert.equal(failed[0].quote,null);assert.match(failed[0].issue!,/no se sustituyeron/);
 await refreshMenuLines([['VIVO']],async()=>{throw new Error('must not read');});
});

test('kitchen change detection includes same-price ingredient removals and ignores physical receipts and VIVO notes',()=>{
 const graph=orderMenuGraph(),s=defaultMenuOrderSelection(root('burger',graph));const before=quoteMenuOrder(graph,s);
 const after=quoteMenuOrder(graph,{...s,removed:['pickle']});assert.equal(before.unitUsd,after.unitUsd);
 assert.equal(muerdemeConfigurationsChanged([menuQuoteDetailLines(before)],[menuQuoteDetailLines(after)]),true);
 assert.equal(muerdemeConfigurationsChanged([menuQuoteDetailLines(before)],[[...menuQuoteDetailLines(before),'@muerdeme-stock|changed']]),false);
 assert.equal(muerdemeConfigurationsChanged(['VIVO anterior'],['VIVO nuevo']),false);
 assert.equal(muerdemeConfigurationsChanged([menuQuoteDetailLines(before)],[]),true);
});
test('default recipes preserve simple/double choice without adding extras or multiplying ingredients',()=>{
  const graph=orderMenuGraph();const entry=root('burger',graph);
  const simple=defaultMenuOrderSelection(entry),double=defaultMenuOrderSelection(entry,'double');
  assert.equal(quoteMenuOrder(graph,simple).unitUsd,5);assert.equal(quoteMenuOrder(graph,double).unitUsd,7);
  assert.deepEqual(simple.removed,[]);assert.deepEqual(simple.extras,[]);assert.equal(double.slots.length,0);
});
test('two burgers in one combo retain independent removals/extras and only charge explicit supplements',()=>{
  const graph=orderMenuGraph();const selection=defaultMenuOrderSelection(root('combo',graph));
  selection.slots[0].removed=['sauce'];selection.slots[1].removed=['pickle'];selection.slots[1].variantKey='double';
  selection.slots[1].extras=[{entryId:ids.extra,variantKey:'standard',quantity:1}];
  selection.slots[2].friesUpgrade='large';
  const quote=quoteMenuOrder(graph,selection);
  assert.equal(quote.unitUsd,17);assert.deepEqual(quote.selection.slots[0].extras,[]);
  assert.equal(quote.detailLines.filter(l=>l.includes('Extra:')).length,1);
  assert.ok(quote.detailLines.includes('  Sin Salsa'));assert.ok(quote.detailLines.includes('  Sin Pepinillos'));
});
test('included fries charge only upgrade and no duplicate full side price',()=>{
  const graph=orderMenuGraph();root('burger',graph).document.variants[0].burger!.includedFries={entryId:ids.fries,variantKey:'standard',quantity:2};
  const selection=defaultMenuOrderSelection(root('burger',graph));selection.friesUpgrade='large';
  assert.equal(quoteMenuOrder(graph,selection).unitUsd,6.5);
});
test('standalone fries/drinks use their own price and zero is an explicit valid price',()=>{
  const graph=orderMenuGraph();const fries=defaultMenuOrderSelection(root('fries',graph));fries.friesUpgrade='large';
  assert.equal(quoteMenuOrder(graph,fries).unitUsd,2.75);
  root('drink',graph).document.variants[0].priceUsd=0;assert.equal(quoteMenuOrder(graph,defaultMenuOrderSelection(root('drink',graph))).unitUsd,0);
  root('drink',graph).document.variants[0].priceUsd=null;assert.throws(()=>quoteMenuOrder(graph,defaultMenuOrderSelection(root('drink',graph))),/precio/);
});
test('unauthorized removals, extras, duplicates, wrong combo choices and quantities fail closed',()=>{
  const graph=orderMenuGraph();
  for(const change of [s=>s.removed=['bread'],s=>s.removed=['unknown'],s=>s.removed=['sauce','sauce'],
    s=>s.extras=[{entryId:ids.extra,variantKey:'standard',quantity:3}],s=>s.extras=[{entryId:ids.drink,variantKey:'standard',quantity:1}],
    s=>s.friesUpgrade='large',s=>s.slots=[{...menuUnit(ids.burger,'double'),groupKey:'fake',position:0}]]){
    const selection=defaultMenuOrderSelection(root('burger',graph));change(selection);assert.throws(()=>quoteMenuOrder(graph,selection));
  }
  const combo=defaultMenuOrderSelection(root('combo',graph));combo.slots[0].variantKey='unknown';assert.throws(()=>quoteMenuOrder(graph,combo));
  combo.slots.pop();assert.throws(()=>quoteMenuOrder(graph,combo),/unidades/);
});
test('unknown fields, inactive/missing component and draft adapter absence cannot become a sellable quote',()=>{
  const graph=orderMenuGraph();const selection=defaultMenuOrderSelection(root('burger',graph));
  assert.throws(()=>quoteMenuOrder(graph,{...selection,discount:100}),/no admitidas/);
  root('burger',graph).productId=null;assert.throws(()=>quoteMenuOrder(graph,selection),/prepararlo/);
  root('burger',graph).productId=1000;root('burger',graph).document.archived=true;assert.throws(()=>quoteMenuOrder(graph,selection),/no está disponible/);
});
test('structured snapshot round-trips while technical metadata stays hidden and visible composition remains',()=>{
  const graph=orderMenuGraph();const quote=quoteMenuOrder(graph,defaultMenuOrderSelection(root('combo',graph)));
  const lines=menuQuoteDetailLines(quote);assert.deepEqual(readMenuOrderQuote(lines),quote);
  assert.deepEqual(getVisibleEditableDetailLines(lines),quote.detailLines);
  assert.ok(isInternalOrderDetailLine(lines.at(-1)!));assert.throws(()=>readMenuOrderQuote([...lines,lines.at(-1)!]),/duplicada/);
  assert.deepEqual(decodeOrderMenuGraph({version:'muerdeme-order-menu-v1',...graph}),graph);
});
test('independent portions and decimal extras use integer cents without floating drift',()=>{
  const graph=orderMenuGraph();const entry=root('burger',graph);entry.document.variants[0].priceUsd=0.1;
  graph.entries.find(e=>e.entryId===ids.extra)!.document.variants[0].priceUsd=0.2;
  const a=defaultMenuOrderSelection(entry);a.extras=[{entryId:ids.extra,variantKey:'standard',quantity:1}];
  const b=defaultMenuOrderSelection(entry);assert.equal(quoteMenuOrder(graph,a).unitUsd,0.3);assert.equal(quoteMenuOrder(graph,b).unitUsd,0.1);
});
import { approvedMenu, approvedMenuIds, approvedUntrackedRecipe } from '../../scripts/data/muerdeme-menu-20261202.ts';
import { burgerFriesOptions, selectBurgerFries } from '../../src/lib/brands/burger-fries-options.ts';
import { buildMenuStockSnapshot, menuStockSignature } from '../../src/lib/brands/inventory-menu.ts';
import { parseMenuDocument } from '../../src/lib/brands/menu-model.ts';
import { prepareApprovedMenuSql } from '../../scripts/prepare-muerdeme-menu-20261202.ts';

const approvedGraph = { salesEnabled: false, entries: approvedMenu.map((e, i) => ({ ...e, revision: 1,
  updatedAt: '2026-12-02T12:00:00Z', productId: e.document.kind === 'extra' ? null : 500 + i })) };
const approvedRecipes = approvedGraph.entries.flatMap(e => e.document.variants.map(v => ({
  entryId: e.entryId, variantKey: v.key, revision: 1, signature: menuStockSignature(e.document.kind, v), document: approvedUntrackedRecipe,
})));

test('approved real menu contains five burgers, two extras and 120 g fries; all prices are explicit', () => {
  assert.equal(approvedMenu.length, 8);
  const expected = [[5.99, 7.99], [5.49, 7.49], [5.49, 7.49], [5.49, 7.49], [6.99, 8.99]];
  for (const e of approvedMenu) assert.deepEqual(parseMenuDocument(e.document), e.document);
  approvedMenu.filter(e => e.document.kind === 'burger').forEach((e, index) => {
    assert.deepEqual(e.document.variants.map(v => v.priceUsd), [...expected[index], ...expected[index].map(p => Number((p + 1).toFixed(2)))]);
    assert.equal(burgerFriesOptions(e.document)?.length, 2);
  });
  const pork = approvedMenu.find(e => e.entryId === approvedMenuIds.porkStyle)!;
  for (const v of pork.document.variants) {
    assert.ok(v.burger!.ingredients.some(i => i.key === 'beef' && !i.removable));
    assert.ok(v.burger!.ingredients.some(i => i.key === 'cheese'));
    assert.ok(v.burger!.ingredients.some(i => i.key === 'pork'));
  }
});

test('optional fries belong to their burger, add exactly USD 1 and preserve that burger customizations', () => {
  const e = approvedGraph.entries.find(e => e.entryId === approvedMenuIds.muerdeme)!;
  const options = burgerFriesOptions(e.document)!;
  const plain = defaultMenuOrderSelection(e);
  assert.deepEqual(plain.extras, []); assert.deepEqual(plain.removed, []);
  assert.equal(quoteMenuOrder(approvedGraph, plain).unitUsd, 5.99);
  const edited = { ...plain, removed: ['onion'], extras: [{ entryId: approvedMenuIds.bacon, variantKey: 'standard', quantity: 1 }] };
  const withFries = selectBurgerFries(edited, options[0], true);
  assert.equal(quoteMenuOrder(approvedGraph, withFries).unitUsd, 7.99);
  assert.deepEqual(withFries.removed, ['onion']); assert.deepEqual(withFries.extras, edited.extras);
  assert.equal(quoteMenuOrder(approvedGraph, plain).unitUsd, 5.99, 'another hamburger must not change');
  const double = selectBurgerFries(withFries, options[1], true);
  assert.equal(quoteMenuOrder(approvedGraph, double).unitUsd, 9.99);
  assert.deepEqual(double.removed, ['onion']);
  assert.equal(quoteMenuOrder(approvedGraph, selectBurgerFries(double, options[1], false)).unitUsd, 8.99);
  const fries = approvedGraph.entries.find(e => e.entryId === approvedMenuIds.fries)!;
  assert.equal(quoteMenuOrder(approvedGraph, defaultMenuOrderSelection(fries)).unitUsd, 2);
});

test('all approved presentations and extras produce clear kitchen instructions without inventory deductions', () => {
  assert.equal(approvedRecipes.length, 23);
  for (const e of approvedGraph.entries.filter(e => e.document.kind !== 'extra')) {
    for (const v of e.document.variants) {
      const selection = defaultMenuOrderSelection(e, v.key);
      if (v.burger) {
        selection.removed = ['onion'];
        selection.extras = v.burger.extras.map(extra => ({ entryId: extra.entryId, variantKey: extra.variantKey, quantity: 1 }));
      }
      const quote = quoteMenuOrder(approvedGraph, selection);
      assert.equal(quote.unitUsd, Number((v.priceUsd! + (v.burger ? 2 : 0)).toFixed(2)));
      const preview = buildMenuStockSnapshot(approvedGraph, quote, approvedRecipes, []);
      assert.equal(preview.status, 'ready'); assert.deepEqual(preview.lines, []); assert.deepEqual(preview.issues, []);
      assert.equal(preview.kitchen.filter(k => k.kind === 'fries').length, v.burger?.includedFries || e.document.kind === 'fries' ? 1 : 0);
      if (v.burger) { assert.equal(preview.kitchen[0].removed.length, 1); assert.equal(preview.kitchen[0].extras.length, 2); }
    }
  }
});

test('legacy, ambiguous or physically different variants retain the original presentation selector', () => {
  const document = structuredClone(approvedMenu.find(e => e.entryId === approvedMenuIds.muerdeme)!.document);
  document.variants[2].burger!.ingredients.push({ key: 'other', label: 'Otro ingrediente', removable: true });
  assert.equal(burgerFriesOptions(document), null);
  const ambiguous = structuredClone(approvedMenu.find(e => e.entryId === approvedMenuIds.muerdeme)!.document);
  ambiguous.variants.push({ ...structuredClone(ambiguous.variants[2]), key: 'duplicate' });
  assert.equal(burgerFriesOptions(ambiguous), null);
  assert.equal(burgerFriesOptions(approvedMenu[2].document), null);
});

test('real menu import defaults to rollback and refuses to overwrite an existing catalogue', () => {
  const sql = prepareApprovedMenuSql('00000000-0000-4000-8000-000000000001');
  assert.match(sql, /rollback;$/); assert.match(sql, /Catalogue is no longer empty/);
  assert.match(sql, /admin_muerdeme_menu_save_v2/); assert.match(sql, /admin_muerdeme_inventory_recipe_save_v1/);
  assert.doesNotMatch(sql, /create table|alter table|update public\.products|sales_enabled\s*=\s*true/i);
  assert.throws(() => prepareApprovedMenuSql("'broken'"), /administrator UUID/);
});
