import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import type { MenuDocument } from '../../src/lib/brands/menu-model.ts';
import { decodeOrderMenuGraph, defaultMenuOrderSelection, menuQuoteDetailLines, quoteMenuOrder, type MenuOrderQuote } from '../../src/lib/brands/order-menu.ts';
import { readTastingBalances } from '../../src/lib/brands/tasting.ts';
import { readMenuStockSnapshot } from '../../src/lib/brands/inventory-menu.ts';
import { repeatMenuQuote } from '../../src/lib/brands/order-menu-repeat.ts';
import { verifyMasterReturnToAdvisor } from '../master-ops/return-to-advisor-postgres-checks.ts';

export async function verifyTastingCampaign(db: PGlite, t: TestContext, entries: { entryId: string; document: MenuDocument }[]) {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const auth = async (n = 2, role = 'authenticated') => { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [n ? id(n) : '']); await db.exec('set role ' + role); };
  const one = async <T = unknown>(sql: string, args: unknown[] = []) => (await db.query<{ v: T }>(sql, args)).rows[0]?.v;
  await db.exec('reset role');
  await db.exec(readFileSync('supabase/migrations/20261202151533_muerdeme_saved_order_configuration_v1.sql', 'utf8'));
  // Compare the same ordinary VIVO insert before/after the pricing patch.
  const vivoPrice = async () => {
    await auth(4); await db.exec('begin');
    try {
      const order = await one<number>(`insert into public.orders(client_id,order_number,source,status,created_by_user_id,attributed_advisor_id,extra_fields)
        values(1,'VIVO-CONTROL','advisor','queued',$1,$1,'{"pricing":{"fx_rate":860}}')returning id as v`, [id(2)]);
      return (await db.query(`insert into public.order_items(order_id,product_id,qty,pricing_origin_currency,pricing_origin_amount)
        values($1,3,2,'USD',2.5) returning pricing_origin_currency,pricing_origin_amount,line_total_usd`, [order])).rows;
    } finally { await db.exec('rollback'); await db.exec('reset role'); }
  };
  const beforeVivo = await vivoPrice();
  await db.exec(readFileSync('supabase/migrations/20261202173510_muerdeme_tasting_campaign_v1.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261202174825_muerdeme_tasting_private_access_v1.sql', 'utf8'));
  assert.deepEqual(await vivoPrice(), beforeVivo);
  const baseline = await db.query('select * from public.order_payments');
  const wallets = await db.query('select * from public.advisor_commission_closures');
  await auth();
  const balances = async () => readTastingBalances(await one('select public.muerdeme_tasting_balances_v1() as v'));
  const burger = entries.find(e => e.document.kind === 'burger')!;
  const graph = decodeOrderMenuGraph(await one('select public.muerdeme_order_menu_graph_v1($1) as v', [burger.entryId]));
  const root = graph.entries.find(e => e.entryId === burger.entryId)!;
  const selection = { ...defaultMenuOrderSelection(root, 'double_fries'), tastingAdvisorId: id(2) };
  const gift = quoteMenuOrder(graph, selection);
  const withExtras = quoteMenuOrder(graph, { ...selection, extras: root.document.variants[0].burger!.extras.map(e => ({ entryId: e.entryId, variantKey: e.variantKey, quantity: 1 })) });
  const normal = quoteMenuOrder(graph, defaultMenuOrderSelection(root, 'double_fries'));
  const createOrder = () => one<number>(`insert into public.orders(client_id,order_number,source,status,created_by_user_id,attributed_advisor_id,extra_fields)
    values(1,'DEG-TEST','advisor','queued',$1,$1,'{"pricing":{"fx_rate":860}}') returning id as v`, [id(2)]);
  const add = (order: number, q = gift) => one<number>(`insert into public.order_items(order_id,product_id,qty,notes,pricing_origin_currency,pricing_origin_amount)
    values($1,$2,1,$3,'USD',$4) returning id as v`, [order, q.productId, menuQuoteDetailLines(q).join('\n'), q.unitUsd]);
  // Include the real ordinary-catalog guard: the earlier menu-only fixture
  // missed that adapters are intentionally inactive in the VIVO catalogue.
  await db.exec('reset role');
  await db.exec(`create or replace function auth.jwt()returns jsonb language sql stable as $$select jsonb_build_object('role','authenticated')$$;
    alter table public.order_items add column if not exists crm_coupon_source_currency text,
      add column if not exists crm_coupon_source_amount numeric,add column if not exists crm_coupon_discount_usd numeric;
  `);
  await db.exec(readFileSync('tests/brands/fixtures/crm-order-item-guard-20261203.sql', 'utf8'));
  await db.exec(`create trigger crm_order_items_guard before insert or update on public.order_items
    for each row execute function app_private.crm_order_item_guard_v1()`);
  await auth();
  await t.test('the installed ordinary guard reproduces the inactive adapter failure before the correction', async () => {
    const order = await createOrder();
    await assert.rejects(() => add(order), /ya no está disponible/);
    assert.equal(await one('select count(*)::int as v from public.order_items where order_id=$1', [order]), 0);
  });
  await db.exec('reset role');
  const catalogueBefore = await db.query('select * from public.products order by id');
  await db.exec(readFileSync('supabase/migrations/20261203142254_muerdeme_configured_advisor_drafts_v1.sql', 'utf8'));
  assert.deepEqual(await db.query('select * from public.products order by id'), catalogueBefore);
  assert.deepEqual(await vivoPrice(), beforeVivo);
  await auth();
  await t.test('an inactive VIVO product or an unconfigured adapter stays blocked after the correction', async () => {
    const order = await createOrder();
    await db.exec('reset role; update public.products set is_active=false where id=3'); await auth();
    await assert.rejects(() => one(`insert into public.order_items(order_id,product_id,qty,notes,pricing_origin_currency,pricing_origin_amount)
      values($1,3,1,$2,'USD',0) returning id as v`, [order, menuQuoteDetailLines(gift).join('\n')]), /ya no está disponible/);
    await assert.rejects(() => one(`insert into public.order_items(order_id,product_id,qty,pricing_origin_currency,pricing_origin_amount)
      values($1,$2,1,'USD',0) returning id as v`, [order, gift.productId]), /ya no está disponible/);
    await db.exec('reset role; update public.products set is_active=true where id=3'); await auth();
  });
  const orders: number[] = [], items: number[] = [];
  await t.test('a forged Muérdeme marker cannot reprice a VIVO item after the ordinary-pricing patch', async () => {
    const order = await createOrder();
    await assert.rejects(() => one(`insert into public.order_items(order_id,product_id,qty,notes,pricing_origin_currency,pricing_origin_amount)
      values($1,3,1,$2,'USD',0) returning id as v`, [order,menuQuoteDetailLines(gift).join('\n')]));
    assert.equal(await one('select count(*)::int as v from public.order_items where order_id=$1', [order]),0);
  });
  await t.test('tasting quotes agree in SQL/JS: all burgers simple/double include fries; extras stay chargeable', async () => {
    for (const entry of entries.filter(e => e.document.kind === 'burger')) {
      const g = decodeOrderMenuGraph(await one('select public.muerdeme_order_menu_graph_v1($1)as v', [entry.entryId]));
      const r = g.entries.find(e => e.entryId === entry.entryId)!;
      for (const variant of r.document.variants.filter(v => v.burger?.includedFries)) {
        for (const extras of [[], variant.burger!.extras.map(e => ({ entryId: e.entryId, variantKey: e.variantKey, quantity: 1 }))]) {
          const s = { ...defaultMenuOrderSelection(r, variant.key), tastingAdvisorId: id(2), extras };
          const q = quoteMenuOrder(g, s);
          assert.equal(q.unitUsd, extras.length);
          assert.deepEqual(await one('select public.muerdeme_order_quote_v1($1,$2)as v', [s, q.revisions]), q);
        }
      }
    }
    assert.throws(() => quoteMenuOrder(graph, { ...selection, variantKey: 'single' }), /papas/);
    assert.equal(repeatMenuQuote(graph, gift).selection.tastingAdvisorId, undefined);
    assert.equal(repeatMenuQuote(graph, gift).unitUsd, normal.unitUsd);
    assert.throws(() => quoteMenuOrder(graph, { ...selection, tastingAdvisorId: 'invalid' }));
    await assert.rejects(() => one('select public.muerdeme_order_quote_v1($1,$2)as v', [{ ...selection, tastingAdvisorId: id(4) }, gift.revisions]), /cupos/);
  });
  await t.test('five reservations are counted once; a sixth cannot be saved, even with another request', async () => {
    assert.equal((await balances())[0].available, 5);
    for (let i = 0; i < 5; i++) { const order = await createOrder(); orders.push(order); items.push(await add(order, i ? gift : withExtras)); }
    assert.equal((await balances())[0].available, 0); assert.equal((await balances())[0].reserved, 5);
    const sixth = await createOrder(); await assert.rejects(() => add(sixth), /cinco degustaciones/);
    await db.query('update public.order_items set notes=notes where id=$1', [items[0]]);
    assert.equal((await balances())[0].reserved, 5);
    const lines = (await db.query<{ notes: string; line_total_usd: string }>('select notes,line_total_usd from public.order_items where id=$1', [items[0]])).rows[0];
    assert.equal(Number(lines.line_total_usd), 2); assert.deepEqual(readMenuStockSnapshot(lines.notes)!.lines, []);
    assert.equal(await one('select app_private.muerdeme_order_has_burger_v1($1)as v', [orders[0]]), false);
  });
  await verifyMasterReturnToAdvisor(db, t, orders[1]);
  await t.test('cancellation releases; reopening reserves again; delivered gifts never restore a used allowance', async () => {
    await auth(4);
    await db.query("update public.orders set status='cancelled' where id=$1", [orders[0]]);
    assert.equal((await balances())[0].available, 1);
    await db.query("update public.orders set status='ready' where id=$1", [orders[0]]);
    assert.equal((await balances())[0].available, 0);
    await db.query("update public.orders set status='delivered' where id=$1", [orders[0]]);
    assert.equal((await balances())[0].used, 1); assert.equal((await balances())[0].reserved, 4);
    await db.query("update public.orders set status='cancelled' where id=$1", [orders[0]]);
    assert.equal((await balances())[0].used, 1);
    await assert.rejects(() => db.query('delete from public.order_items where id=$1', [items[0]]), /ya fue entregada/);
    await assert.rejects(() => db.query('update public.orders set client_id=2 where id=$1', [orders[0]]), /destinatario|cliente/);
  });
  await t.test('same-transaction rebuild releases and re-reserves without doubling or losing the gift', async () => {
    await auth(4);
    const saved = await one<string>('select notes as v from public.order_items where id=$1', [items[1]]);
    await db.exec('begin');
    try {
      await db.query('delete from public.order_items where id=$1', [items[1]]);
      items[1] = await one<number>(`insert into public.order_items(order_id,product_id,qty,notes,pricing_origin_currency,pricing_origin_amount)
        values($1,$2,1,$3,'USD',0) returning id as v`, [orders[1], gift.productId, saved]);
      await db.exec('commit');
    } catch (e) { await db.exec('rollback'); throw e; }
    assert.equal((await balances())[0].available, 0); assert.equal((await balances())[0].reserved, 4);
  });
  await t.test('a paid additional burger counts for incentives; a gift with paid extras does not', async () => {
    assert.equal(await one('select app_private.muerdeme_order_has_burger_v1($1)as v', [orders[1]]), false);
    await add(orders[1], normal);
    assert.equal(await one('select app_private.muerdeme_order_has_burger_v1($1)as v', [orders[1]]), true);
    assert.equal((await balances())[0].available, 0);
  });
  await t.test('released allowance cannot overbook by reopening a cancelled order', async () => {
    await db.query("update public.orders set status='cancelled' where id=$1", [orders[2]]);
    await auth(); const replacement = await createOrder(); await add(replacement);
    await auth(4);
    await assert.rejects(() => db.query("update public.orders set status='ready' where id=$1", [orders[2]]), /No hay cupos/);
    await assert.rejects(() => db.query("update public.orders set status='delivered' where id=$1", [orders[2]]), /No hay cupos/);
    assert.equal((await balances())[0].available, 0);
  });
  await t.test('removal restores a reserved allowance and forged writes/anonymous reads are rejected', async () => {
    await db.query('delete from public.order_items where id=$1', [items[3]]);
    assert.equal((await balances())[0].available, 1);
    await assert.rejects(() => db.exec("update app_private.muerdeme_tasting_uses set status='released'"), /permission denied/);
    await auth(5); assert.deepEqual(await balances(), []);
    await assert.rejects(() => one('select public.muerdeme_order_quote_v1($1,$2)as v', [selection, gift.revisions]), /cupos/);
    await auth(0, 'anon'); await assert.rejects(() => balances(), /permission denied/);
    await auth(3); await assert.rejects(() => balances(), /sesión activa/);
    await assert.rejects(() => db.query('select * from app_private.muerdeme_tasting_uses'), /permission denied/);
    await db.exec('reset role');
    assert.deepEqual(await db.query('select * from public.order_payments'), baseline);
    assert.deepEqual(await db.query('select * from public.advisor_commission_closures'), wallets);
  });
}
