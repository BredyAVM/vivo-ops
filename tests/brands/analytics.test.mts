import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as model from '../../src/lib/brands/analytics-model.ts';
import type { AnalysisRow } from '../../src/lib/admin-finance/commercial-analysis-model.ts';
import * as analysis from '../../src/lib/admin-finance/commercial-analysis-model.ts';
import { adminCsv } from '../../src/lib/admin-finance/reports-model.ts';

const order = (id = 1, netUsd = 20): AnalysisRow => ({ id, netUsd, totalUsd: netUsd, paidUsd: 0, pendingUsd: netUsd, client: 'Cliente', personId: 'a', personName: 'Asesor', source: 'advisor', salesChannel: 'advisor', fulfillment: 'pickup', date: '2026-12-02' });
const item = (id: number, amount: number, brand = 'vivo', orderId = 1): model.BrandAnalysisItem => ({ id, order_id: orderId, qty: 1, line_total_usd: amount, product: { name: brand, extra_fields: { commercial_brand: brand } } });

test('legacy VIVO and pure Muérdeme retain saved net, not current catalog prices', () => {
  const rows = model.buildBrandAnalysisRows([order(1), order(2, 7.99)], [item(1, 20), item(2, 7.99, 'muerdeme', 2)]);
  assert.equal(model.summarizeBrand(rows, 'all').netUsd, 27.99);
  assert.equal(model.summarizeBrand(rows, 'muerdeme').netUsd, 7.99);
  assert.equal(model.summarizeBrand(rows, 'vivo').netUsd, 20);
  assert.equal(model.summarizeBrand(rows, 'muerdeme').orders, 1);
});
test('mixed order counted once globally; discount proportional, tax/payment not apportioned', () => {
  const source = { ...order(1, 18), totalUsd: 20.88, paidUsd: 7, pendingUsd: 13.88 };
  const rows = model.buildBrandAnalysisRows([source], [item(1, 5), item(2, 15, 'muerdeme')]);
  assert.deepEqual(rows[0].amounts, { vivo: 4.5, muerdeme: 13.5, delivery: 0, unknown: 0 });
  assert.equal(rows[0].mixed, true);
  assert.equal(rows[0].paidUsd, 7);
  assert.equal(model.summarizeBrand(rows, 'all').orders, 1);
  assert.equal(model.summarizeBrand(rows, 'vivo').orders, 1);
  assert.equal(model.summarizeBrand(rows, 'muerdeme').orders, 1);
  assert.equal(source.netUsd, 18);
});
test('included extras, fries and combo drinks stay in parent; standalone VIVO drink stays VIVO', () => {
  const rows = model.buildBrandAnalysisRows([order(1, 13)], [item(1, 12, 'muerdeme'), item(2, 1)]);
  assert.equal(rows[0].amounts.muerdeme, 12);
  assert.equal(rows[0].amounts.vivo, 1);
});
test('shared delivery is not attributed arbitrarily to either brand', () => {
  const rows = model.buildBrandAnalysisRows([order(1, 15)], [item(1, 10, 'muerdeme'), { ...item(2, 5), sku_snapshot: 'SERVICE_DEL_1' }]);
  assert.deepEqual(rows[0].amounts, { vivo: 0, muerdeme: 10, delivery: 5, unknown: 0 });
  assert.equal(rows[0].mixed, false);
});
test('free gifts do not inflate brand purchase membership', () => {
  const rows = model.buildBrandAnalysisRows([order(1, 5)], [item(1, 5, 'muerdeme'), item(2, 0)]);
  assert.deepEqual(rows[0].scopes, ['muerdeme']);
});
test('effective administrative price overrides zero legacy snapshots', () => {
  const rows = model.buildBrandAnalysisRows([order(1, 30)], [{ ...item(1, 0), qty: 2, admin_price_override_usd: 10 }, item(2, 10, 'muerdeme')]);
  assert.equal(rows[0].amounts.vivo, 20);
});
test('legacy missing line total uses saved unit price and quantity, never current prices', () => {
  const rows = model.buildBrandAnalysisRows([order(1, 30)], [{ ...item(1, 0), line_total_usd: null, unit_price_usd_snapshot: 10, qty: 2 }, item(2, 10, 'muerdeme')]);
  assert.equal(rows[0].amounts.vivo, 20);
});
test('saved menu marker preserves Muérdeme without catalog join', () => {
  const rows = model.buildBrandAnalysisRows([order()], [{ ...item(1, 20), product: null, notes: '@muerdeme|saved' }]);
  assert.equal(rows[0].amounts.muerdeme, 20);
});
test('unassigned legacy product defaults to VIVO; unknown brand stays explicit', () => {
  const rows = model.buildBrandAnalysisRows([order()], [{ ...item(1, 10), product: { name: 'Tequeños' } }, item(2, 10, 'future')]);
  assert.equal(rows[0].amounts.vivo, 10);
  assert.equal(rows[0].amounts.unknown, 10);
});
test('missing products, lines or invalid prices never fabricate zero sales', () => {
  for (const items of [[], [{ ...item(1, 20), product: null }], [{ ...item(1, 20), line_total_usd: 'bad' }], [item(1, -1)], [item(1, 0)]]) {
    const rows = model.buildBrandAnalysisRows([order()], items);
    assert.equal(rows[0].amounts.unknown, 20);
  }
});
test('duplicate or foreign lines and duplicate orders are rejected', () => {
  assert.throws(() => model.buildBrandAnalysisRows([order()], [item(1, 2), item(1, 3)]));
  assert.throws(() => model.buildBrandAnalysisRows([order()], [item(1, 2, 'vivo', 2)]));
  assert.throws(() => model.buildBrandAnalysisRows([order(), order()], []));
});
test('rounding reconciles every cent in odd splits and heavily discounted orders', () => {
  for (let n = 0; n < 1000; n++) {
    const [row] = model.buildBrandAnalysisRows([order(1, n / 100)], [item(1, 0.03), item(2, 0.07, 'muerdeme'), { ...item(3, 0.02), product_name_snapshot: 'Delivery' }]);
    assert.equal(Object.values(row.amounts).reduce((sum, amount) => sum + Math.round(amount * 100), 0), n);
  }
});
test('empty state, filters, daily and channel breakdowns reconcile to the same cohort', () => {
  assert.deepEqual(model.summarizeBrand([], 'all'), { orders: 0, netUsd: 0, averageUsd: 0 });
  assert.equal(model.brandFilter('muerdeme'), 'muerdeme');
  assert.equal(model.brandFilter('invalid'), 'all');
  const rows = model.buildBrandAnalysisRows([order(), { ...order(2, 8), date: '2026-12-03', salesChannel: null }], [item(1, 20), item(2, 8, 'muerdeme', 2)]);
  assert.equal(model.brandBreakdown(rows, 'all', 'date').length, 2);
  assert.deepEqual(model.brandBreakdown(rows, 'muerdeme', 'salesChannel'), [{ key: 'unknown', orders: 1, netUsd: 8, averageUsd: 8 }]);
});

