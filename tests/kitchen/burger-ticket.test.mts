import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedMenu, approvedMenuIds, approvedUntrackedRecipe } from '../../scripts/data/muerdeme-menu-20261202.ts';
import { defaultMenuOrderSelection, quoteMenuOrder, menuQuoteDetailLines, type OrderMenuGraph } from '../../src/lib/brands/order-menu.ts';
import { buildMenuStockSnapshot, menuStockSignature, MUERDEME_STOCK_PREFIX } from '../../src/lib/brands/inventory-menu.ts';
import { getKitchenItemPresentation } from '../../src/lib/kitchen/order-presentation.ts';
import { groupKitchenTicketItems, kitchenBurgerOrderSummary, burgerExtraScope } from '../../src/lib/kitchen/burger-ticket.ts';
import { compactMenuWhatsAppLines } from '../../src/lib/orders/muerdeme-whatsapp.ts';
import { buildLiveOrderWhatsAppSummary } from '../../src/lib/orders/live-whatsapp-summary.ts';
import { orderMenuGraph, ids } from '../brands/order-menu-fixtures.ts';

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

function deliveryItem(name = 'Delivery 3') {
  return { id: 19071, qty: 1, name, crmPlayName: null,
    presentation: getKitchenItemPresentation({ qty: 1, name, notes: null, unitsPerService: 0 }) };
}

// Reconstruct the audited preparation of 4766 without customer data or live writes.
export function order4766Items() {
  return [
    realBurger(19068, { name: 'Muérdeme', variant: 'single_fries' }).item,
    realBurger(19069, { name: 'Muérdeme', variant: 'single_fries' }).item,
    realBurger(19070, { name: 'Oklahoma', variant: 'single' }).item,
    deliveryItem(),
  ];
}

test('4766 keeps 3 burgers and 2 fries in its summary despite Delivery 3, without changing saved quantities', () => {
  const items = order4766Items();
  const before = structuredClone(items);
  assert.equal(kitchenBurgerOrderSummary(items), '3 hamburguesas · 2 porciones de papas');
  assert.equal(kitchenBurgerOrderSummary(items.slice(0, 3)), kitchenBurgerOrderSummary(items));
  assert.deepEqual(groupKitchenTicketItems(items).map(row => row.quantity), [2, 1, 1]);
  assert.deepEqual(items.map(item => item.presentation.preparedUnits), [2, 2, 1, 0]);
  assert.deepEqual(items, before);
});

test('delivery services in any position do not count as burgers or suppress singular and no-fries summaries', () => {
  for (const name of ['Delivery', 'Delivery 1', 'Delivery 3', 'Envío', 'Envio', 'Entrega']) {
    const delivery = deliveryItem(name);
    for (const variant of ['single', 'single_fries']) {
      const burger = realBurger(1, { variant }).item;
      const expected = variant === 'single' ? '1 hamburguesa · sin papas' : '1 hamburguesa · 1 porción de papas';
      assert.equal(kitchenBurgerOrderSummary([delivery, burger]), expected);
      assert.equal(kitchenBurgerOrderSummary([burger, delivery]), expected);
    }
    assert.equal(kitchenBurgerOrderSummary([delivery]), null);
  }
  assert.equal(kitchenBurgerOrderSummary([]), null);
});

test('delivery exclusion never hides food, unverified quantities or mixed-order content', () => {
  const burger = realBurger(1).item;
  const delivery = deliveryItem();
  const others = [
    { ...delivery, presentation: { ...delivery.presentation, quantityWarning: 'Revisar' } },
    { ...delivery, presentation: { ...delivery.presentation, totalUnits: 1, preparedUnits: 1 } },
    { ...delivery, presentation: { ...delivery.presentation, brand: 'muerdeme' as const } },
    ...['Single Pack', 'Agua', 'Salsa Tártara', 'Papas fritas'].map(name => ({
      ...delivery, name, presentation: getKitchenItemPresentation({ qty: 1, name, notes: null, unitsPerService: 1 }),
    })),
  ];
  for (const item of others) assert.equal(kitchenBurgerOrderSummary([burger, item, delivery]), null);
  assert.equal(kitchenBurgerOrderSummary([{ ...burger, qty: 2 }, delivery]), null);
  assert.equal(kitchenBurgerOrderSummary([
    { ...burger, presentation: { ...burger.presentation, quantityWarning: 'Revisar' } }, delivery,
  ]), null);
});

