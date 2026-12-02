import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { catalogFamilies, productCatalogFamily, catalogSearchText } from '../../src/lib/orders/catalog-families.ts';
import { orderMenuGraph, ids } from './order-menu-fixtures.ts';
import { defaultMenuOrderSelection, quoteMenuOrder } from '../../src/lib/brands/order-menu.ts';

const require = createRequire(import.meta.url);
const graph = orderMenuGraph();
const source = readFileSync('src/components/orders/OrderProductCatalog.tsx', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
type Node = { type: unknown; props: Record<string, any> };
function driver({ paginated = false, fail = false, disabled = false } = {}) {
  const slots: any[] = [], effects: (() => void)[] = []; let cursor = 0;
  const reads: string[] = [], selections: number[] = [], additions: unknown[] = [];
  let shouldFail = fail;
  const hooks = {
    useState(initial: unknown) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value: any) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial: unknown) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect(fn: () => (() => void) | void, deps: unknown[]) { const i = cursor++; const previous = slots[i];
      if (!previous || deps.some((value, n) => value !== previous.deps[n])) { previous?.cleanup?.(); slots[i] = { deps }; effects.push(() => { slots[i].cleanup = fn(); }); } },
  };
  function Configurator() { return null; }
  const module = { exports: {} as any };
  const actions = {
    async searchMuerdemeOrderMenu(_q: string, _k: string, page: number) {
      reads.push(`index:${page}`); if (shouldFail) throw Error('offline');
      const rows = [
        { entryId: ids.burger, productId: 501, name: 'Muérdeme', kind: 'burger', fromUsd: 5.99 },
        { entryId: ids.fries, productId: 502, name: 'Papas fritas', kind: 'fries', fromUsd: 2 },
      ];
      return { rows: paginated ? [rows[page - 1]] : rows, page, hasNext: paginated && page === 1, salesEnabled: false };
    },
    async loadMuerdemeOrderMenu(id: string) { reads.push(`graph:${id}`); return graph; },
  };
  new Function('require', 'exports', 'module', compiled)((name: string) => {
    if (name === 'react') return hooks;
    if (name === 'next/dynamic') return { default: () => Configurator };
    if (name === '@/lib/brands/order-menu-actions') return actions;
    if (name === '@/lib/brands/order-menu') return { defaultMenuOrderSelection };
    if (name === '@/lib/orders/catalog-families') return { catalogFamilies, catalogSearchText };
    return require(name);
  }, module.exports, module);
  const allChoices = [
    { id: 1, name: 'Mini tequeños fritos', family: 'fried', price: 'US$ 14' },
    { id: 2, name: 'Malta de lata', family: 'beverages', price: 'US$ 1' },
    { id: 3, name: 'Salsa tártara', family: 'sauces', price: 'US$ 1' },
    { id: 4, name: 'Delivery 1', family: 'delivery', price: 'US$ 2' },
    { id: 5, name: 'Single Pack (6 UND)', family: 'packs', price: 'US$ 4' },
    { id: 6, name: 'Combo Baby', family: 'packs', price: 'US$ 20' },
    { id: 7, name: 'Mini tequeños crudos', family: 'other', price: 'US$ 10' },
    { id: 8, name: 'Dondy de obsequio', family: 'other', price: 'US$ 0' },
  ];
  const props: any = { choices: allChoices, query: '', disabled,
    onQueryChange(value: string) { props.query = value; props.choices = allChoices.filter(row => catalogSearchText(row.name).includes(catalogSearchText(value))); },
    onSelect(id: number) { selections.push(id); }, onAdd(...args: unknown[]) { additions.push(args); }, onEditDone() { props.edit = null; },
  };
  const render = () => { cursor = 0; const tree = module.exports.default(props); while (effects.length) effects.shift()!(); return tree; };
  const nodes = (value: any): Node[] => !value || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(nodes) : [value, ...nodes(value.props?.children)];
  const text = (value: any): string => value == null ? '' : Array.isArray(value) ? value.map(text).join('') : typeof value === 'object' ? text(value.props?.children) : String(value);
  const find = (predicate: (n: Node) => boolean) => { const node = nodes(render()).find(predicate); assert.ok(node, 'Expected control'); return node; };
  const button = (label: string) => find(n => n.type === 'button' && text(n) === label);
  const click = (label: string) => { const n = button(label); assert.ok(!n.props.disabled); n.props.onClick(); };
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); render(); };
  const search = (value: string) => find(n => n.type === 'input').props.onChange({ target: { value } });
  return { render, nodes, text, find, button, click, settle, search, reads, selections, additions, props, Configurator, recover: () => { shouldFail = false; } };
}

