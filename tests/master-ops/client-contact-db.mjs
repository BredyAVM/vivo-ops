import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const read = p => readFileSync(p, 'utf8').replaceAll('\r\n', '\n');
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const extract = (sql, name, delimiter) => {
  const start = sql.indexOf('create or replace function public.' + name + '(');
  assert.ok(start >= 0); const end = sql.indexOf(delimiter, start); assert.ok(end >= 0);
  return sql.slice(start, end + delimiter.length);
};
test('Master client contact command: caller identity, duplicates, version and preservation in isolated PostgreSQL', async t => {
  const db = new PGlite();
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const auth = async (n, role = 'authenticated') => {
    await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [n ? uid(n) : '']); await db.exec('set role ' + role);
  };
  const clientId = 100001;
  const get = async () => (await rows('select * from public.clients where id=$1', [clientId]))[0];
  const save = async (name = 'Nombre corregido', phone = '+584141234567', notes = 'Nueva nota', version) => {
    if (version === undefined) version = (await get()).updated_at;
    return (await rows('select public.master_update_client_contact_v1($1,$2,$3,$4,$5) as v', [clientId, name, phone, notes, version]))[0].v;
  };
  try {
    await db.exec(read('tests/brands/fixtures/commercial-intake-schema.sql'));
    await db.exec(extract(read('supabase/migrations/20260822022047_client_primary_advisor_assignment_v1.sql'), 'trg_clients_set_updated_at', '$function$;'));
    await db.exec(extract(read('supabase/migrations/20260921151108_phone_search_explicit_country_codes.sql'), 'search_phone_digits', '$$;'));
    await db.exec(`create trigger clients_set_updated_at before update on public.clients for each row execute function public.trg_clients_set_updated_at();
      alter table public.clients enable row level security;
      create policy client_read on public.clients for select to authenticated using(true);
      create policy client_update on public.clients for update to authenticated using(public.is_master_or_admin() or public.has_role('advisor')) with check(public.is_master_or_admin() or public.has_role('advisor'));
      insert into public.clients(id,full_name,phone,notes,client_type,is_active,primary_advisor_id,fund_balance_usd,updated_at,billing_company_name,extra_fields)
      values(100001,'Nombre anterior','0414 123 45 67','Nota anterior','assigned',true,'${uid(2)}',125,now(),'Empresa sin modificar','{"unrelated":{"preserve":true}}'),
      (100002,'Otro cliente','0412-333-44-55',null,'own',true,null,0,now(),null,'{}');`);
    await db.exec(read('supabase/migrations/20261204155207_master_ops_client_contact.sql'));
    const initial = await get();
    await t.test('anonymous, advisor, counter and inactive profiles cannot use the contact command', async () => {
      for (const [n, role] of [[0, 'anon'], [0, 'authenticated'], [2, 'authenticated'], [5, 'authenticated'], [3, 'authenticated']]) {
        await auth(n, role); await assert.rejects(() => save('Intento', null, null, initial.updated_at), /permission denied|No autorizado/);
      }
    });
    await t.test('Master-only edits contact while assignment, classification, money and other metadata remain identical', async () => {
      await auth(4); const saved = await save();
      assert.equal(saved.full_name, 'Nombre corregido'); assert.equal(saved.phone, '+584141234567');
      const after = await get();
      const protectedFields = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['full_name','phone','notes','updated_at','extra_fields'].includes(key)));
      assert.deepEqual(protectedFields(after), protectedFields(initial));
      assert.deepEqual(after.extra_fields.unrelated, initial.extra_fields.unrelated);
      assert.equal(after.extra_fields.contact_changes_v1[0].actor_user_id, uid(4));
      assert.equal(after.extra_fields.contact_changes_v1[0].before.full_name, initial.full_name);
      assert.equal(after.extra_fields.contact_changes_v1[0].after.phone, saved.phone);
      assert.notEqual(after.updated_at, initial.updated_at);
    });
    await t.test('equivalent national/format variants owned by another client are rejected without partial changes', async () => {
      await auth(4); const before = await get();
      await assert.rejects(() => save('No guardar', '+584123334455'), /ya pertenece/);
      assert.deepEqual(await get(), before);
    });
    await t.test('stale snapshots cannot overwrite a simultaneous update', async () => {
      const before = await get();
      await assert.rejects(() => save('No sobrescribir', '+584141234567', '', initial.updated_at), /cambió mientras/);
      assert.deepEqual(await get(), before);
    });
    await t.test('invalid names, phones and notes fail closed', async () => {
      for (const args of [[''], ['x'.repeat(161)], ['Valido', '04141234567'], ['Valido', '+584141234567', 'x'.repeat(2001)]]) {
        const before = await get(); await assert.rejects(() => save(...args)); assert.deepEqual(await get(), before);
      }
    });
    await t.test('unchanged saves do not add history, while Admin and explicit phone clearing work', async () => {
      const before = await get(); await save(before.full_name, before.phone, before.notes);
      assert.deepEqual(await get(), before);
      await auth(1); const saved = await save('Corrección Admin', null, null);
      assert.equal(saved.phone, null); assert.equal(saved.notes, null);
    });
    await t.test('contact audit is bounded at 20 and has no order/payment writes', async () => {
      await auth(4); for (let i = 0; i < 23; i++) await save('Cambio ' + i, '+584141234567', null);
      assert.equal((await get()).extra_fields.contact_changes_v1.length, 20);
      const sql = read('supabase/migrations/20261204155207_master_ops_client_contact.sql');
      assert.doesNotMatch(sql, /(?:update|insert into|delete from) public\.(?:orders|order_items|money_movements|client_fund_movements)/i);
      const rights = await rows("select has_function_privilege('anon','public.master_update_client_contact_v1(bigint,text,text,text,timestamptz)','execute') as anon,prosecdef from pg_proc where oid='public.master_update_client_contact_v1(bigint,text,text,text,timestamptz)'::regprocedure");
      assert.equal(rights[0].anon, false); assert.equal(rights[0].prosecdef, false);
    });
  } finally { await db.close(); }
});
