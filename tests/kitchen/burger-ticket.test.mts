import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedMenu, approvedMenuIds, approvedUntrackedRecipe } from '../../scripts/data/muerdeme-menu-20261202.ts';
import { defaultMenuOrderSelection, quoteMenuOrder, menuQuoteDetailLines, type OrderMenuGraph } from '../../src/lib/brands/order-menu.ts';
import { buildMenuStockSnapshot, menuStockSignature, MUERDEME_STOCK_PREFIX } from '../../src/lib/brands/inventory-menu.ts';
import { getKitchenItemPresentation } from '../../src/lib/kitchen/order-presentation.ts';
import { groupKitchenTicketItems, kitchenBurgerOrderSummary, burgerExtraScope } from '../../src/lib/kitchen/burger-ticket.ts';

export function realBurger(id: number, options: { name?: string; variant?: string; removed?: string[]; bacon?: boolean; note?: string; play?: string; tasting?: boolean } = {}) {
  const graph: OrderMenuGraph = { salesEnabled: true, entries: approvedMenu.map((entry, i) => ({
    ...structuredClone(entry), revision: 1, updatedAt: '', productId: i + 200,
  })) };
  const entry = graph.entries.find(e => e.document.name === (options.name ?? 'Oklahoma'))!;
  const selection = defaultMenuOrderSelection(entry, options.variant ?? 'double_fries');
  selection.removed = options.removed ?? [];
  if (options.bacon) selection.extras = [{ entryId: approvedMenuIds.bacon, variantKey: 'standard', quantity: 1 }];
  if (options.tasting) selection.tastingAdvisorId = '00000000-0000-4000-8000-000000000001';
  const quote = quoteMenuOrder(graph, selection);
  const recipes = graph.entries.flatMap(e => e.document.variants.map(v => ({
    entryId: e.entryId, variantKey: v.key, revision: 1,
    signature: menuStockSignature(e.document.kind, v), document: approvedUntrackedRecipe,
  })));
  const snapshot = buildMenuStockSnapshot(graph, quote, recipes, []);
  assert.equal(snapshot.status, 'ready');
  const notes = [...menuQuoteDetailLines(quote), MUERDEME_STOCK_PREFIX + JSON.stringify(snapshot), options.note ?? ''].join('\n');
  const input = { qty: 1, name: quote.title, notes, unitsPerService: 0 };
  const item = { id, qty: 1, name: quote.title, crmPlayName: options.play ?? null, presentation: getKitchenItemPresentation(input) };
  return { item, input, quote, snapshot };
}

export function tenOklahomas() {
  return Array.from({ length: 10 }, (_, i) => realBurger(i + 1,
    i < 6 ? {} : i < 8 ? { removed: ['cheese'] } : { bacon: true }).item);
}

test('approved 10 Oklahoma become 6 / 2 without cheese / 2 with bacon without multiplying saved quantities', () => {
  const items = tenOklahomas();
  const before = structuredClone(items);
  const rows = groupKitchenTicketItems(items);
  assert.deepEqual(rows.map(r => r.quantity), [6, 2, 2]);
  assert.deepEqual(rows.map(r => r.sourceIds), [[1, 2, 3, 4, 5, 6], [7, 8], [9, 10]]);
  assert.equal(rows[0].item.presentation.burgerTicket!.name, 'Oklahoma');
  assert.equal(rows[0].item.presentation.burgerTicket!.variant, 'Doble · 2 carnes de 100 g cada una');
  assert.equal(rows[0].item.presentation.burgerTicket!.accompaniment, 'Con papas · 120 g por hamburguesa');
  assert.deepEqual(rows[1].item.presentation.burgerTicket!.removed, ['Queso americano']);
  assert.deepEqual(rows[2].item.presentation.burgerTicket!.extras, [{ label: 'tocineta', quantity: 1 }]);
  assert.equal(kitchenBurgerOrderSummary(items), '10 hamburguesas · 10 porciones de papas');
  assert.equal(burgerExtraScope(1, 2), '1 extra por hamburguesa · 2 extras en total');
  assert.equal(items.reduce((n, i) => n + i.presentation.preparedUnits, 0), 20);
  assert.deepEqual(items, before);
});

test('all ten identical burgers consolidate into a single quantity of ten', () => {
  const rows = groupKitchenTicketItems(Array.from({ length: 10 }, (_, i) => realBurger(i).item));
  assert.equal(rows.length, 1); assert.equal(rows[0].quantity, 10);
});

