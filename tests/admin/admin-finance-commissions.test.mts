import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,export {};', shortCircuit: true };
  if (context.parentURL?.includes('/admin-finance/') && (specifier === './commissions-model' || specifier === './period')) return next(`${specifier}.ts`, context);
  return next(specifier, context);
} });
const { parseCommissionsOverview, commissionPeriodView, normalizeCommissionFilters } = await import('../../src/lib/admin-finance/commissions-model.ts');
const { loadCommissionsOverview } = await import('../../src/lib/admin-finance/commissions-data.ts');
const now = new Date('2026-09-10T16:00:00Z');
const filters = normalizeCommissionFilters({});
function closure(patch: Record<string, unknown> = {}) {
  return { id: 1, period_id: 1, advisor_user_id: 'advisor', advisor_name: 'Asesor', eligible_now: true,
    status: 'closed', gross_commission_usd: 100, payable_usd: 70, gift_deductions_usd: 10,
    manual_deductions_usd: 0, pending_collection_usd: 20, generated_at: now.toISOString(), closed_at: now.toISOString(), paid_at: null,
    snapshot: { version: 2, totals: { grossCommissionUsd: 100, payableUsd: 70 },
      settlement: { formulaVersion: 'advisor-settlement-v1', retainedCommissionUsd: 20, calculationCutoffAt: now.toISOString() },
      commissionWorkflow: { conformity: { status: 'confirmed', confirmedAt: now.toISOString(), recordedByUserId: 'admin' } } }, ...patch };
}
function payload(closures = [closure()], payments: Record<string, unknown>[] = []) {
  return { definitionVersion: 'admin-finance-commissions-v1', asOf: now.toISOString(), paymentLinkBasis: 'legacy_description',
    periodCount: 1, closureCount: closures.length, paymentCount: payments.length,
    periods: [{ id: 1, name: 'Septiembre', date_from: '2026-09-01', date_to: '2026-09-15', status: 'open' }],
    closures, payments, eligibleAdvisorIds: ['advisor'] };
}
function payment(patch: Record<string, unknown> = {}) {
  return { id: 3, description: 'Liquidación de comisión · Cierre 1 · Septiembre · Asesor', amount_usd_equivalent: 70, movement_date: '2026-09-10', ...patch };
}
test('loads one protected read with no recalculation, preserves snapshot amounts', async () => {
  const calls: unknown[] = [];
  const result = await loadCommissionsOverview({ asOf: now, supabase: { async rpc(name, params) { calls.push({ name, params }); return { data: payload(), error: null }; } } });
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  const summary = commissionPeriodView(result.data, filters).summary;
  assert.equal(summary.grossUsd, 100); assert.equal(summary.retainedUsd, 20); assert.equal(summary.conformedUsd, 70);
  assert.equal(summary.pendingUsd, null);
  assert.deepEqual(calls, [{ name: 'admin_finance_commissions_read_v2', params: {} }]);
});
test('preliminary payable is not conformed debt and a paid label is not proof of payment', () => {
  const prelim = commissionPeriodView(parseCommissionsOverview(payload([closure({ status: 'preliminary', closed_at: null })]), now), filters);
  assert.equal(prelim.summary.conformedUsd, 0); assert.equal(prelim.summary.pendingUsd, 0);
  const paid = parseCommissionsOverview(payload([closure({ status: 'paid' })]), now).rows[0];
  assert.equal(paid.pendingUsd, null);
  assert.ok(paid.issues.some(issue => issue.includes('sin abonos suficientes')));
});
test('even matching legacy payment references never certify a zero outstanding balance', () => {
  const result = parseCommissionsOverview(payload([closure({ status: 'paid' })], [payment()]), now);
  assert.equal(result.rows[0].referencedPaidUsd, 70);
  assert.equal(result.rows[0].pendingUsd, null);
  assert.equal(commissionPeriodView(result, filters).summary.pendingUsd, null);
  assert.ok(result.rows[0].issues.some(issue => issue.includes('solo por descripción')));
});

