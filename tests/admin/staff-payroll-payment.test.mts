import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { paymentActionFailure } from '../../src/lib/payments/action-result.ts';
import { isStaffPayrollAccount, isStaffPayrollDate } from '../../src/lib/payments/staff-payroll.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const source = read('src/app/app/master/dashboard/actions.ts');
const loader = source.slice(source.indexOf('async function loadOrderFinancialState('), source.indexOf('function requiresAdminMovementApproval('));
const handler = source.slice(source.indexOf('export async function applyStaffPayrollPaymentAction('), source.indexOf('export async function applyClientFundPaymentAction('));
const compile = (body: string) => ts.transpileModule(body, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const input = { orderId: 41, moneyAccountId: 16, amountUsd: 8.5, operationDate: '2026-12-02', notes: 'Descuento de personal' };

// Run the real handlers. Replace only their network/auth/notification boundaries;
// the old receipt belongs to client funds, so raw bank totals are not a balance.
function fixture(options: { pending?: unknown; empty?: boolean; rpcError?: boolean; currency?: string; unauthorized?: boolean } = {}) {
  const pending = 'pending' in options ? options.pending : 8.5;
  const currency = options.currency ?? 'USD';
  const account = { id: 16, name: 'CxC Personal', account_kind: 'other', currency_code: currency, is_active: true };
  const order = { id: 41, order_number: 'VO-LONG-TRACKING-IDENTIFIER', client_id: 29, status: 'delivered', total_usd: 8.5,
    total_bs_snapshot: 1700, extra_fields: {}, client: { full_name: 'Personal' } };
  const calls: Array<{ name: string; value?: any }> = [];
  const supabase = {
    async rpc(name: string, value: unknown) {
      calls.push({ name, value });
      assert.equal(name, 'get_orders_financial_state');
      return { error: options.rpcError ? { message: 'permission denied for table delivery_settlements' } : null,
        data: options.empty ? [] : [{ pending_usd: pending, pending_bs: 1700, confirmed_paid_usd: 0, total_usd: 8.5 }] };
    },
    from(table: string) {
      const query = {
        select() { assert.notEqual(table, 'money_movements', 'must not invent debt from raw bank movements'); return query; },
        eq() { return query; },
        async single() { return { data: table === 'money_accounts' ? account : table === 'orders' ? order : { id: 81 }, error: null }; },
        insert(value: unknown) { calls.push({ name: `insert:${table}`, value }); return query; },
        update(value: unknown) { calls.push({ name: `update:${table}`, value }); return query; },
        then(resolve: (value: unknown) => unknown) { return Promise.resolve({ error: null }).then(resolve); },
      };
      return query;
    },
  };
  const context = async () => {
    if (options.unauthorized) throw new Error('No autorizado.');
    return { supabase, user: { id: 'administrator' }, roles: ['admin'] };
  };
  const module = { exports: {} as { applyStaffPayrollPaymentAction: (value: typeof input) => Promise<void> } };
  new Function('module', 'exports', 'requireMasterOrAdmin', 'requireAdminRole', 'roundMoney', 'normalizeDateOnly',
    'getCaracasDateString', 'loadActiveExchangeRate', 'confirmPaymentReportAction', 'loadOrderEventContext',
    'appendOrderEvent', 'revalidateMasterDashboardFinancialReferences', compile(loader + handler))(
    module, module.exports, context,
    (roles: string[]) => { assert.ok(roles.includes('admin')); },
    (value: unknown) => Number(Number(value).toFixed(2)), (value: string) => value, () => '2026-12-02', async () => 200,
    async (value: unknown) => { calls.push({ name: 'confirm', value }); return { payload: { movement_group_id: 'canonical-payment-group' } }; }, async () => ({}),
    async (_client: unknown, value: unknown) => { calls.push({ name: 'event', value }); },
    () => { calls.push({ name: 'invalidate' }); },
  );
  return { run: (override = {}) => module.exports.applyStaffPayrollPaymentAction({ ...input, ...override }), calls, context };
}

test('payroll uses the canonical debt after an old receipt has been moved to client funds', async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.calls[0], { name: 'get_orders_financial_state', value: {
    p_order_ids: [41], p_operation_date: '2026-12-02', p_active_bs_rate: null,
  } });
  const report = f.calls.find(c => c.name === 'insert:payment_reports')!.value;
  assert.equal(report.reported_amount, 8.5);
  assert.equal(report.reported_currency_code, 'USD');
  const confirmed = f.calls.find(c => c.name === 'confirm')!.value;
  assert.equal(confirmed.confirmedAmount, 8.5);
  assert.equal(confirmed.clientId, 29);
  assert.equal(confirmed.description, 'Pago por nomina - Orden #41');
  const offset = f.calls.find(c => c.name === 'insert:money_movements')!.value;
  assert.equal(offset.amount, 8.5);
  assert.equal(offset.money_account_id, 16);
  assert.equal(offset.direction, 'outflow');
  assert.equal(offset.order_id, null);
  assert.equal(offset.payment_report_id, null);
  assert.equal(offset.movement_group_id, 'canonical-payment-group');
  assert.ok(f.calls.every(c => c.name !== 'update:money_movements'));
  assert.ok(f.calls.some(c => c.name === 'event'));
  assert.ok(f.calls.some(c => c.name === 'invalidate'));
  assert.ok(f.calls.every(c => !/client_fund|order_items|commission/.test(c.name)));
});

