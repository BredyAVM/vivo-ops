import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { TestContext } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';

/** Runs inside the full installed burger/campaign fixture, with all five slots reserved. */
export async function verifyMasterReturnToAdvisor(db: PGlite, t: TestContext, orderId: number) {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const auth = async (n: number, role = 'authenticated') => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [n ? id(n) : '']);
    await db.exec('set role ' + role);
  };
  const read = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
  const command = (reason = 'Cliente solicita cambiar la fecha', recalculate = false) =>
    read('select public.master_ops_return_to_advisor_v1($1,$2,$3) as result', [orderId, reason, recalculate]);
  await db.exec('reset role');
  await db.exec(readFileSync('supabase/migrations/20261204150707_master_ops_return_to_advisor_session.sql', 'utf8'));
  await db.exec(`grant select,insert on public.order_timeline_events,public.order_timeline_event_recipients to authenticated;
    grant select on public.exchange_rates to authenticated;
    grant select,update on public.orders to service_role;
    alter role service_role bypassrls;
    alter table public.orders enable row level security;
    create policy return_test_read on public.orders for select to authenticated using(true);
    create policy return_test_update on public.orders for update to authenticated
      using(public.is_master_or_admin() or (public.has_role('advisor') and attributed_advisor_id=auth.uid() and status in ('created','queued')))
      with check(public.is_master_or_admin() or (public.has_role('advisor') and attributed_advisor_id=auth.uid() and status in ('created','queued')));`);
  const quota = () => read('select * from app_private.muerdeme_tasting_uses order by order_item_id');
  const beforeQuota = await quota();
  const beforeItems = await read('select * from public.order_items where order_id=$1 order by id', [orderId]);
  const beforeMoney = await read('select total_usd,total_bs_snapshot,extra_fields from public.orders where id=$1', [orderId]);
  const beforePricing = (beforeMoney[0].extra_fields as Record<string, unknown>).pricing;

  await t.test('legacy service-role return reproduces the real missing-session error', async () => {
    await auth(0, 'service_role');
    await assert.rejects(() => read("update public.orders set status='created' where id=$1", [orderId]), /sesión activa/);
  });
  await t.test('anonymous, advisor, counter and inactive identities cannot use the Ops command', async () => {
    for (const [n, role] of [[0, 'anon'], [0, 'authenticated'], [2, 'authenticated'], [5, 'authenticated'], [3, 'authenticated']] as const) {
      await auth(n, role);
      await assert.rejects(command, /permission denied|No autorizado/);
    }
  });
  await t.test('Master-only returns from queue, kitchen and ready preserve the same five reservations', async () => {
    for (const status of ['queued', 'confirmed', 'in_kitchen', 'ready']) {
      await auth(4);
      await read("update public.orders set status=$2::public.order_status,extra_fields=extra_fields-'review',sent_to_kitchen_at=now(),kitchen_started_at=now(),ready_at=now(),needs_reapproval=true where id=$1", [orderId, status]);
      const [{ result }] = await command();
      assert.equal((result as { ok: boolean }).ok, true);
      const [order] = await read('select * from public.orders where id=$1', [orderId]);
      assert.equal(order.status, 'created');
      for (const key of ['sent_to_kitchen_at', 'sent_to_kitchen_by', 'eta_minutes', 'kitchen_started_at', 'kitchen_operator_id', 'ready_at']) assert.equal(order[key], null);
      assert.equal(order.needs_reapproval, false);
      assert.equal(order.last_modified_by, id(4));
      assert.deepEqual((order.extra_fields as Record<string, unknown>).pricing, beforePricing);
      await db.exec('reset role');
      assert.deepEqual(await quota(), beforeQuota);
      assert.deepEqual(await read('select * from public.order_items where order_id=$1 order by id', [orderId]), beforeItems);
      assert.deepEqual(await read('select total_usd,total_bs_snapshot from public.orders where id=$1', [orderId]),
        beforeMoney.map(({ total_usd, total_bs_snapshot }) => ({ total_usd, total_bs_snapshot })));
      const events = await read("select id,actor_user_id,payload from public.order_timeline_events where order_id=$1 and event_type='order_returned_to_review' order by id desc limit 1", [orderId]);
      assert.equal(events[0].actor_user_id, id(4));
      assert.equal((events[0].payload as { previous_status: string }).previous_status, status);
      const recipients = await read('select target_role,target_user_id,requires_action from public.order_timeline_event_recipients where event_id=$1', [events[0].id]);
      assert.ok(recipients.some(r => r.target_user_id === id(2) && r.requires_action === true));
      assert.equal(recipients.some(r => r.target_role === 'kitchen'), status !== 'queued');
      const count = await read('select count(*) from public.order_timeline_events where order_id=$1', [orderId]);
      await auth(4);
      const [{ result: replay }] = await command();
      assert.equal((replay as { replayed: boolean }).replayed, true);
      assert.deepEqual(await read('select count(*) from public.order_timeline_events where order_id=$1', [orderId]), count);
    }
  });
  await t.test('the assigned advisor can reschedule the returned order; reapproval keeps the same reservation', async () => {
    await auth(2);
    await read(`update public.orders set extra_fields=jsonb_set(extra_fields-'review','{schedule}',
      '{"date":"2026-12-04","time_24":"18:00"}') where id=$1`, [orderId]);
    await auth(4);
    await read("update public.orders set status='queued' where id=$1", [orderId]);
    await db.exec('reset role');
    assert.equal(((await read('select extra_fields from public.orders where id=$1', [orderId]))[0].extra_fields as { schedule: { date: string } }).schedule.date, '2026-12-04');
    assert.deepEqual(await quota(), beforeQuota);
  });
  await t.test('history failure rolls back the state change without touching the tasting reservation', async () => {
    await auth(4);
    await read("update public.orders set status='in_kitchen',extra_fields=extra_fields-'review' where id=$1", [orderId]);
    await db.exec('reset role');
    await db.exec(`create function public.reject_return_test_event() returns trigger language plpgsql as $$begin raise exception 'test history unavailable';end$$;
      create trigger reject_return_test_event before insert on public.order_timeline_events for each row execute function public.reject_return_test_event();`);
    await auth(4);
    await assert.rejects(command, /test history unavailable/);
    assert.equal((await read('select status from public.orders where id=$1', [orderId]))[0].status, 'in_kitchen');
    await db.exec('reset role; drop trigger reject_return_test_event on public.order_timeline_events; drop function public.reject_return_test_event()');
    assert.deepEqual(await quota(), beforeQuota);
  });
  await t.test('Admin can return; recalculation is explicit and does not reprice the gift', async () => {
    await auth(1);
    const [{ result }] = await command('Revisar fecha y tasa', true);
    assert.equal((result as { ok: boolean }).ok, true);
    const [order] = await read('select extra_fields from public.orders where id=$1', [orderId]);
    const pricing = (order.extra_fields as { pricing: Record<string, unknown> }).pricing;
    assert.equal(pricing.recalculation_required, true);
    assert.equal(pricing.total_usd, (beforePricing as Record<string, unknown>).total_usd);
    await db.exec('reset role');
    assert.deepEqual(await quota(), beforeQuota);
  });
  await t.test('invalid motives and post-dispatch/closed states cannot reopen ordinary editing', async () => {
    await auth(4);
    await assert.rejects(() => command('   '), /motivo/);
    await assert.rejects(() => command('x'.repeat(1201)), /motivo/);
    // Roll back each status so this test never consumes or releases a real slot.
    for (const status of ['out_for_delivery', 'delivered', 'cancelled']) {
      await db.exec('begin');
      try {
        await read('update public.orders set status=$2::public.order_status where id=$1', [orderId, status]);
        await assert.rejects(command, /ya salió/);
      } finally { await db.exec('rollback'); }
    }
  });
  await db.exec(`reset role; drop policy return_test_read on public.orders;
    drop policy return_test_update on public.orders; alter table public.orders disable row level security;`);
  await auth(4);
  await read("update public.orders set status='queued',extra_fields=extra_fields-'review' where id=$1", [orderId]);
}
