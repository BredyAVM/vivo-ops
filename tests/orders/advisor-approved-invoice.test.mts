import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { advisorApprovedPriceEvidence } from '../../src/lib/orders/advisor-approved-price.ts';
import { storedApprovedPriceLine } from '../../src/lib/orders/approved-price-preservation.ts';

const event = storedApprovedPriceLine({
  id: 18680, product_id: 105, qty: 1, pricing_origin_currency: 'USD', pricing_origin_amount: 137.25,
  admin_price_override_usd: 137.25, admin_price_override_reason: 'Precio negociado del evento',
  notes: '60 combitos\n@sel|212|60\n@sel|198|60\n@sel|213|60\n@sel|214|60',
  unit_price_usd_snapshot: 137.25, line_total_usd: 137.25,
  unit_price_bs_snapshot: 128597.76, line_total_bs_snapshot: 128597.76,
});

test('4636 event and included zero-price delivery retain exact approval evidence', () => {
  const evidence = advisorApprovedPriceEvidence(event, event)!;
  assert.equal(evidence.admin_price_override_usd, 137.25);
  assert.equal(evidence.line_total_usd, 137.25);
  assert.equal(evidence.line_total_bs_snapshot, 128597.76);
  const delivery = { ...event, productId: 217, sourcePriceAmount: 0, adminPriceOverrideUsd: 0,
    unitPriceUsdSnapshot: 0, lineTotalUsd: 0, unitPriceBsSnapshot: 0, lineTotalBsSnapshot: 0 };
  assert.equal(advisorApprovedPriceEvidence(delivery, delivery)?.admin_price_override_usd, 0);
});

for (const change of [
  { orderItemId: null }, { orderItemId: 999 }, { productId: 5 }, { qty: 2 },
  { sourcePriceCurrency: 'VES' }, { sourcePriceAmount: 100 },
  { editableDetailLines: ['Otra composición'] }, { crmPlayMemberId: 1 },
]) test(`cannot inherit approval through changed terms ${JSON.stringify(change)}`, () => {
  assert.equal(advisorApprovedPriceEvidence({ ...event, ...change }, event), null);
});

test('browser approval metadata never grants or changes an approval', () => {
  assert.equal(advisorApprovedPriceEvidence(event, undefined), null);
  assert.equal(advisorApprovedPriceEvidence(event, { ...event, adminPriceOverrideUsd: null }), null);
  assert.equal(advisorApprovedPriceEvidence({ ...event, adminPriceOverrideUsd: 1 } as typeof event, event)?.admin_price_override_usd, 137.25);
});

test('server uses persisted approval before normal pricing and retains event commission metadata', () => {
  const source = readFileSync(new URL('../../src/app/app/advisor/new/actions.ts', import.meta.url), 'utf8');
  const edit = source.slice(source.indexOf('export async function replaceAdvisorOrderItemsAction'));
  assert.ok(edit.indexOf('advisorApprovedPriceEvidence(') < edit.indexOf('preservedAgreedPriceSnapshot('));
  assert.match(edit, /nextExtraFields\.event_budget = extraFields\.event_budget/);
  assert.match(edit, /Object\.assign\(itemsPayload\[index\], approved\)/);
});