test('compact families separate fried products from packs and route raw products, fries and gifts to Others', () => {
  for (const [name, group, type, expected] of [
    ['Dondy (1 UND)', null, 'product', 'fried'], ['Bombys Pre-Fritos', null, 'product', 'prefried'],
    ['Mini Tequeños Crudos', null, 'product', 'other'], ['Nuevo refresco', 'beverages', 'product', 'beverages'],
    ['Salsa tártara 5 oz', null, 'product', 'sauces'], ['Plato degustación', null, 'gambit', 'other'],
    ['Single Pack', null, 'combo', 'packs'], ['Delivery 1', null, 'service', 'delivery'],
    ['Vivo Box XXL', 'fried', 'product', 'packs'], ['Combo Baby', 'fried', 'combo', 'packs'],
    ['Chiqui Mix', 'fried', 'promo', 'packs'], ['Papas fritas', 'fried', 'product', 'other'],
  ]) assert.equal(productCatalogFamily({ name: name!, inventoryGroup: group, type }), expected);
});

test('mount loads no menu, selecting a family loads only the index, and standalone fries are visible', async () => {
  const ui = driver({ paginated: true }); ui.render(); assert.deepEqual(ui.reads, []);
  ui.click('Otros'); await ui.settle();
  assert.deepEqual(ui.reads, ['index:1', 'index:2']);
  assert.ok(ui.text(ui.render()).includes('Papas fritas')); assert.ok(ui.text(ui.render()).includes('Desde US$ 2.00'));
  assert.ok(!ui.text(ui.render()).includes('Mini tequeños fritos'));
  ui.click('Bebidas'); await ui.settle(); assert.equal(ui.reads.length, 2);
  assert.ok(ui.text(ui.render()).includes('Malta de lata')); assert.ok(!ui.text(ui.render()).includes('Papas fritas'));
});

test('quick filters remain compact without hiding raw products, gifts or standalone fries', async () => {
  assert.deepEqual(catalogFamilies.map(([, label]) => label), ['Todos','Hamburguesas','Fritos','Packs y combos','Prefritos','Bebidas','Salsas','Delivery','Otros']);
  const ui = driver(); ui.click('Fritos'); await ui.settle();
  assert.ok(ui.text(ui.render()).includes('Mini tequeños fritos'));
  assert.ok(!ui.text(ui.render()).includes('Single Pack (6 UND)'));
  ui.click('Packs y combos');
  assert.ok(ui.text(ui.render()).includes('Single Pack (6 UND)')); assert.ok(ui.text(ui.render()).includes('Combo Baby'));
  assert.ok(!ui.text(ui.render()).includes('Mini tequeños fritos'));
  ui.click('Otros');
  for (const name of ['Papas fritas','Mini tequeños crudos','Dondy de obsequio']) assert.ok(ui.text(ui.render()).includes(name));
  ui.search('crudos'); await ui.settle(); assert.ok(ui.text(ui.render()).includes('Mini tequeños crudos'));
  ui.search('papas'); await ui.settle(); assert.ok(ui.text(ui.render()).includes('Papas fritas'));
  assert.deepEqual(ui.selections, []); assert.deepEqual(ui.additions, []);
});

test('one search crosses families and accents; switching family clears search without adding an item', async () => {
  const ui = driver(); ui.search('muerdeme'); await ui.settle();
  assert.ok(ui.text(ui.render()).includes('Muérdeme')); assert.ok(!ui.text(ui.render()).includes('Malta de lata'));
  ui.click('Salsas'); assert.equal(ui.props.query, ''); assert.ok(ui.text(ui.render()).includes('Salsa tártara'));
  assert.deepEqual(ui.selections, []); assert.deepEqual(ui.additions, []);
});