test('structural payments certify their remaining amount without certifying legacy references', () => {
  const linked = { ...payload([closure()], [payment({ amount_usd_equivalent: 30 })]),
    definitionVersion: 'admin-finance-commissions-v2', paymentLinkBasis: 'structural_with_legacy_references',
    linkedPayments: [{ movementId: 3, closureId: 1 }] };
  const overview = parseCommissionsOverview(linked, now);
  assert.equal(overview.rows[0].paymentBasis, 'structural');
  assert.equal(overview.rows[0].pendingUsd, 40);
  assert.equal(commissionPeriodView(overview, filters).summary.pendingUsd, 40);
  assert.equal(overview.rows[0].issues.some(issue => issue.includes('descripción')), false);
  const mixed = { ...linked, paymentCount: 2, payments: [...linked.payments, payment({ id: 4, amount_usd_equivalent: 1 })] };
  assert.equal(parseCommissionsOverview(mixed, now).rows[0].pendingUsd, null);
  for (const links of [undefined, [{ movementId: 999, closureId: 1 }], [{ movementId: 3, closureId: 999 }],
    [{ movementId: 3, closureId: 1 }, { movementId: 3, closureId: 1 }]]) {
    assert.throws(() => parseCommissionsOverview({ ...linked, linkedPayments: links }, now));
  }
});
test('legacy retention uses existing carry rule, missing versioned retention is unavailable not zero', () => {
  const legacy = parseCommissionsOverview(payload([closure({ snapshot: { version: 1 } })]), now).rows[0];
  assert.equal(legacy.retainedUsd, 20); assert.equal(legacy.retainedBasis, 'legacy'); assert.equal(legacy.conformed, false);
  for (const snapshot of [{ version: 3 }, { version: 2, settlement: { formulaVersion: 'advisor-settlement-v1' } }]) {
    assert.equal(parseCommissionsOverview(payload([closure({ snapshot })]), now).rows[0].retainedUsd, null);
  }
});
test('snapshot-column disagreements and invalid conformity prevent certification', () => {
  const c = closure(); c.snapshot.totals.payableUsd = 69;
  const row = parseCommissionsOverview(payload([c]), now).rows[0];
  assert.equal(row.retainedUsd, null); assert.equal(row.conformed, false);
  assert.equal(commissionPeriodView(parseCommissionsOverview(payload([c]), now), filters).summary.conformedUsd, null);
});
test('one period at a time avoids double-counting carry, default never selects a future period over current', () => {
  const data = payload([closure(), closure({ id: 2, period_id: 2 })]);
  data.periods.push({ id: 2, name: 'Futuro', date_from: '2026-10-01', date_to: '2026-10-15', status: 'open' }); data.periodCount++;
  const overview = parseCommissionsOverview(data, now);
  assert.equal(commissionPeriodView(overview, filters).summary.retainedUsd, 20);
  assert.equal(commissionPeriodView(overview, filters).period?.id, 1);
  assert.equal(commissionPeriodView(overview, { ...filters, periodId: 999 }).period, null);
});
test('pre-period setup snapshots never publish false zero commissions for the current period', () => {
  const c = closure({ status: 'preliminary', generated_at: '2026-08-30T16:00:00Z', snapshot: { version: 1 }, gross_commission_usd: 0, payable_usd: 0 });
  const view = commissionPeriodView(parseCommissionsOverview(payload([c]), now), filters);
  assert.equal(view.summary.grossUsd, null); assert.equal(view.summary.retainedUsd, null);
  assert.equal(view.missingCurrentAdvisors, 1); assert.equal(view.rows[0].calculationBeforePeriod, true);
});
test('inactive preliminary excluded, inactive finalized preserved; missing current advisor calculation explicit', () => {
  const data = payload([closure({ eligible_now: false, status: 'preliminary' })]); data.eligibleAdvisorIds = ['another'];
  let view = commissionPeriodView(parseCommissionsOverview(data, now), filters);
  assert.equal(view.excluded, 1); assert.equal(view.summary.grossUsd, null); assert.equal(view.missingCurrentAdvisors, 1);
  data.closures[0].status = 'closed';
  view = commissionPeriodView(parseCommissionsOverview(data, now), filters);
  assert.equal(view.count, 1); assert.equal(view.summary.conformedUsd, 70);
});
test('unmatched payment descriptions and overpayments are explicit; bank-fee prefix does not reduce commission', () => {
  const overview = parseCommissionsOverview(payload([closure()], [payment({ amount_usd_equivalent: 80 }),
    payment({ id: 4, description: 'Comisión bancaria · Liquidación de comisión · Cierre 1' }),
    payment({ id: 5, description: 'Liquidación de comisión · Cierre 999 · Septiembre' })]), now);
  assert.equal(overview.unmatchedPayments, 2); assert.equal(overview.rows[0].referencedPaidUsd, 80);
  assert.ok(overview.rows[0].issues.some(issue => issue.includes('superiores')));
});
test('all filtered rows contribute before pagination; search and status agree with KPIs', () => {
  const data = payload(Array.from({ length: 35 }, (_, i) => closure({ id: i + 1, advisor_user_id: `a${i}` })));
  data.eligibleAdvisorIds = Array.from({ length: 35 }, (_, i) => `a${i}`);
  const view = commissionPeriodView(parseCommissionsOverview(data, now), { ...filters, page: 8, q: 'ASESOR', status: 'closed' });
  assert.equal(view.page, 2); assert.equal(view.rows.length, 5); assert.equal(view.summary.grossUsd, 3500);
});
test('rejects failed/truncated/duplicate/malformed reads and stale cutoff; never manufactures zero', async () => {
  for (const patch of [{ closureCount: 2 }, { asOf: '2026-09-09T12:00:00Z' }, { payments: null }, { periodCount: 9 }, { definitionVersion: 'bad' }]) {
    assert.throws(() => parseCommissionsOverview({ ...payload(), ...patch }, now));
  }
  for (const patch of [{ gross_commission_usd: null }, { payable_usd: ' ' }, { payable_usd: -1 }, { period_id: 999 }]) {
    assert.throws(() => parseCommissionsOverview(payload([closure(patch)]), now));
  }
  assert.throws(() => parseCommissionsOverview(payload([closure(), closure()]), now));
  assert.equal((await loadCommissionsOverview({ asOf: now, supabase: { async rpc() { return { data: null, error: { message: 'denied' } }; } } })).status, 'error');
});
test('new RPC is invoker/admin-only, preserves RLS, excludes pending/voided/fee payments and strips order arrays', () => {
  const directory = new URL('../../supabase/migrations/', import.meta.url);
  const file = readdirSync(directory).find(name => name.endsWith('_admin_finance_commissions_read_v1.sql'));
  assert.ok(file);
  const sql = readFileSync(new URL(file, directory), 'utf8');
  assert.match(sql, /security invoker set search_path = ''/);
  assert.match(sql, /public\.get_advisor_profiles\(\)/);
  assert.match(sql, /v_uid is null or not exists/); assert.match(sql, /r\.role = 'admin'/);
  assert.match(sql, /from public, anon, authenticated, service_role/);
  assert.match(sql, /status = 'confirmed' and direction = 'outflow' and movement_type = 'expense_payment'/);
  assert.doesNotMatch(sql, /\b(?:insert into|update public|delete from|security definer)\b/i);
});

