// Isolated visual/GET-flow test of the real server page. No production credentials or writes.
// CATALOG_BROWSER_PACKAGES may point to the bundled directory containing playwright.
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildBrandAnalysisRows } from '../../src/lib/brands/analytics-model.ts';

const require = createRequire(import.meta.url);
const { chromium } = process.env.CATALOG_BROWSER_PACKAGES ? createRequire(join(process.env.CATALOG_BROWSER_PACKAGES, 'fixture.cjs'))('playwright') : require('playwright');
const rows = buildBrandAnalysisRows([
  { id: 1, client: 'Cliente de prueba', personId: 'a', personName: 'Asesor', source: 'advisor', salesChannel: 'advisor', fulfillment: 'pickup', date: '2026-12-02', netUsd: 22, totalUsd: 22, paidUsd: 10, pendingUsd: 12 },
], [
  { id: 1, order_id: 1, qty: 1, line_total_usd: 10, product: { name: 'Mini tequeños' } },
  { id: 2, order_id: 1, qty: 1, line_total_usd: 10, product: { extra_fields: { commercial_brand: 'muerdeme' } } },
  { id: 3, order_id: 1, qty: 1, line_total_usd: 2, product_name_snapshot: 'Delivery', product: {} },
]);
let reads = 0;
const mocks = {
  '@/lib/auth': { requireAdminContext: async () => ({}) },
  '@/lib/brands/analytics-data': { loadBrandAnalysis: async (filters, requested) => {
    if (!requested) return null;
    reads++;
    if (filters.from === '2026-01-01') throw Error('No se pudo verificar el desglose por marca. Vuelve a consultar.');
    return { rows: filters.channel === 'whatsapp' ? [] : rows, totals: { netUsd: 22, paidUsd: 10, pendingUsd: 12 }, asOf: '2026-12-02T16:00:00Z' };
  } },
  '@/components/navigation/ContextLink': { __esModule: true, default: ({ prefetch: _prefetch, ...props }) => React.createElement('a', props) },
  '@/components/navigation/WorkspaceForm': { __esModule: true, default: props => React.createElement('form', props) },
  'next/link': { __esModule: true, default: ({ prefetch: _prefetch, ...props }) => React.createElement('a', props) },
};
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'exports', code)(name => {
    if (name in mocks) return mocks[name];
    if (!name.startsWith('@/') && !name.startsWith('.')) return require(name);
    const base = name.startsWith('@/') ? resolve('src', name.slice(2)) : resolve(dirname(file), name);
    for (const ext of ['', '.ts', '.tsx']) if (existsSync(base + ext)) return load(base + ext);
    throw Error(`Missing ${base}`);
  }, exports);
  return exports;
}
const Page = load(resolve('src/app/app/admin/analisis/marcas/page.tsx')).default;
const css = readdirSync('.next/static/chunks').filter(f => f.endsWith('.css')).map(f => readFileSync(join('.next/static/chunks', f), 'utf8')).join('\n');
const server = createServer(async (req, res) => {
  try {
    const params = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    const tree = await Page({ searchParams: Promise.resolve(params) });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nbody{background:#09090c;color:#f5f7fb;font-family:Arial,sans-serif}main{max-width:1000px;margin:auto;padding:16px}</style><main>${renderToStaticMarkup(tree)}</main></html>`);
  } catch (error) { res.statusCode = 500; res.end(String(error)); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ headless: true, channel: 'msedge', timeout: 15000 });
const output = resolve('outputs/brand-analytics-20261202'); mkdirSync(output, { recursive: true });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 950 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const url = `http://127.0.0.1:${server.address().port}/app/admin/analisis/marcas`;
    const before = reads; const response = await page.goto(url);
    assert.equal(response.status(), 200, await page.locator('body').innerText());
    assert.equal(reads, before);
    await page.getByLabel('Desde', { exact: true }).fill('2026-12-01');
    await page.getByLabel('Hasta', { exact: true }).fill('2026-12-02');
    await page.getByRole('button', { name: 'Consultar ventas' }).click();
    await page.getByRole('heading', { name: 'Total del negocio', exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: /#1/ }).count(), 1);
    assert.ok(await page.getByText(/1 pedidos mixtos/).isVisible());
    await page.screenshot({ path: join(output, `summary-${width}.png`), fullPage: true });
    await page.getByRole('combobox', { name: /^Detalle de/ }).selectOption('muerdeme');
    await page.getByRole('button', { name: 'Consultar ventas' }).click();
    assert.match(await page.getByRole('link', { name: 'Descargar CSV' }).getAttribute('href'), /marca=muerdeme/);
    assert.ok(await page.getByRole('link', { name: /#1/ }).innerText().then(text => text.includes('10,00')));
    await page.getByText('Cómo se reparten los importes', { exact: true }).click();
    assert.ok(await page.getByText(/Cobranza del conjunto/).isVisible());
    await page.getByText('Evolución por día · Muérdeme', { exact: true }).click();
    assert.ok(await page.getByText('02/12/2026', { exact: true }).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByRole('combobox', { name: /^Canal/ }).selectOption('whatsapp');
    await page.getByRole('button', { name: 'Consultar ventas' }).click();
    assert.ok(await page.getByText('No hay ventas entregadas para esta selección.', { exact: true }).isVisible());
    await page.goto(url + '?consultar=1&from=2026-01-01&to=2026-01-02');
    assert.ok(await page.getByRole('alert').isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Real server page verified: 390/1280px; no eager reads; GET filters, mixed totals, details, CSV link, empty/error states.');
} finally { await browser.close(); server.close(); }
