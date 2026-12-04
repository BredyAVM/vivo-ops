import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { paymentActionFailure } from '../../src/lib/payments/action-result.ts';

function fixture(options: { roles?: string[]; error?: unknown; replayed?: boolean; pushFails?: boolean; refreshFails?: boolean } = {}) {
  const calls: { name: string; value: unknown }[] = [];
  const source = readFileSync('src/app/app/master/ops/return-to-advisor-actions.ts', 'utf8');
  assert.doesNotMatch(source, /createSupabaseServiceRoleServer|\.from\(/);
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const modules: Record<string, unknown> = {
    '@/lib/auth': { async requireMasterOrAdminContext() {
      if (!(options.roles ?? ['master']).some(r => r === 'master' || r === 'admin')) throw new Error('No autorizado.');
      return { supabase: { async rpc(name: string, value: unknown) {
        calls.push({ name, value });
        return { error: options.error, data: { ok: true, orderId: 4462, replayed: options.replayed ?? false,
          advisorUserId: 'advisor', payload: { reason: 'Cambiar fecha' } } };
      } } };
    } },
    '@/lib/payments/action-result': { paymentActionFailure },
    '@/lib/push': { async sendPushToAdvisorDevices(value: unknown) {
      calls.push({ name: 'push', value });
      if (options.pushFails) throw new Error('test push offline');
    } },
    'next/cache': { revalidatePath(value: unknown) {
      calls.push({ name: 'refresh', value });
      if (options.refreshFails) throw new Error('test refresh failed');
    } },
  };
  const exports: Record<string, unknown> = {};
  new Function('require', 'exports', 'console', js)((name: string) => {
    assert.ok(name in modules, `Unexpected import ${name}`); return modules[name];
  }, exports, { warn() {} });
  return { calls, action: exports.returnMasterOpsOrderToAdvisorAction as (input: { orderId: number; reason: string; recalculatePricing?: boolean }) => Promise<{ ok: boolean; message?: string }> };
}
const input = { orderId: 4462, reason: '  Cambiar fecha  ' };

test('Master-only session invokes exactly one authenticated command, then advisor push and refresh', async () => {
  const { action, calls } = fixture();
  assert.equal((await action(input)).ok, true);
  assert.deepEqual(calls[0], { name: 'master_ops_return_to_advisor_v1', value: {
    p_order_id: 4462, p_reason: 'Cambiar fecha', p_recalculate_pricing: false,
  } });
  assert.equal(calls.filter(c => c.name === 'push').length, 1);
  assert.ok(calls.some(c => c.name === 'refresh' && c.value === '/app/master/ops'));
  assert.ok(!calls.some(c => c.value === '/app/master/dashboard'));
});
test('unauthorized roles and invalid inputs cannot send the command', async () => {
  for (const roles of [[], ['advisor'], ['counter'], ['kitchen']]) {
    const { action, calls } = fixture({ roles });
    assert.equal((await action(input)).ok, false); assert.equal(calls.length, 0);
  }
  for (const patch of [{ orderId: 0 }, { orderId: 1.2 }, { reason: '' }, { reason: 'x'.repeat(1201) }]) {
    const { action, calls } = fixture();
    assert.equal((await action({ ...input, ...patch })).ok, false); assert.equal(calls.length, 0);
  }
});
test('a database validation crosses the action boundary as readable data, not a React exception', async () => {
  const { action, calls } = fixture({ error: { message: 'La orden ya salió del local; no puede devolverse al asesor.' } });
  const result = await action(input);
  assert.equal(result.ok, false); assert.match(result.message!, /ya salió/);
  assert.equal(calls.length, 1);
});
test('technical errors are not leaked and notifications are not sent after failure', async () => {
  const { action, calls } = fixture({ error: { message: 'permission denied for table internal_secret' } });
  const result = await action(input);
  assert.equal(result.ok, false); assert.doesNotMatch(result.message!, /internal_secret/);
  assert.equal(calls.length, 1);
});
test('a repeated return does not send another push', async () => {
  const { action, calls } = fixture({ replayed: true });
  assert.equal((await action(input)).ok, true);
  assert.equal(calls.filter(c => c.name === 'push').length, 0);
});
test('push or refresh failure cannot misreport a committed return as failed', async () => {
  for (const options of [{ pushFails: true }, { refreshFails: true }]) {
    const { action } = fixture(options);
    assert.equal((await action(input)).ok, true);
  }
});
test('the workspace uses the new Ops action; the legacy dashboard action remains isolated', () => {
  const workspace = readFileSync('src/components/orders/OrdersWorkspaceClient.tsx', 'utf8');
  assert.match(workspace, /result = await returnMasterOpsOrderToAdvisorAction\(/);
  assert.doesNotMatch(workspace, /returnToCreatedAction/);
});
test('Ops never offers return-to-advisor after physical dispatch or a completed return', () => {
  const source = readFileSync('src/app/app/master/ops/operational-rules.ts', 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: Record<string, unknown> = {};
  new Function('require', 'exports', js)(() => ({ canReturnOrderToAdvisor: () => true }), exports);
  const canReturn = exports.canReturnMasterOpsOrderToAdvisor as (order: { status: string; returnedToAdvisor?: boolean }) => boolean;
  for (const status of ['created', 'queued', 'confirmed', 'in_kitchen', 'ready']) assert.equal(canReturn({ status }), true);
  for (const status of ['out_for_delivery', 'delivered', 'cancelled']) assert.equal(canReturn({ status }), false);
  assert.equal(canReturn({ status: 'created', returnedToAdvisor: true }), false);
});