test('finance overview shows released collections without changing the agreed amount or flagging a legitimate supplemental payment', async () => {
  const data = { ...payload([closure({ status: 'paid' })], [payment({ amount_usd_equivalent: 80 })]),
    definitionVersion: 'admin-finance-commissions-v2', paymentLinkBasis: 'structural_with_legacy_references', linkedPayments: [{ movementId: 3, closureId: 1 }] };
  const live = { closureId: 1, supported: true, checkedAt: now.toISOString(), agreedPayableUsd: 70,
    paidUsd: 80, customerDebtUsd: 0, carriedCommissionUsd: 0, priorAdvisorDebtUsd: 0, creditUsd: 90,
    payableUsd: 90, pendingUsd: 10, retainedUsd: 0, remainingCreditUsd: 10, advisorDebtUsd: 0,
    overpaidUsd: 0, orders: [], incomingTransferCount: 0, transferredToClosureId: null };
  const result = await loadCommissionsOverview({ asOf: now, supabase: { async rpc(name) {
    return { data: name === 'admin_finance_commissions_read_v2' ? data : [live], error: null };
  } } });
  assert.equal(result.status,'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.data.rows[0].payableUsd,70);
  assert.equal(result.data.rows[0].pendingUsd,10);
  assert.equal(result.data.rows[0].retainedUsd,0);
  assert.equal(result.data.rows[0].issues.includes('Abonos identificados superiores a liquidación'),false);
});

test('finance accepts a signed preliminary proposal without treating it as an agreed obligation', () => {
  const result = parseCommissionsOverview(payload([
    closure(), closure({ id: 2, advisor_user_id: 'other', eligible_now: false, status: 'preliminary', closed_at: null,
      payable_usd: -4.03, snapshot: { version: 1 } }),
  ]), now);
  assert.equal(result.rows[0].payableUsd,70);
  assert.equal(result.rows[1].payableUsd,-4.03);
  assert.equal(result.rows[1].conformed,false);
  assert.equal(result.rows[1].pendingUsd,null);
  assert.ok(result.rows[1].issues.some(issue => issue.includes('saldo en contra')));
  assert.throws(() => parseCommissionsOverview(payload([closure({ payable_usd: -4.03 })]),now));
});

test('finance releases Martin zero agreement without rewriting it', async () => {
  const c = closure({ gross_commission_usd:20.88, gift_deductions_usd:2, payable_usd:0, pending_collection_usd:84 });
  c.snapshot.totals = { grossCommissionUsd:20.88, payableUsd:0 };
  c.snapshot.settlement.retainedCommissionUsd = 18.88;
  const data = { ...payload([c]), definitionVersion:'admin-finance-commissions-v2',
    paymentLinkBasis:'structural_with_legacy_references', linkedPayments:[] };
  const live = { closureId:1,supported:true,checkedAt:now.toISOString(),agreedPayableUsd:0,
    paidUsd:0,customerDebtUsd:0,carriedCommissionUsd:0,priorAdvisorDebtUsd:0,creditUsd:18.88,
    payableUsd:18.88,pendingUsd:18.88,retainedUsd:0,remainingCreditUsd:18.88,advisorDebtUsd:0,overpaidUsd:0,orders:[] };
  const result = await loadCommissionsOverview({ asOf:now,supabase:{ async rpc(name) {
    return { data:name === 'admin_finance_commissions_read_v2' ? data : [live],error:null };
  } } });
  assert.equal(result.status,'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.data.rows[0].payableUsd,0);
  assert.equal(result.data.rows[0].pendingUsd,18.88);
  assert.equal(commissionPeriodView(result.data,filters).summary.pendingUsd,18.88);
});

test('finance isolates one unverified collection and marks aggregate totals unavailable, not zero', async () => {
  const data = { ...payload([closure(),closure({ id:2,advisor_user_id:'other',eligible_now:false })]),
    definitionVersion:'admin-finance-commissions-v2',paymentLinkBasis:'structural_with_legacy_references',linkedPayments:[] };
  const live = { closureId:1,supported:true,checkedAt:now.toISOString(),agreedPayableUsd:70,
    paidUsd:0,customerDebtUsd:0,carriedCommissionUsd:0,priorAdvisorDebtUsd:0,creditUsd:90,
    payableUsd:90,pendingUsd:90,retainedUsd:0,remainingCreditUsd:90,advisorDebtUsd:0,overpaidUsd:0,orders:[] };
  const result = await loadCommissionsOverview({ asOf:now,supabase:{ async rpc(name) {
    return { data:name === 'admin_finance_commissions_read_v2' ? data : [live,{ ...live,closureId:2,pendingUsd:-1 }],error:null };
  } } });
  assert.equal(result.status,'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.data.rows[0].pendingUsd,90);
  assert.equal(result.data.rows[1].pendingUsd,null);
  assert.equal(result.data.rows[1].retainedUsd,null);
  assert.ok(result.data.rows[1].issues.some(issue => issue.includes('Cobranza actual no verificada')));
  assert.equal(commissionPeriodView(result.data,filters).summary.pendingUsd,null);
});

// Same data, different readers: the global task queue still needs every period.
async function periodRead(viewPeriodId?: number | null, fail = false, livePaid = 10, agreement = 70) {
  const periods = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1, name: 'P' + i, status: i ? 'closed' : 'open',
    date_from: new Date(now.getTime() - (i * 7 + 3) * 86400000).toISOString().slice(0, 10),
    date_to: new Date(now.getTime() - (i * 7 - 3) * 86400000).toISOString().slice(0, 10),
  }));
  const advisors = Array.from({ length: 10 }, (_, i) => 'test-' + i);
  const closures = periods.flatMap(p => advisors.map((advisor_user_id, i) =>
    closure({ id: (p.id - 1) * 10 + i + 1, period_id: p.id, advisor_user_id })));
  const data = { ...payload(closures, [payment({ amount_usd_equivalent: 10 })]), periods,
    periodCount: periods.length, eligibleAdvisorIds: advisors,
    definitionVersion: 'admin-finance-commissions-v2', paymentLinkBasis: 'structural_with_legacy_references',
    linkedPayments: [{ movementId: 3, closureId: 1 }] };
  const batches: number[][] = [];
  const result = await loadCommissionsOverview({ asOf: now, viewPeriodId, supabase: { async rpc(name, params) {
    if (name === 'admin_finance_commissions_read_v2') return { data, error: null };
    assert.equal(name, 'advisor_commission_collections_v1');
    const ids = params.p_closure_ids as number[];
    batches.push(ids);
    if (fail) return { error: { code: '57014', message: 'timeout' }, data: null };
    return { error: null, data: ids.map(closureId => ({
      closureId, supported: true, checkedAt: new Date(now.getTime() + (11 - closureId) * 1000).toISOString(), agreedPayableUsd: closureId === 1 ? agreement : 70,
      paidUsd: closureId === 1 ? livePaid : 0, customerDebtUsd: 15, carriedCommissionUsd: 0,
      priorAdvisorDebtUsd: 0, creditUsd: 90, payableUsd: 75, pendingUsd: closureId === 1 ? 75 - livePaid : 75,
      retainedUsd: 15, remainingCreditUsd: 0, advisorDebtUsd: 0, overpaidUsd: 0, orders: [],
    })) };
  } } });
  assert.equal(result.status, 'ready');
  return { data: result.data, batches, verification: result.verification };
}