test('a partial payroll payment and VES full balance keep their agreed amount and account currency', async () => {
  const partial = fixture();
  await partial.run({ amountUsd: 4 });
  assert.equal(partial.calls.find(c => c.name === 'confirm')!.value.confirmedAmount, 4);
  assert.equal(partial.calls.find(c => c.name === 'event')!.value.payload.amount_usd, 4);
  const ves = fixture({ currency: 'VES' });
  await ves.run();
  const confirmation = ves.calls.find(c => c.name === 'confirm')!.value;
  assert.equal(confirmation.confirmedAmount, 1700);
  assert.equal(confirmation.confirmedExchangeRateVesPerUsd, 200);
  assert.equal(ves.calls.find(c => c.name === 'insert:money_movements')!.value.amount, 1700);
});

test('unavailable, missing and malformed debt stop before any report or movement is created', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const options of [{ rpcError: true }, { empty: true }, { pending: null }, { pending: '' }, { pending: 'invalid' }, { pending: -1 }]) {
    const f = fixture(options);
    await assert.rejects(f.run(), /No se pudo consultar el saldo actualizado/);
    assert.equal(f.calls.length, 1);
  }
});

test('paid orders and changed smaller balances cannot receive a new full payroll payment', async () => {
  for (const options of [{ pending: 0 }, { pending: 5 }]) {
    const f = fixture(options);
    await assert.rejects(f.run(), /saldo pendiente/);
    assert.equal(f.calls.length, 1);
  }
});

test('the shared financial reader keeps the authenticated session when applying an existing client fund', async () => {
  const f = fixture();
  const context = await f.context();
  const service = { ...context.supabase, async rpc() { throw new Error('The protected read needs the user session'); } };
  const fundHandler = source.slice(source.indexOf('export async function applyClientFundPaymentAction('), source.indexOf('export async function deliverClientFundChangeAction('));
  const module = { exports: {} as { applyClientFundPaymentAction: (value: unknown) => Promise<void> } };
  const applied: any[] = [];
  new Function('module', 'exports', 'requireMasterOrAdmin', 'createSupabaseServiceRoleServer', 'roundMoney',
    'applyClientFundToOrder', 'restoreClientFundToOrder', 'revalidatePath', compile(loader + fundHandler))(
    module, module.exports, async () => context, () => service,
    (value: unknown) => Number(Number(value ?? 0).toFixed(2)),
    async (_client: unknown, value: unknown) => { assert.equal(_client, service); applied.push(value); },
    async () => { throw new Error('Unexpected fund reversal'); }, () => {},
  );
  await module.exports.applyClientFundPaymentAction({ orderId: 41, amountUsd: 10 });
  assert.deepEqual(f.calls[0], { name: 'get_orders_financial_state', value: {
    p_order_ids: [41], p_operation_date: null, p_active_bs_rate: null,
  } });
  assert.equal(applied.length, 1);
  assert.equal(applied[0].amountUsd, 8.5);
  assert.equal(applied[0].clientId, 29);
});

test('workspace returns readable failures as data and never bypasses administrator or account checks', async () => {
  const wrapper = read('src/app/app/master/ops/staff-payroll-actions.ts');
  const body = wrapper.slice(wrapper.indexOf('function mapAccount('));
  const f = fixture();
  let allowed = true, failure = '', accountKind = 'other', applied = 0;
  const module = { exports: {} as { applyOrdersWorkspaceStaffPayrollAction: (value: typeof input) => Promise<any> } };
  const context = async () => {
    if (!allowed) throw new Error('No autorizado.');
    const q = { select() { return q; }, eq() { return q; },
      async single() { return { data: { id: 16, name: 'CxC Personal', account_kind: accountKind, currency_code: 'USD', is_active: true, status: 'delivered' }, error: null }; } };
    return { supabase: { from() { return q; } } };
  };
  new Function('module', 'exports', 'requireAdminContext', 'paymentActionFailure', 'isStaffPayrollAccount',
    'isStaffPayrollDate', 'applyStaffPayrollPaymentAction', compile(body))(
    module, module.exports, context, paymentActionFailure, isStaffPayrollAccount, isStaffPayrollDate,
    async () => { if (failure) throw new Error(failure); applied++; },
  );
  const run = () => module.exports.applyOrdersWorkspaceStaffPayrollAction(input);
  assert.deepEqual(await run(), { ok: true, value: null });
  assert.equal(applied, 1);
  failure = 'La orden ya no tiene saldo pendiente. Actualiza sus pagos.';
  assert.equal((await run()).message, failure);
  failure = 'permission denied for table delivery_settlements';
  const technical = await run();
  assert.equal(technical.ok, false);
  assert.doesNotMatch(technical.message, /permission denied|React|delivery_settlements/);
  allowed = false;
  assert.match((await run()).message, /sesión no tiene permiso/);
  allowed = true; failure = ''; accountKind = 'bank';
  assert.match((await run()).message, /cuenta interna de personal/);
  assert.equal(applied, 1);
  assert.deepEqual(f.calls, []);
});