function compile(path: string, mocks: Record<string, unknown>) {
  const output: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  const js = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'exports', js)((name: string) => {
    if (name === 'server-only') return {};
    if (!(name in mocks)) throw Error(`Unmocked import ${name}`);
    return mocks[name];
  }, output);
  return output;
}
const dataPath = 'src/lib/brands/analytics-data.ts';
test('loader checks admin before reads and does no data work until requested', async () => {
  let auth = 0;
  const data = compile(dataPath, {
    '@/lib/auth': { requireAdminContext: async () => { auth++; return { supabase: {} }; } },
    '@/lib/admin-finance/commercial-analysis-data': { loadCommercialAnalysis: () => { throw Error('Should not read'); } },
    './analytics-model': model,
  });
  assert.equal(await data.loadBrandAnalysis({}, false), null);
  assert.equal(auth, 1);
  const forbidden = compile(dataPath, { '@/lib/auth': { requireAdminContext: async () => { throw Error('No autorizado'); } }, '@/lib/admin-finance/commercial-analysis-data': {}, './analytics-model': model });
  await assert.rejects(forbidden.loadBrandAnalysis({}, true), /No autorizado/);
});
const reader = compile(dataPath, { '@/lib/auth': {}, '@/lib/admin-finance/commercial-analysis-data': {}, './analytics-model': model });
test('item reads paginate beyond API cap and batch orders, without N+1 queries', async () => {
  const calls: unknown[] = [];
  const result = await reader.readBrandAnalysisItems(Array.from({ length: 51 }, (_, i) => i + 1), async (ids: number[], from: number, to: number) => {
    calls.push([ids.length, from, to]);
    return { data: Array.from({ length: from === 0 && ids.length === 50 ? 250 : 1 }, () => item(1, 1)), error: null };
  }) as unknown[];
  assert.equal(result.length, 252);
  assert.deepEqual(calls, [[50, 0, 249], [50, 250, 499], [1, 0, 249]]);
});
test('item reads fail closed on errors, malformed response or oversized result', async () => {
  await assert.rejects(reader.readBrandAnalysisItems([1], async () => ({ data: [], error: { message: 'failure' } })));
  await assert.rejects(reader.readBrandAnalysisItems([1], async () => ({ data: null, error: null })));
  await assert.rejects(reader.readBrandAnalysisItems([1], async () => ({ data: Array.from({ length: 250 }, () => item(1, 1)), error: null })), /20.000/);
});
test('loader reuses commercial totals and forces no unrelated commission/client history reads', async () => {
  let select = '';
  const query = { select: (fields: string) => { select = fields; return query; }, in: () => query, order: () => query, range: async () => ({ data: [item(1, 20)], error: null }) };
  const data = compile(dataPath, {
    '@/lib/auth': { requireAdminContext: async () => ({ supabase: { from: (table: string) => { assert.equal(table, 'order_items'); return query; } } }) },
    '@/lib/admin-finance/commercial-analysis-data': { loadCommercialAnalysis: async (filters: { details: string }) => { assert.equal(filters.details, 'none'); return { rows: [order()], totals: { netUsd: 20 }, asOf: 'now' }; } },
    './analytics-model': model,
  });
  const result = await data.loadBrandAnalysis({ details: 'commissions' }, true) as { rows: model.BrandAnalysisRow[] };
  assert.equal(result.rows[0].amounts.vivo, 20);
  assert.match(select, /admin_price_override_usd/);
  assert.match(select, /product:products/);
});
test('CSV endpoint rejects unauthorized access and exports the complete filtered selection', async () => {
  let roles: string[] | null = null;
  const rows = model.buildBrandAnalysisRows([order(), order(2, 7)], [item(1, 20), item(2, 7, 'muerdeme', 2)]);
  const route = compile('src/app/app/admin/analisis/marcas/exportar/route.ts', {
    '@/lib/auth': { getAuthContext: async () => roles ? { roles } : null, isAdminRole: (r: string[]) => r.includes('admin') },
    '@/lib/admin-finance/commercial-analysis-model': analysis,
    '@/lib/admin-finance/reports-model': { adminCsv },
    '@/lib/brands/analytics-data': { loadBrandAnalysis: async () => ({ rows, asOf: 'now' }) },
    '@/lib/brands/analytics-model': model,
    '@/lib/clients/commercial-classification': { salesChannelLabel: (v: unknown) => v },
  });
  const request = new Request('https://example.com?from=2026-12-01&to=2026-12-02&marca=muerdeme&page=50');
  assert.equal((await route.GET(request) as Response).status, 401);
  roles = ['advisor']; assert.equal((await route.GET(request) as Response).status, 403);
  roles = ['admin']; const result = await route.GET(request) as Response;
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('X-Report-Rows'), '1');
  assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
  assert.match(await result.text(), /Muérdeme/);
});
test('read-only entrypoints do not activate sales or touch ledgers and have discoverable links', () => {
  for (const path of ['src/app/app/admin/analisis/page.tsx', 'src/app/app/admin/reportes/page.tsx', 'src/app/app/admin/negocio/marcas/page.tsx']) {
    assert.match(readFileSync(path, 'utf8'), /href="\/app\/admin\/analisis\/marcas" prefetch=\{false\}/);
  }
  const source = readFileSync(dataPath, 'utf8');
  assert.doesNotMatch(source, /\.(insert|update|delete|upsert)\(/);
  assert.doesNotMatch(source, /sales_enabled|service_role/);
});
