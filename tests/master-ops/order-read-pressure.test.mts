import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createOrderReadQueue } from '../../src/lib/refresh/order-read-queue.ts';

test('a burst on the same order has one active read and at most one fresh follow-up', async () => {
  const calls: number[] = [];
  const first = Promise.withResolvers<string>();
  const next = Promise.withResolvers<string>();
  const read = createOrderReadQueue(async ({ orderId }) => {
    calls.push(orderId);
    return calls.length === 1 ? first.promise : next.promise;
  });

  const firstRead = read(42, 'current');
  assert.equal(read(42, 'current'), firstRead);
  const followUp = read(42, 'updated');
  for (let count = 0; count < 20; count++) assert.equal(read(42, `refresh-${count}`), followUp);
  await Promise.resolve();
  assert.deepEqual(calls, [42]);
  first.resolve('old');
  assert.equal(await firstRead, 'old');
  await Promise.resolve();
  assert.deepEqual(calls, [42, 42]);
  const latestRead = read(42, 'refresh-19');
  next.resolve('new');
  assert.equal(await followUp, 'new');
  assert.equal(await latestRead, 'new');
  assert.deepEqual(calls, [42, 42]);
});

test('a failed read does not prevent a newer read or block a different order', async () => {
  const first = Promise.withResolvers<number>();
  let firstOrderReads = 0;
  const read = createOrderReadQueue(async ({ orderId }) => {
    if (orderId === 1 && ++firstOrderReads === 1) return first.promise;
    return orderId;
  });
  const failed = assert.rejects(read(1, 'older'), /timeout/);
  const refreshed = read(1, 'newer');
  assert.equal(await read(2, 'current'), 2);
  first.reject(new Error('timeout'));
  await failed;
  assert.equal(await refreshed, 1);
  assert.equal(firstOrderReads, 2);
});

test('the shared detail retains payments and defers both stock calculations to the Inventory tab', () => {
  const actions = readFileSync(new URL('../../src/app/app/master/ops/actions.ts', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../src/components/orders/OrdersWorkspaceClient.tsx', import.meta.url), 'utf8');
  const detail = actions.slice(actions.indexOf('export async function loadMasterOpsOrderDetailAction'), actions.indexOf('export async function loadMasterOpsOrderInventoryAction'));
  assert.match(detail, /read_order_financial_activity/);
  assert.match(detail, /paymentReports: mappedPaymentReports/);
  assert.match(detail, /pickupChangeRequests,/);
  assert.doesNotMatch(detail, /inventory_preview_order_commitment_v1|inventory_order_route_options_v1/);
  assert.match(client, /activeTab === "inventario" \? \(\s*<MasterOpsOrderInventoryPanel/);
  const inventory = actions.slice(actions.indexOf('export async function loadMasterOpsOrderInventoryAction'), actions.indexOf('export async function selectMasterOpsOrderInventoryRouteAction'));
  assert.match(inventory, /await requireMasterOrAdminContext\(\)/);
  assert.match(inventory, /await observeServerOperation\([\s\S]*inventory_preview_order_commitment_v1[\s\S]*await observeServerOperation\([\s\S]*inventory_order_route_options_v1/);
});