test('the order in which identical removals were selected does not split a preparation group', () => {
  const a = realBurger(1, { removed: ['cheese', 'onion'] }).item;
  const b = realBurger(2, { removed: ['onion', 'cheese'] }).item;
  assert.equal(groupKitchenTicketItems([a, b]).length, 1);
  assert.equal(groupKitchenTicketItems([a, b])[0].quantity, 2);
});

test('real burger names survive without the commercial brand prefix, including Muérdeme itself', () => {
  for (const name of ['Muérdeme', 'Cheeseburger', 'Oklahoma', 'Big Tasty', 'Pork Style']) {
    assert.equal(realBurger(1, { name }).item.presentation.burgerTicket!.name, name);
  }
  assert.deepEqual(realBurger(1, { name: 'Big Tasty', removed: ['pickles'] }).item.presentation.burgerTicket!.removed, ['Pepinillos']);
});

test('different meat size, accompaniment, removals, extras, recipient notes and plays never merge', () => {
  const variants = [{}, { variant: 'single_fries' }, { variant: 'double' }, { removed: ['cheese'] }, { bacon: true },
    { note: 'Para: Ana' }, { note: 'Para: Luis' }, { play: 'Loyal septiembre 2026' }, { tasting: true }];
  const items = variants.map((options, i) => realBurger(i, options).item);
  assert.equal(groupKitchenTicketItems(items).length, variants.length);
  assert.deepEqual(items[5].presentation.burgerTicket!.notes, ['Para: Ana']);
  assert.match(items[8].presentation.burgerTicket!.notes.join(' '), /Obsequio de campaña/);
  assert.equal(items[2].presentation.burgerTicket!.accompaniment, 'Sin papas');
});

test('grouping is recomputed after Master changes a single burger', () => {
  const items = Array.from({ length: 10 }, (_, i) => realBurger(i).item);
  items[9] = realBurger(9, { removed: ['cheese'] }).item;
  assert.deepEqual(groupKitchenTicketItems(items).map(r => r.quantity), [9, 1]);
});

test('saved label and recipe revision are authoritative, not the current approved catalog', () => {
  const original = realBurger(1);
  const changed = structuredClone(original.snapshot);
  changed.kitchen[0].label = 'Oklahoma guardada · Doble anterior';
  changed.recipeRevisions[original.quote.selection.entryId + ':double_fries'] = 2;
  const notes = [...menuQuoteDetailLines(original.quote), MUERDEME_STOCK_PREFIX + JSON.stringify(changed)].join('\n');
  const presentation = getKitchenItemPresentation({ ...original.input, notes });
  assert.equal(presentation.burgerTicket!.name, 'Oklahoma guardada');
  assert.equal(presentation.burgerTicket!.variant, 'Doble anterior');
  assert.equal(groupKitchenTicketItems([original.item, { ...original.item, id: 2, presentation }]).length, 2);
});

test('missing receipts, invalid outer quantities and review warnings cannot become confirmed grouped burgers', () => {
  const { input, quote, item } = realBurger(1);
  for (const broken of [{ ...input, qty: 10 }, { ...input, notes: menuQuoteDetailLines(quote).join('\n') }]) {
    const presentation = getKitchenItemPresentation(broken);
    assert.ok(presentation.quantityWarning); assert.equal(presentation.burgerTicket, undefined);
  }
  const warning = { ...item, presentation: { ...item.presentation, quantityWarning: 'Revisar' } };
  assert.equal(groupKitchenTicketItems([warning, { ...warning, id: 2 }]).length, 2);
  assert.equal(kitchenBurgerOrderSummary([warning]), null);
});

test('VIVO packs and mixed orders keep their existing per-item contract', () => {
  const pack = { id: 70, qty: 2, name: 'Single Pack', crmPlayName: null,
    presentation: getKitchenItemPresentation({ qty: 2, name: 'Single Pack', notes: null, unitsPerService: 10 }) };
  const rows = groupKitchenTicketItems([pack, { ...pack, id: 71 }, realBurger(1).item]);
  assert.equal(rows.length, 3); assert.strictEqual(rows[0].item, pack);
  assert.equal(kitchenBurgerOrderSummary(rows.map(r => r.item)), null);
});

test('different receipts for the same preparation can group without losing their line IDs', () => {
  const a = realBurger(1), b = realBurger(2);
  b.snapshot.certificateId = '00000000-0000-4000-8000-000000000002';
  b.item.presentation = getKitchenItemPresentation({ ...b.input,
    notes: [...menuQuoteDetailLines(b.quote), MUERDEME_STOCK_PREFIX + JSON.stringify(b.snapshot)].join('\n') });
  assert.deepEqual(groupKitchenTicketItems([a.item, b.item]).map(r => r.sourceIds), [[1, 2]]);
});
