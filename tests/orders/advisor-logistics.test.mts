import assert from 'node:assert/strict';
import test from 'node:test';
import { isAdvisorLogisticsEdit, scheduleTime12 } from '../../src/lib/orders/advisor-logistics.ts';

const draft = [
  { persistedOrderItemId: 1, qty: 1, source_price_amount: 117, editable_detail_lines: ['@sel|212|73', '@sel|193|25'] },
  { persistedOrderItemId: 2, qty: 1, source_price_amount: 0, editable_detail_lines: [] },
];
const before = { clientId: 1, fulfillment: 'delivery', fxRate: '950', hasInvoice: false,
  deliveryTime12: '7:30 AM', deliveryAddress: 'Colegio', deliveryGpsUrl: '', totalUsd: 117 };
const after = { ...before, deliveryTime12: '8:05 AM', deliveryGpsUrl: 'gps', deliveryAddress: 'Colegio, puerta 1' };
const snapshot = JSON.stringify(draft);

test('event stored with 24h schedule, midnight and noon', () => {
  assert.equal(scheduleTime12('07:30'), '7:30 AM');
  assert.equal(scheduleTime12('00:01'), '12:01 AM');
  assert.equal(scheduleTime12('12:00'), '12:00 PM');
  assert.equal(scheduleTime12('19:05:00'), '7:05 PM');
  assert.equal(scheduleTime12('24:00'), null);
  assert.equal(scheduleTime12(null), null);
});

test('logistics only retains the approved event, free delivery and all item metadata', () => {
  for (const change of [after, { deliveryTime12: '8:00 AM' }, { deliveryDate: '2026-12-16' },
    { deliveryGpsUrl: 'gps' }, { deliveryAddress: 'Puerta 2' }, { receiverPhone: '55' },
    { receiverName: 'Nueva persona' }, { orderNote: 'Tocar timbre' }, { isAsap: true }]) {
    assert.equal(isAdvisorLogisticsEdit(before, { ...before, ...change, totalUsd: 118 }, snapshot, draft, false), true);
  }
  assert.equal(isAdvisorLogisticsEdit(before, before, snapshot, draft, false), false);
});

test('financial, attribution, document and modality edits do not take the logistics route', () => {
  for (const change of [{ clientId: 2 }, { fulfillment: 'pickup' }, { fxRate: '1000' }, { hasInvoice: true },
    { discountPct: '15' }, { paymentMethod: 'cash_usd' }]) {
    assert.equal(isAdvisorLogisticsEdit(before, { ...after, ...change }, snapshot, draft, false), false);
  }
  assert.equal(isAdvisorLogisticsEdit(before, after, snapshot, draft, true), false);
});

test('even a simultaneous GPS change cannot hide edits to pieces, prices, identity, benefits or delivery', () => {
  for (const change of [{ qty: 2 }, { persistedOrderItemId: 7 }, { source_price_amount: 0 },
    { editable_detail_lines: ['@sel|212|72'] }, { crm_benefit: { playMemberId: 3 } }, { reward: { grantId: 4 } }]) {
    assert.equal(isAdvisorLogisticsEdit(before, after, snapshot, [{ ...draft[0], ...change }, draft[1]], false), false);
  }
  assert.equal(isAdvisorLogisticsEdit(before, after, snapshot, draft.slice(0, 1), false), false);
  assert.equal(isAdvisorLogisticsEdit(before, after, snapshot, [...draft, draft[0]], false), false);
});
