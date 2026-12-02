import test from 'node:test';
import assert from 'node:assert/strict';
import { expandEventPack, mergeEventPhysicalComponents, resolveEventPackSelections, type EventPackConfiguration } from '../../src/lib/events/event-pack-configuration.ts';
import { readEventBudgetPayload } from '../../src/lib/events/event-budget.ts';

const config: EventPackConfiguration = { productId: 61, name: 'Single Pack (6 und)', pieces: 6, options: [
  ...[5, 11, 17].map(productId => ({ productId, name: `Pieza ${productId}`, quantity: 1, mode: 'selectable' as const, required: true, countsAsPiece: true })),
  { productId: 2, name: 'Salsa 1oz', quantity: 1, mode: 'fixed', required: false, countsAsPiece: false },
] };
const selections = [{ productId: 5, qty: 2 }, { productId: 11, qty: 2 }, { productId: 17, qty: 2 }, { productId: 2, qty: 1 }];
const component = { productId: 61, productName: config.name, qty: 3, preparationMode: 'kitchen' as const, selections };

test('per-pack composition expands into physical units, including a separate sauce', () => {
  for (const count of [1, 3, 68, 121, 186]) {
    const expanded = expandEventPack({ ...component, qty: count }, config);
    assert.deepEqual(expanded.map(part => [part.productId, part.qty]), [[5, 2 * count], [11, 2 * count], [17, 2 * count], [2, count]]);
    assert.ok(expanded.every(part => part.preparationMode === 'kitchen'));
  }
  assert.equal(component.qty, 3);
  assert.equal(selections[0].qty, 2);
});

test('missing, excessive, fractional, repeated and foreign selections cannot produce an event', () => {
  for (const parts of [[], selections.slice(1), [...selections, { productId: 999, qty: 1 }], [...selections, selections[0]],
    selections.map(part => part.productId === 5 ? { ...part, qty: 3 } : part),
    selections.map(part => ({ ...part, qty: -1 })), selections.map(part => ({ ...part, qty: 1.5 })),
    selections.map(part => part.productId === 2 ? { ...part, qty: 2 } : part)]) assert.throws(() => resolveEventPackSelections(parts, config));
  for (const qty of [0, -1, 1.5, NaN, Infinity, 1000000]) assert.throws(() => expandEventPack({ ...component, qty }, config));
});

test('sauce is optional unless the catalog requires it; it never counts as one of the six pieces', () => {
  assert.equal(resolveEventPackSelections(selections.filter(part => part.productId !== 2), config).length, 3);
  const required = { ...config, options: config.options.map(option => option.productId === 2 ? { ...option, required: true } : option) };
  assert.equal(resolveEventPackSelections(selections.filter(part => part.productId !== 2), required).find(part => part.productId === 2)?.qty, 1);
  assert.throws(() => resolveEventPackSelections(selections.map(part => part.productId === 2 ? { ...part, qty: 0 } : part), required));
});

test('physical totals merge different pack recipes and standalone products without losing units', () => {
  const expanded = expandEventPack(component, config);
  const totals = mergeEventPhysicalComponents([...expanded, ...expanded, { productId: 5, productName: 'Pieza', qty: 4, preparationMode: 'kitchen' }]);
  assert.equal(totals.find(part => part.productId === 5)?.qty, 16);
  assert.equal(totals.find(part => part.productId === 2)?.qty, 6);
  assert.throws(() => mergeEventPhysicalComponents([...expanded, { ...expanded[0], preparationMode: 'on_site' }]));
  assert.throws(() => mergeEventPhysicalComponents([{ ...expanded[0], qty: 999999 }, expanded[0]]));
});

test('drafts retain logical pack configuration and physical totals separately; legacy payloads remain readable', () => {
  const payload = { event_budget: { kind: 'admin_event_budget', negotiated_amount: 90, commission_mode: 'fixed_item', commission_value: 5,
    components: [{ product_id: 5, product_name: 'Mini', qty: 6, preparation_mode: 'kitchen' }],
    configured_components: [{ product_id: 61, product_name: config.name, qty: 3, preparation_mode: 'kitchen', selections: selections.map(part => ({ product_id: part.productId, qty: part.qty })) }] } };
  const before = JSON.stringify(payload), data = readEventBudgetPayload(payload)!;
  assert.equal(data.components[0].qty, 6);
  assert.equal(data.configuredComponents?.[0].qty, 3);
  assert.deepEqual(data.configuredComponents?.[0].selections?.map(part => [part.productId, part.qty]), selections.map(part => [part.productId, part.qty]));
  assert.equal(data.commissionValue, 5);
  assert.equal(data.negotiatedAmount, 90);
  assert.equal(JSON.stringify(payload), before);
  const legacy = readEventBudgetPayload({ event_budget: { kind: 'admin_event_budget', components: payload.event_budget.components } })!;
  assert.equal(legacy.configuredComponents, undefined);
  assert.equal(legacy.components[0].qty, 6);
});