test('period page verifies 10 closures instead of 120 without changing reconciliation or summaries', async () => {
  const full = await periodRead();
  assert.deepEqual(full.batches.map(ids => ids.length), [100, 20]);
  for (const periodId of [null, 1, 12, 999]) {
    const scoped = await periodRead(periodId);
    const f = { ...filters, periodId };
    const expected = commissionPeriodView(full.data, f);
    assert.deepEqual(commissionPeriodView(scoped.data, f), expected);
    assert.deepEqual(scoped.batches.flat(), expected.rows.map(row => row.id));
    assert.deepEqual(scoped.data.periods, full.data.periods);
    assert.equal(scoped.data.unmatchedPayments, 0);
    assert.equal(scoped.data.rows.length, periodId === 999 ? 0 : 10);
    if (periodId === null) assert.equal(expected.summary.pendingUsd, 740);
  }
});

test('timeout in a single period never falls back to historical balances or retries', async () => {
  const scoped = await periodRead(null, true);
  assert.equal(scoped.batches.length, 1);
  const { summary } = commissionPeriodView(scoped.data, filters);
  assert.equal(summary.retainedUsd, null);
  assert.equal(summary.pendingUsd, null);
  assert.equal(summary.issues, 10);
});

test('a payment that changed between reads invalidates only its pending amount and the aggregate', async () => {
  const scoped = await periodRead(1, false, 20);
  const row = scoped.data.rows.find(r => r.id === 1)!;
  assert.equal(row.referencedPaidUsd, 10);
  assert.equal(row.pendingUsd, null);
  assert.ok(row.issues.some(issue => issue.includes('abonos no coinciden')));
  assert.equal(scoped.data.rows.find(r => r.id === 2)!.pendingUsd, 75);
  assert.equal(commissionPeriodView(scoped.data, filters).summary.pendingUsd, null);
});

test('a changed agreement cannot be mixed with a new balance even if payments are unchanged', async () => {
  const scoped = await periodRead(1, false, 10, 70.01);
  const row = scoped.data.rows.find(r => r.id === 1)!;
  assert.equal(row.pendingUsd, null);
  assert.equal(row.retainedUsd, null);
  assert.equal(scoped.data.rows.find(r => r.id === 2)!.pendingUsd, 75);
  assert.equal(commissionPeriodView(scoped.data, filters).summary.pendingUsd, null);
  assert.deepEqual(scoped.verification, { incomplete: true });
});

test('verification uses oldest live timestamp, not overview time, and fails closed', async () => {
  assert.deepEqual((await periodRead(1)).verification, {
    incomplete: false, checkedAt: new Date(now.getTime() + 1000).toISOString(),
  });
  assert.deepEqual((await periodRead(null, true)).verification, { incomplete: true });
  assert.deepEqual((await periodRead(1, false, 20)).verification, { incomplete: true });
  assert.deepEqual((await periodRead(999)).verification, { incomplete: false });
});
