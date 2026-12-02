import test from 'node:test';
import assert from 'node:assert/strict';
import { openMuerdemeSalesSql } from '../../scripts/open-muerdeme-sales-20261202.ts';

const actors = { admin: '00000000-0000-4000-8000-000000000001', advisor: '00000000-0000-4000-8000-000000000002',
  master: '00000000-0000-4000-8000-000000000003', counter: '00000000-0000-4000-8000-000000000004' };
test('opening is a generated transaction with rollback as the default', () => {
  const sql = openMuerdemeSalesSql(actors);
  assert.match(sql, /^begin isolation level repeatable read;/);
  assert.match(sql, /rollback;$/); assert.doesNotMatch(sql, /\ncommit;/);
  assert.match(openMuerdemeSalesSql(actors, true), /commit;$/);
});
test('opening rejects missing actors and SQL injection instead of interpolating it', () => {
  assert.throws(() => openMuerdemeSalesSql({ ...actors, advisor: "';commit;--" }));
  assert.throws(() => openMuerdemeSalesSql({ admin: actors.admin } as typeof actors));
});
test('opening changes only the existing brand gate and checks the approved catalogue', () => {
  const sql = openMuerdemeSalesSql(actors);
  assert.equal((sql.match(/\nupdate /g) ?? []).length, 1);
  assert.match(sql, /update app_private.commercial_brands set sales_enabled=true where code='muerdeme' and sales_enabled=false/);
  assert.doesNotMatch(sql, /\n(?:insert|delete|create|alter|drop) /i);
  assert.match(sql, /document=doc::jsonb/); assert.match(sql, /policy.first_order_usd<>0.30/);
  assert.match(sql, /public.payment_reports/); assert.doesNotMatch(sql, /public.order_payments/);
});
test('opening checks real authenticated role reads and quote/stock boundaries before commit', () => {
  const sql = openMuerdemeSalesSql(actors, true);
  assert.match(sql, /set local role authenticated/); assert.match(sql, /public.has_role\(actor.key\)/);
  assert.match(sql, /public.muerdeme_order_menu_search_v1/); assert.match(sql, /public.muerdeme_order_menu_graph_v1/);
  assert.match(sql, /public.muerdeme_order_quote_v1/); assert.match(sql, /public.muerdeme_inventory_preview_v1/);
  assert.match(sql, /cases<>41/); assert.match(sql, /'priceAndStockChecks',164/);
  assert.match(sql, /Unexpected catalogue, stock or commercial writes/);
});