test('WhatsApp groups the same 6/2/2 preparations as Kitchen, prices each group and keeps VIVO lines', () => {
  const burgers = Array.from({length: 10}, (_, i) => realBurger(i,
    i < 6 ? {} : i < 8 ? {removed: ['cheese']} : {bacon: true}));
  const result = buildLiveOrderWhatsAppSummary({
    order: {id: 23, total_usd: 88.9, total_bs_snapshot: 80010, extra_fields: {pricing: {fx_rate: 900}}},
    items: [...burgers.map(({input, quote}) => ({qty: 1, product_name_snapshot: quote.title,
      notes: input.notes, line_total_usd: quote.unitUsd})),
      {qty: 1, product_name_snapshot: 'Mini Tequeños', line_total_usd: 2, notes: ''}],
    finance: {order_id: 23, pending_usd: 88.9, confirmed_paid_usd: 0, pending_reports_count: 0,
      client_fund_used_usd: 0, total_usd: 88.9, total_bs: 80010},
    calculated_at: '2026-12-04T12:00:00Z',
  });
  assert.match(result, /6 Oklahoma doble \(2 × 100 g\), con papas \(120 g\): \$50\.94/);
  assert.match(result, /2 Oklahoma doble[^\n]+\$16\.98\n    - Sin Queso americano/);
  assert.match(result, /2 Oklahoma doble[^\n]+\$18\.98\n    - Extra por hamburguesa: tocineta/);
  assert.match(result, /1 Mini Tequeños: \$2\.00/);
  assert.match(result, /\*TOTAL USD:\* \$88\.90/);
  assert.doesNotMatch(result, /@muerdeme|recipeRevisions|Incluye:|Extra de tocineta|Muérdeme · Oklahoma/);
});

test('the saved quote and the kitchen ticket give the same tasting, sides, removals, notes and extras', () => {
  const { input, quote } = realBurger(1, { name: 'Muérdeme', bacon: true, tasting: true, removed: ['cheese'], note: 'Para Ana' });
  const base = { text: 'original', qty: 1, totalUsd: 1 };
  const draft = { ...base, detailLines: [...menuQuoteDetailLines(quote), 'Para Ana'] };
  const live = { ...base, detailLines: input.notes.split('\n') };
  assert.deepEqual(compactMenuWhatsAppLines([live]), compactMenuWhatsAppLines([draft]));
  const [row] = compactMenuWhatsAppLines([live]);
  assert.equal(row.text, '- 1 Muérdeme doble (2 × 100 g), con papas (120 g) · Degustación: $1.00');
  assert.deepEqual(row.detailLines, ['Sin Queso americano', 'Extra: tocineta', 'Para Ana']);
  assert.equal(compactMenuWhatsAppLines([live, { ...live, totalUsd: 0 }]).length, 2);
  assert.equal(compactMenuWhatsAppLines([live, {...live, detailLines: [...live.detailLines, 'Para Luis']}]).length, 2);
});

test('a combo keeps each change with its own burger and the beverage inside the combo price', () => {
  const graph = orderMenuGraph();
  const entry = graph.entries.find(e => e.entryId === ids.combo)!;
  const selection = defaultMenuOrderSelection(entry);
  selection.slots[0].removed = ['sauce'];
  selection.slots[1].extras = [{entryId: ids.extra, variantKey: 'standard', quantity: 2}];
  const quote = quoteMenuOrder(graph, selection);
  const [row] = compactMenuWhatsAppLines([{text: 'combo', qty: 1, totalUsd: quote.unitUsd, detailLines: menuQuoteDetailLines(quote)}]);
  assert.match(row.detailLines![0], /Hamburguesas 1: .* · Sin /);
  assert.match(row.detailLines![1], /Hamburguesas 2: .* · Extra: 2 × /);
  assert.ok(row.detailLines!.some(line => line.includes('Bebida 1:')));
  assert.match(row.text, /\$16\.50$/);
});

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
