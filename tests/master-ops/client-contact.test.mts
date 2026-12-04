import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as phone from '../../src/lib/phone/normalize-phone.ts';
import * as search from '../../src/lib/search/normalize-search.ts';

function moduleAt(path: string, mocks: Record<string, unknown>) {
  const source = readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: Record<string, unknown> = {};
  new Function('require', 'exports', 'console', js)((key: string) => {
    assert.ok(key in mocks, 'Unexpected import ' + key); return mocks[key];
  }, exports, { warn() {} });
  return exports;
}
const contact = moduleAt('src/lib/clients/contact-edit.ts', { '../phone/normalize-phone': phone });
const normalize = contact.normalizeClientContact as (input: { fullName: string; phone: string; notes: string }) => { fullName: string; phone: string | null; notes: string | null };
test('contact normalization reuses the canonical national/international phone helper', () => {
  for (const value of ['0414 061-88-41', '+584140618841', '584140618841', '4140618841', '0058 414 0618841']) {
    assert.deepEqual(normalize({ fullName: '  José Pérez  ', phone: value, notes: '  Nota  ' }), { fullName: 'José Pérez', phone: '+584140618841', notes: 'Nota' });
  }
  assert.equal(normalize({ fullName: 'Ana', phone: '+1 415 555 1234', notes: '' }).phone, '+14155551234');
  assert.equal(normalize({ fullName: 'Ana', phone: '', notes: '' }).phone, null);
});
test('invalid inputs cannot silently erase an invalid phone', () => {
  for (const patch of [{ fullName: '' }, { fullName: 'x'.repeat(161) }, { phone: '123' }, { notes: 'x'.repeat(2001) }]) {
    assert.throws(() => normalize({ fullName: 'Ana', phone: '+584140618841', notes: '', ...patch }));
  }
});
function harness(options: { denied?: boolean; rpcError?: unknown; refreshFails?: boolean } = {}) {
  const calls: { name: string; args: unknown }[] = [];
  const supabase = { async rpc(name: string, args: unknown) { calls.push({ name, args }); return { data: { id: 7, full_name: 'Ana' }, error: options.rpcError }; } };
  const auth = { async requireMasterOrAdminContext() { if (options.denied) throw new Error('No autorizado.'); return { supabase }; } };
  const action = moduleAt('src/app/app/master/ops/clients/actions.ts', {
    '@/lib/auth': auth, '@/lib/clients/contact-edit': contact,
    'next/cache': { revalidatePath(path: string) { calls.push({ name: 'refresh', args: path }); if (options.refreshFails) throw new Error('offline'); } },
  }).saveMasterClientContactAction as (v: Record<string, unknown>) => Promise<{ ok: boolean; message?: string }>;
  return { action, calls };
}
const input = { clientId: 7, fullName: 'Ana', phone: '04140618841', notes: '', expectedUpdatedAt: null };
test('the save action authenticates and whitelists only contact fields, ignoring forged assignment or fund input', async () => {
  const { action, calls } = harness();
  assert.equal((await action({ ...input, clientType: 'own', fundBalanceUsd: 999, primaryAdvisorId: 'forged' })).ok, true);
  assert.deepEqual(calls[0], { name: 'master_update_client_contact_v1', args: { p_client_id: 7, p_full_name: 'Ana', p_phone: '+584140618841', p_notes: null, p_expected_updated_at: null } });
  assert.ok(!calls.some(c => c.args === '/app/master/dashboard'));
});
test('permission, validation and stale errors are readable and do not refresh after rejection', async () => {
  for (const error of [{ message: 'La ficha del cliente cambió mientras la editabas. Recarga la ficha.' }, { code: '23505', message: 'duplicate key constraint secret' }]) {
    const { action, calls } = harness({ rpcError: error }); const result = await action(input);
    assert.equal(result.ok, false); assert.match(result.message!, /ficha|teléfono/); assert.equal(calls.length, 1); assert.doesNotMatch(result.message!, /constraint/);
  }
  const { action, calls } = harness({ denied: true }); assert.equal((await action(input)).ok, false); assert.equal(calls.length, 0);
});
test('refresh failure cannot turn a committed contact update into an apparent failure', async () => {
  assert.equal((await harness({ refreshFails: true }).action(input)).ok, true);
});
test('directory is empty on entry, searches centrally only on demand, and reads only one selected profile', async () => {
  const calls: string[] = [];
  const query: Record<string, unknown> = {};
  for (const method of ['select', 'eq']) query[method] = () => { calls.push(method); return query; };
  query.maybeSingle = async () => ({ data: { id: 7 }, error: null });
  const data = moduleAt('src/app/app/master/ops/clients/data.ts', {
    'server-only': {}, '@/lib/auth': { async requireMasterOrAdminContext() { return { supabase: { from(table: string) { calls.push(table); return query; } } }; } },
    '@/lib/search/client-search': { async searchClientSummaries(_db: unknown, q: string, limit: number) { calls.push(q + ':' + limit); return []; } },
    '@/lib/search/normalize-search': search,
  });
  const load = data.loadMasterClientDirectory as (q: string, id: number | null) => Promise<unknown>;
  await load('', null); assert.deepEqual(calls, []);
  await load('José', null); assert.deepEqual(calls, ['jose:20']);
  calls.length = 0; await load('', 7); assert.deepEqual(calls, ['clients', 'select', 'eq']);
  await assert.rejects(() => load('', -1));
});
test('navigation stays in Master Ops, preserves the return date, and does not prefetch the directory', () => {
  const page = readFileSync('src/app/app/master/ops/clients/page.tsx', 'utf8');
  assert.match(page, /ReturnContextField/); assert.match(page, /BackLink fallbackHref="\/app\/master\/ops"/);
  assert.doesNotMatch(page, /master\/dashboard|fund_balance|primary_advisor_id/);
  const workspace = readFileSync('src/components/orders/OrdersWorkspaceClient.tsx', 'utf8');
  assert.match(workspace, /!isAdminSurface \? <ContextLink href="\/app\/master\/ops\/clients" prefetch=\{false\}/);
});