test('selection opens recipe on demand; cancel leaves cart intact; confirm preserves exact quote and gate', async () => {
  const ui = driver(); ui.click('Hamburguesas'); await ui.settle();
  ui.find(n => n.type === 'button' && ui.text(n).startsWith('MuérdemeDesde')).props.onClick(); await ui.settle();
  assert.deepEqual(ui.reads, ['index:1', `graph:${ids.burger}`]);
  ui.find(n => n.type === ui.Configurator).props.onCancel(); assert.deepEqual(ui.additions, []);
  ui.click('Hamburguesas'); ui.find(n => n.type === 'button' && ui.text(n).startsWith('MuérdemeDesde')).props.onClick(); await ui.settle();
  const entry = graph.entries.find(e => e.entryId === ids.burger)!;
  const quote = quoteMenuOrder(graph, defaultMenuOrderSelection(entry));
  ui.find(n => n.type === ui.Configurator).props.onConfirm(quote);
  assert.deepEqual(ui.additions, [[quote, graph.salesEnabled]]); assert.deepEqual(ui.selections, []);
});

test('generic selection uses its existing handler, and index failures never hide VIVO', async () => {
  const ui = driver({ fail: true }); ui.click('Todos'); await ui.settle();
  assert.ok(ui.text(ui.render()).includes('No se pudieron cargar'));
  ui.find(n => n.type === 'button' && ui.text(n).startsWith('Mini tequeños fritos')).props.onClick();
  assert.deepEqual(ui.selections, [1]);
  ui.recover(); ui.click('Todos'); await ui.settle(); assert.ok(ui.text(ui.render()).includes('Papas fritas'));
});

test('a placeholder adapter cannot duplicate the menu or expose its generic zero price', async () => {
  const ui = driver(); ui.click('Todos'); await ui.settle();
  ui.props.choices.push({ id: 501, name: 'Unsafe adapter', family: 'burgers', price: 'US$ 0' });
  assert.ok(!ui.text(ui.render()).includes('Unsafe adapter')); assert.ok(ui.text(ui.render()).includes('Muérdeme'));
});

test('disabled capture has no interactive family buttons or search and no reads', () => {
  const ui = driver({ disabled: true });
  assert.ok(ui.find(n => n.type === 'input').props.disabled);
  for (const [, label] of catalogFamilies) assert.ok(ui.button(label).props.disabled);
  assert.deepEqual(ui.reads, []);
});

test('editing an existing burger loads its recipe without loading the whole catalogue', async () => {
  const ui = driver(); const entry = graph.entries.find(e => e.entryId === ids.burger)!;
  const quote = quoteMenuOrder(graph, defaultMenuOrderSelection(entry));
  ui.props.edit = { key: 'saved-line', quote }; ui.render(); await ui.settle();
  assert.deepEqual(ui.reads, [`graph:${ids.burger}`]);
  assert.deepEqual(ui.find(n => n.type === ui.Configurator).props.initial, quote.selection);
  ui.find(n => n.type === ui.Configurator).props.onCancel(); assert.deepEqual(ui.additions, []);
});

test('all capture routes reuse the shared selector/dialog and legacy delivered payment correction is preserved', () => {
  for (const path of ['src/app/app/advisor/new/AdvisorOrderComposer.tsx','src/app/app/counter/CounterQuickSaleWorkspace.tsx','src/app/app/master/ops/MasterOpsOrderEditor.tsx']) {
    const value = readFileSync(resolve(path), 'utf8'); assert.ok(value.includes('<OrderProductCatalog')); assert.ok(value.includes('<ProductConfigurationDialog'));
    assert.ok(!value.includes('<MuerdemeOrderPicker')); assert.ok(!value.includes('setProductActiveIndex'));
  }
  const admin = readFileSync('src/components/orders/OrdersWorkspaceClient.tsx', 'utf8'); assert.ok(admin.includes('<MasterOpsOrderEditor'));
  const legacy = readFileSync('src/app/app/master/dashboard/MasterDashboardClient.tsx', 'utf8');
  assert.ok(legacy.includes('<UnifiedOrderEditor')); assert.ok(legacy.includes("open={createOrderOpen && orderEditorMode === 'edit' && selectedOrder?.status === 'delivered'}"));
});
