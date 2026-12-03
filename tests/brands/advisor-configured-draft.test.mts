import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { orderMenuGraph, ids } from './order-menu-fixtures.ts';
import { defaultMenuOrderSelection, quoteMenuOrder, menuQuoteDetailLines, hasMenuOrderDetails } from '../../src/lib/brands/order-menu.ts';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
  if (specifier.startsWith('./') && context.parentURL?.includes('/src/lib/brands/') && !specifier.endsWith('.ts'))
    return next(new URL(specifier + '.ts', context.parentURL).href, context);
  return next(specifier, context);
} });
const { verifyMuerdemeOrderItems } = await import('../../src/lib/brands/order-menu-save.ts');
const source = readFileSync('src/app/app/advisor/new/actions.ts', 'utf8');
const body = source.slice(source.indexOf('export async function createAdvisorOrderAction('), source.indexOf('export async function replaceAdvisorOrderItemsAction('));
const code = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const graph = orderMenuGraph(), root = graph.entries.find(row => row.entryId === ids.burger)!;
const quote = quoteMenuOrder(graph, defaultMenuOrderSelection(root));
const advisor = '00000000-0000-4000-8000-000000000001';
const ordinary = () => ({ productId: 1, qty: 1, sourcePriceCurrency: 'USD', sourcePriceAmount: 3.5,
  unitPriceUsdSnapshot: 3.5, lineTotalUsd: 3.5, unitPriceBsSnapshot: 3150, lineTotalBsSnapshot: 3150,
  editableDetailLines: [], draftPriceAgreementKey: 'saved-delivery' });
const configured = (gift = false) => {
  const q = gift ? { ...quote, title: 'Degustación', unitUsd: 0, selection: { ...quote.selection, tastingAdvisorId: advisor } } : quote;
  return { productId: q.productId, qty: 1, sourcePriceCurrency: 'USD', sourcePriceAmount: q.unitUsd,
    unitPriceUsdSnapshot: q.unitUsd, lineTotalUsd: q.unitUsd, unitPriceBsSnapshot: q.unitUsd * 900, lineTotalBsSnapshot: q.unitUsd * 900,
    editableDetailLines: menuQuoteDetailLines(q), draftPriceAgreementKey: 'old-browser-menu-key' };
};

function fixture(options: { gift?: boolean; stale?: boolean; forged?: boolean; writerError?: boolean } = {}) {
  const configuredLine = configured(options.gift);
  const canonical = JSON.parse(configuredLine.editableDetailLines.at(-1)!.slice('@muerdeme|'.length));
  if (options.forged) configuredLine.sourcePriceAmount = 0.01;
  const calls: Array<{ name: string; input: any }> = [];
  const supabase = { async rpc(name: string, input: any) {
    calls.push({ name, input });
    if (name === 'muerdeme_order_menu_search_v1') return { data: { salesEnabled: true }, error: null };
    if (name === 'muerdeme_order_quote_v1') return options.stale
      ? { data: null, error: { code: '40001' } } : { data: canonical, error: null };
    if (name === 'muerdeme_inventory_preview_v1') return { data: { snapshot: { status: 'ready' } }, error: null };
    assert.equal(name, 'advisor_create_order_atomic_v1');
    return options.writerError ? { data: null, error: { message: 'Este asesor ya tiene sus cinco degustaciones entregadas o reservadas.' } }
      : { data: { orderId: 71, orderNumber: 'INTERNAL-TRACKER', replayed: false }, error: null };
  } };
  const module = { exports: {} as { createAdvisorOrderAction: (value: any) => Promise<any> } };
  new Function('module', 'exports', 'requireAuthContext', 'verifyMuerdemeOrderItems', 'hasMenuOrderDetails',
    'normalizeAdvisorItemDetails', 'toFiniteNumber', 'sanitizePlainObject', 'scheduleAdvisorCreatedPush',
    'revalidatePath', 'revalidateRewardWallet', code)(
    module, module.exports, async () => ({ supabase, user: { id: advisor }, roles: ['advisor'] }),
    verifyMuerdemeOrderItems, hasMenuOrderDetails,
    async (_client: unknown, items: any[]) => items.map(item => item.editableDetailLines),
    (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback,
    (value: unknown) => value, () => {}, () => {}, () => {},
  );
  const input = { requestId: '00000000-0000-4000-8000-000000000071', draftId: 7,
    payload: { client_id: 1, attributed_advisor_id: advisor, source: 'advisor', status: 'created', fulfillment: 'delivery',
      total_usd: 3.5 + configuredLine.lineTotalUsd, total_bs_snapshot: 3150 + configuredLine.lineTotalBsSnapshot,
      extra_fields: { pricing: { fx_rate: 900 } } }, items: [ordinary(), configuredLine] };
  return { run: () => module.exports.createAdvisorOrderAction(input), calls };
}

test('saved tasting plus delivery uses menu certification and keeps the ordinary saved agreement', async () => {
  const f = fixture({ gift: true });
  assert.equal((await f.run()).ok, true);
  const command = f.calls.find(call => call.name === 'advisor_create_order_atomic_v1')!.input;
  assert.equal(command.p_draft_id, 7);
  assert.equal(command.p_total_usd, 3.5);
  assert.equal(command.p_extra_fields.pricing.fx_rate, 900);
  assert.equal(command.p_items[0].draft_price_agreement_key, 'saved-delivery');
  assert.equal(command.p_items[0].line_total_usd, 3.5);
  assert.equal(command.p_items[1].draft_price_agreement_key, null);
  assert.equal(command.p_items[1].line_total_usd, 0);
  assert.ok(command.p_items[1].notes.includes('tastingAdvisorId'));
  assert.ok(f.calls.findIndex(call => call.name === 'muerdeme_order_quote_v1') < f.calls.indexOf(f.calls.at(-1)!));
});

test('paid configured hamburgers from an old browser also do not use a native catalog price agreement', async () => {
  const f = fixture(); assert.equal((await f.run()).ok, true);
  const menuItem = f.calls.find(call => call.name === 'advisor_create_order_atomic_v1')!.input.p_items[1];
  assert.equal(menuItem.draft_price_agreement_key, null);
  assert.equal(menuItem.pricing_origin_amount, quote.unitUsd);
  assert.equal(menuItem.line_total_usd, quote.unitUsd);
});

test('stale or forged menu selections cannot skip certification or write an order', async () => {
  for (const options of [{ stale: true }, { forged: true }]) {
    const f = fixture(options), result = await f.run();
    assert.equal(result.ok, false);
    assert.match(result.message, /menú cambió|conserva su configuración/);
    assert.equal(f.calls.some(call => call.name === 'advisor_create_order_atomic_v1'), false);
  }
});

test('campaign allowance rejections still reach the operator and do not become a successful conversion', async () => {
  const f = fixture({ gift: true, writerError: true }), result = await f.run();
  assert.equal(result.ok, false);
  assert.match(result.message, /cinco degustaciones/);
  assert.equal(f.calls.filter(call => call.name === 'advisor_create_order_atomic_v1').length, 1);
});
