import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const migration = (name) => read('supabase/migrations/' + name + '.sql');
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
function extract(sql, name, end = '$function$;') {
  const start = sql.search(new RegExp('create (?:or replace )?function ' + name.replaceAll('.', '\\.') + '\\('));
  assert.ok(start >= 0, name);
  const finish = sql.indexOf(end, start);
  assert.ok(finish >= 0, name);
  return sql.slice(start, finish + end.length);
}

test('Master writer preserves the operator and optional delegation, with no second contact command', () => {
  const src = read('src/app/app/master/dashboard/actions.ts');
  const start = src.indexOf('export async function createOrderAction');
  assert.ok(start >= 0);
  const create = src.slice(start, src.indexOf('const orderId = Number(createdOrder.id)', start));
  assert.match(create, /await requireMasterOrAdmin\(\)/);
  assert.match(create, /quote_only: false/);
  assert.match(create, /created_by_user_id: user.id,\s+attributed_advisor_id: attributedAdvisorId,/);
  assert.match(create, /await generateUniqueOrderNumber\(supabase\)/);
  assert.match(src, /VO-\$\{todayKey\(\)\}-\$\{pad4/);
  assert.doesNotMatch(create, /advisor_creation_idempotency_key|first_contact_v1/);
  assert.match(read('src/app/app/master/ops/actions.ts'), /createOrderAction\(/);
});

test('Automatic initiator in the commercial intake fixture', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(read('tests/brands/fixtures/commercial-intake-schema.sql'));
    const counter = migration('20260727181211_counter_block_7_atomic_direct_sale');
    await db.exec(extract(counter, 'public.counter_create_direct_sale').replace(
      'public.counter_create_direct_sale(', 'public.counter_create_direct_sale_without_commercial_guard_v1('));
    await db.exec(extract(counter, 'public.trg_order_items_set_pricing'));
    // Use the real Counter writer and replay check. Only its external stock check
    // and effective clock are stand-ins, including a forced late rejection.
    await db.exec(`
      create trigger original_pricing before insert or update on public.order_items
        for each row execute function public.trg_order_items_set_pricing();
      create function app_private.inventory_order_effective_at_v1(bigint) returns timestamptz
        language sql as $$select now()$$;
      create function app_private.counter_assert_commercial_products_sellable_v1(timestamptz,bigint[])
        returns void language plpgsql as $$begin
          if current_setting('test.reject_sale',true)='yes' then raise exception 'late rejection'; end if;
        end$$;
      revoke all on function public.counter_create_direct_sale_without_commercial_guard_v1(uuid,jsonb)
        from public,anon,authenticated;
    `);
    await db.exec(extract(migration('20260911200117_counter_commercial_suspension_guard'),
      'public.counter_create_direct_sale', '$$;'));
    await db.exec(extract(migration('20260822022047_client_primary_advisor_assignment_v1'),
      'app_private.rescue_orphan_client_from_live_order_v1'));
    await db.exec(migration('20261030175530_commercial_channels_clients_v1'));
    const tables = read('docs/primer-contacto/install.sql').split('create function app_private.first_contact_v1')[0];
    const trigger = read('docs/primer-contacto/automatic.sql');
    await db.exec('begin;\n' + tables + '\n' + trigger + '\ncommit;');
    const query = async (sql, args = []) => (await db.query(sql, args)).rows;
    const auth = async (actor) => {
      await db.exec('reset role');
      await query("select set_config('request.jwt.claim.sub',$1,false)", [uid(actor)]);
      await db.exec('set role authenticated');
    };
    const contacts = async () => {
      await db.exec('reset role');
      return query('select order_id,client_id,actor_id,advisor_id,team,source,initiator from app_private.order_first_contact_v1 order by order_id');
    };
    const sale = async (key, channel) => (await query('select public.counter_create_direct_sale($1,$2) as data',
      [key, { clientName: 'Ficticio', clientPhone: '584120099999', salesChannel: channel,
        scheduleAsap: true, fulfillment: 'pickup', paymentMethod: 'pos', paymentCurrency: 'VES',
        items: [{ productId: 1, qty: 2 }, { productId: 2, qty: 1 }] }]))[0].data;
    const amounts = (id) => query('select total_usd,total_bs_snapshot,source,attributed_advisor_id from public.orders where id=$1', [id]);
    const before = await query('select * from public.order_payments');
    const closures = await query('select * from public.advisor_commission_closures');
    await auth(5);
    const old = await sale(randomUUID(), 'in_person');
    const baseline = await amounts(old.id);
    assert.deepEqual(await contacts(), []);
    await db.exec('insert into app_private.contact_switch_v1 values(true)');

    await t.test('Counter sale, replay, permission and rollback after late failure', async () => {
      await auth(5);
      const key = randomUUID();
      const created = await sale(key, 'whatsapp');
      assert.deepEqual(await sale(key, 'whatsapp'), created);
      assert.deepEqual(await amounts(created.id), baseline);
      await assert.rejects(sale(key, 'in_person'), /counter_idempotency_key_reused/);
      await assert.rejects(query('select * from app_private.order_first_contact_v1'), /permission denied/);
      await db.exec("set test.reject_sale='yes'");
      await assert.rejects(sale(randomUUID(), 'in_person'), /late rejection/);
      await db.exec("set test.reject_sale='no'");
      assert.deepEqual(await contacts(), [{ order_id: created.id, client_id: created.clientId, actor_id: uid(5),
        advisor_id: null, team: 'counter', source: 'automatic', initiator: 'client' }]);
      assert.equal((await query('select * from public.orders')).length, 3);
    });

    await t.test('Master via Counter and normal delegated order keep separate team and attribution', async () => {
      await auth(4);
      const counterOrder = await sale(randomUUID(), 'in_person');
      const [{ id }] = await query(`insert into public.orders
        (order_number,client_id,created_by_user_id,attributed_advisor_id,source,status,extra_fields,sales_channel)
        values ('VO-20261229-0123',1,auth.uid(),$1,'advisor','created','{"ui":{"quote_only":false}}','advisor')
        returning id`, [uid(2)]);
      await query("update public.orders set status='cancelled',attributed_advisor_id=auth.uid() where id=$1", [id]);
      assert.deepEqual((await contacts()).slice(1), [
        { order_id: counterOrder.id, client_id: counterOrder.clientId, actor_id: uid(4),
          advisor_id: null, team: 'counter', source: 'automatic', initiator: 'client' },
        { order_id: id, client_id: 1, actor_id: uid(4), advisor_id: uid(2),
          team: 'master', source: 'automatic', initiator: 'client' },
      ]);
      assert.deepEqual(await query('select * from public.order_payments'), before);
      assert.deepEqual(await query('select * from public.advisor_commission_closures'), closures);
    });

    await t.test('Advisor command from a multi-role operator bypasses automatic capture', async () => {
      const previous = await contacts();
      await query("insert into public.user_roles values ($1,'advisor')", [uid(4)]);
      await auth(4);
      await query(`insert into public.orders
        (order_number,client_id,created_by_user_id,attributed_advisor_id,source,status,extra_fields,
          sales_channel,advisor_creation_idempotency_key)
        values ('VO-20261229-0124',1,auth.uid(),auth.uid(),'advisor','created',
          '{"ui":{"quote_only":false}}','advisor',$1)`, [randomUUID()]);
      assert.deepEqual(await contacts(), previous);
    });
  } finally {
    await db.close();
  }
});
