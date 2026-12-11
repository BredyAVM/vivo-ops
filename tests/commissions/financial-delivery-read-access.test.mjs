import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const migration = read('supabase/migrations/20261211180251_commission_financial_delivery_read_access.sql');

test('commission financial reads restore only required columns and preserve delivery RLS', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role authenticated;
      create role anon;
      create schema auth;
      grant usage on schema public, auth to authenticated, anon;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
      create function public.is_master_or_admin() returns boolean language sql stable as
        $$select auth.uid() in ('00000000-0000-4000-8000-000000000001'::uuid,
                              '00000000-0000-4000-8000-000000000002'::uuid)$$;
      create function public.has_role(text) returns boolean language sql stable as
        $$select $1 = 'counter' and auth.uid() = '00000000-0000-4000-8000-000000000003'::uuid$$;
      create table public.delivery_settlements(id bigint primary key, order_id bigint, notes text);
      create table public.delivery_settlement_entries(
        id bigint primary key, settlement_id bigint, money_movement_id bigint, entry_type text,
        amount numeric, money_account_id bigint, notes text
      );
      alter table public.delivery_settlements enable row level security;
      alter table public.delivery_settlement_entries enable row level security;
      insert into public.delivery_settlements values (1, 101, 'private settlement notes');
      insert into public.delivery_settlement_entries values
        (1, 1, 201, 'cash_change_out', 2, 77, 'private entry notes');
      create table public.money_movements(id bigint, order_id bigint, amount_usd_equivalent numeric,
        status text, direction text, movement_type text, movement_group_id bigint);
      insert into public.money_movements values (201, 101, 2, 'confirmed', 'outflow', 'change_given', 301);
      create table public.payment_confirmation_operations(order_id bigint, movement_group_id bigint, request jsonb);
      grant select on public.money_movements, public.payment_confirmation_operations to authenticated;
      create table public.advisor_commission_periods(id bigint, goal_config jsonb);
      create table public.advisor_commission_closures(id bigint, period_id bigint, snapshot jsonb);
      insert into public.advisor_commission_periods values (11, '{"status":"published"}'), (12, '{"status":"published"}');
      insert into public.advisor_commission_closures values (111, 11, '{"agreed":100}'), (112, 12, '{"agreed":200}');
    `);
    // Install the real delivery policies rather than a more permissive fixture.
    const original = read('supabase/migrations/20260725204313_counter_block2_atomic_persistence.sql');
    await db.exec(original.slice(
      original.indexOf('create policy "Delivery settlements are operationally readable"'),
      original.indexOf('revoke all on public.counter_command_receipts')
    ));
    // Exercise the exact delivery-change expression installed in the financial
    // function: no copied/reduced approximation of its table dependencies.
    const accounting = read('supabase/migrations/20261030194122_delivery_change_snapshot_debt.sql');
    const expression = accounting.split('$replacement$')[1];
    await db.exec(`create function public.test_financial_delivery_change(p_order_id bigint)
      returns numeric language sql stable security invoker set search_path = '' as $$
      with change_accounting as (select 0::numeric payout_difference_usd, 0::numeric certified_change_usd)
      select ${expression} $$;
      revoke all on function public.test_financial_delivery_change(bigint) from public;
      grant execute on function public.test_financial_delivery_change(bigint) to authenticated;`);
    const auth = async (last = '1', role = 'authenticated') => {
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)",
        [`00000000-0000-4000-8000-${last.padStart(12, '0')}`]);
      await db.exec('set role ' + role);
    };
    const value = async (sql) => (await db.query(sql)).rows[0]?.v;
    const state = async () => {
      await db.exec('reset role');
      return (await db.query(`select jsonb_build_object(
        'periods', (select jsonb_agg(to_jsonb(p) order by id) from public.advisor_commission_periods p),
        'closures', (select jsonb_agg(to_jsonb(c) order by id) from public.advisor_commission_closures c),
        'policies', (select jsonb_agg(to_jsonb(p) order by tablename, policyname) from pg_policies p),
        'settlements', (select jsonb_agg(to_jsonb(s)) from public.delivery_settlements s),
        'entries', (select jsonb_agg(to_jsonb(e)) from public.delivery_settlement_entries e)
      ) v`)).rows[0].v;
    };
    const baseline = await state();

    await t.test('reproduces the permission error through the real accounting expression', async () => {
      await auth();
      await assert.rejects(() => db.query('select public.test_financial_delivery_change(101)'), /permission denied/);
    });
    await t.test('migration is idempotent and leaves November, policies and all business rows unchanged', async () => {
      await db.exec('reset role');
      await db.exec(migration);
      await db.exec(migration);
      assert.deepEqual(await state(), baseline);
    });
    await t.test('admin, master and counter can read the existing delivery-change evidence', async () => {
      for (const last of ['1', '2', '3']) {
        await auth(last);
        assert.equal(Number(await value('select public.test_financial_delivery_change(101) v')), 2);
        assert.equal(Number(await value('select public.test_financial_delivery_change(999) v')), 0);
      }
    });
    await t.test('certified change is not counted a second time', async () => {
      await db.exec('reset role');
      await db.exec(`insert into public.payment_confirmation_operations values
        (101, 301, '{"expectedChangeDebtUsd":2}')`);
      await auth();
      assert.equal(Number(await value('select public.test_financial_delivery_change(101) v')), 0);
    });
    await t.test('an advisor or an unrecognized user cannot see settlement rows', async () => {
      for (const last of ['4', '5']) {
        await auth(last);
        assert.deepEqual((await db.query('select id, order_id from public.delivery_settlements')).rows, []);
        assert.deepEqual((await db.query('select settlement_id, money_movement_id, entry_type from public.delivery_settlement_entries')).rows, []);
      }
    });
    await t.test('no table-wide reads, sensitive columns, anonymous reads or writes are granted', async () => {
      await auth();
      assert.equal(await value("select has_table_privilege('authenticated','public.delivery_settlements','SELECT') v"), false);
      assert.equal(await value("select has_table_privilege('authenticated','public.delivery_settlement_entries','SELECT') v"), false);
      for (const sql of [
        'select * from public.delivery_settlements',
        'select notes from public.delivery_settlements',
        'select amount, money_account_id, notes from public.delivery_settlement_entries',
        "update public.delivery_settlements set order_id = 999 where id = 1",
        'delete from public.delivery_settlement_entries where settlement_id = 1',
        "insert into public.delivery_settlements values (2, 102, 'unauthorized')",
      ]) await assert.rejects(() => db.query(sql), /permission denied/);
      await auth('4', 'anon');
      await assert.rejects(() => db.query('select id, order_id from public.delivery_settlements'), /permission denied/);
      await assert.rejects(() => db.query('select settlement_id from public.delivery_settlement_entries'), /permission denied/);
    });
  } finally {
    await db.close();
  }
});

test('incentive eligibility reuses the advisor directory without exposing user roles', async (t) => {
  const db = new PGlite();
  const admin = '00000000-0000-4000-8000-000000000001';
  const advisor = '00000000-0000-4000-8000-000000000002';
  try {
    await db.exec(`
      create role authenticated;
      create schema auth;
      create schema app_private;
      grant usage on schema public, auth, app_private to authenticated;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
      create table public.profiles(id uuid primary key, full_name text, is_active boolean, receives_commissions boolean);
      create table public.user_roles(user_id uuid, role text);
      insert into public.profiles values ('${admin}', 'Admin', true, false), ('${advisor}', 'Advisor', true, true);
      insert into public.user_roles values ('${admin}', 'admin'), ('${advisor}', 'advisor');
      alter table public.user_roles enable row level security;
      create policy user_roles_select_own on public.user_roles for select to authenticated using (user_id = auth.uid());
      grant select on public.profiles, public.user_roles to authenticated;
      -- Existing directory contract; it discloses advisors, not arbitrary roles.
      create function public.get_advisor_profiles() returns table(user_id uuid, full_name text, is_active boolean)
        language sql security definer set search_path = '' as $$
          select p.id, p.full_name, coalesce(p.is_active, true)
          from public.user_roles ur join public.profiles p on p.id = ur.user_id
          where ur.role = 'advisor' order by p.full_name asc
        $$;
      create table public.orders(id bigint, client_id bigint, status text, source text, order_number text, extra_fields jsonb, created_at timestamptz);
      insert into public.orders values (101, 1, 'delivered', 'advisor', '101', '{}', '2026-12-03T12:00:00Z');
      create table public.advisor_commission_closures(id bigint, status text);
      create table app_private.muerdeme_order_incentive_terms(order_id bigint, advisor_user_id uuid, brand_code text, policy_revision integer);
      insert into app_private.muerdeme_order_incentive_terms values (101, '${advisor}', 'muerdeme', 1);
      create table app_private.commercial_incentive_policy_revisions(brand_code text, revision integer, first_order_usd numeric, recurrent_order_usd numeric);
      insert into app_private.commercial_incentive_policy_revisions values ('muerdeme', 1, 0.3, 0.2);
      create table app_private.muerdeme_incentive_settlement_links(order_id bigint, closure_id bigint, receipt jsonb);
      grant select on public.orders, public.advisor_commission_closures,
        app_private.muerdeme_order_incentive_terms, app_private.commercial_incentive_policy_revisions,
        app_private.muerdeme_incentive_settlement_links to authenticated;
      create function app_private.muerdeme_order_has_burger_v1(bigint) returns boolean language sql stable as $$select true$$;
      create function app_private.muerdeme_incentive_delivery_date_v1(jsonb, timestamptz) returns date language sql stable as $$select '2026-12-03'::date$$;
      create function public.get_order_financial_state(bigint, date, numeric)
        returns table(total_usd numeric, confirmed_paid_usd numeric, pending_usd numeric)
        language sql stable as $$select 10::numeric, 10::numeric, 0::numeric$$;
    `);
    const original = read('supabase/migrations/20261029172623_muerdeme_order_incentives_v1.sql');
    await db.exec(original.slice(
      original.indexOf('create function app_private.muerdeme_incentive_state_v1'),
      original.indexOf('create function public.admin_muerdeme_incentive_candidates_v1')
    ));
    const auth = async (id = admin) => {
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
      await db.exec('set role authenticated');
    };
    const state = async () => (await db.query('select app_private.muerdeme_incentive_state_v1(101) v')).rows[0].v;
    await t.test('reproduces the silent omission despite an active eligible advisor', async () => {
      await auth();
      assert.equal((await state()).status, 'ineligible');
    });
    await t.test('fix returns the same first-order receipt as the advisor, without a new grant or definer', async () => {
      await auth(advisor);
      const expected = await state();
      await db.exec('reset role');
      const fix = read('supabase/migrations/20261211180459_muerdeme_commission_advisor_eligibility_read.sql');
      await db.exec(fix);
      await db.exec(fix);
      await auth();
      assert.deepEqual(await state(), expected);
      assert.equal((await state()).status, 'ready');
      assert.equal((await db.query("select prosecdef from pg_proc where oid='app_private.muerdeme_incentive_state_v1(bigint)'::regprocedure")).rows[0].prosecdef, false);
      assert.deepEqual((await db.query('select * from public.user_roles')).rows.map((r) => r.role), ['admin']);
    });
    await t.test('inactive, non-commission and non-advisor profiles remain ineligible', async () => {
      for (const change of [
        `update public.profiles set is_active=false where id='${advisor}'`,
        `update public.profiles set is_active=true, receives_commissions=false where id='${advisor}'`,
        `update public.profiles set receives_commissions=true where id='${advisor}'; delete from public.user_roles where user_id='${advisor}'`,
      ]) {
        await db.exec('reset role');
        await db.exec(change);
        await auth();
        assert.equal((await state()).status, 'ineligible');
      }
    });
  } finally {
    await db.close();
  }
});
