import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const admin = '00000000-0000-4000-8000-000000000001';
const advisor = '00000000-0000-4000-8000-000000000002';
const inactive = '00000000-0000-4000-8000-000000000003';
const master = '00000000-0000-4000-8000-000000000004';
const kitchen = '00000000-0000-4000-8000-000000000005';
const migration = 'supabase/migrations/20261211191802_inventory_recount_actor_names_v1.sql';

test('recount attribution is a narrow read and does not grant kitchen a staff directory', async (t) => {
  const db = new PGlite();
  try {
    for (const file of ['tests/brands/fixtures/foundation-schema.sql', 'tests/inventory/fixtures/count-schema.sql']) {
      await db.exec(readFileSync(file, 'utf8'));
    }
    await db.exec(`alter table public.profiles add column full_name text;
      insert into public.profiles(id,full_name) values('${kitchen}','Operadora');
      insert into public.user_roles values('${kitchen}','kitchen');
      update public.profiles set full_name='Máster' where id='${master}';
      insert into public.inventory_counts(id,count_kind,responsible_role,created_by_user_id,requested_by_user_id,submitted_by_user_id,submitted_at)
      values(592,'recount','kitchen','${kitchen}','${kitchen}','${kitchen}',now()),
      (593,'recount','kitchen','${master}','${master}','${kitchen}',now()),
      (594,'recount','admin','${admin}','${master}',null,null),
      (595,'shift_change','kitchen','${kitchen}','${master}',null,null),
      (596,'recount','kitchen','${master}','${master}','${kitchen}',null);`);
    await db.exec(readFileSync(migration, 'utf8'));
    const auth = async (id: string, role = 'authenticated') => {
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
      await db.exec('set role ' + role);
    };
    const names = async (ids: number[] | null) => (await db.query(
      'select * from public.inventory_recount_actor_names_v1($1::bigint[])', [ids],
    )).rows;
    await t.test('kitchen-only sees requester and operator but not general profiles or unrelated counts', async () => {
      await auth(kitchen);
      assert.deepEqual((await db.query('select full_name from public.profiles')).rows, [{ full_name: 'Operadora' }]);
      assert.deepEqual(await names([593, 594, 595, 999999]), [
        { inventory_count_id: 593, requested_by_name: 'Máster', submitted_by_name: 'Operadora' },
      ]);
    });
    await t.test('automatic stored actor is returned separately for presentation to classify as system', async () => {
      assert.deepEqual(await names([592]), [{ inventory_count_id: 592, requested_by_name: 'Operadora', submitted_by_name: 'Operadora' }]);
    });
    await t.test('open recount does not invent a performer and empty/duplicate IDs are safe', async () => {
      assert.deepEqual(await names([596, 596]), [{ inventory_count_id: 596, requested_by_name: 'Máster', submitted_by_name: null }]);
      assert.deepEqual(await names([]), []);
      assert.deepEqual(await names(null), []);
      await assert.rejects(names(Array(2001).fill(593)), /Demasiados/);
    });
    await t.test('admin and master may inspect other responsible roles', async () => {
      for (const actor of [admin, master]) {
        await auth(actor);
        assert.equal((await names([594])).length, 1);
      }
    });
    await t.test('advisor, inactive admin, missing login, anon and service role cannot read names', async () => {
      for (const actor of [advisor, inactive, '']) {
        await auth(actor);
        await assert.rejects(names([593]), /permiso|Autenticación/);
      }
      for (const role of ['anon', 'service_role']) {
        await auth(master, role);
        await assert.rejects(names([593]), /permission denied/);
      }
    });
    await t.test('no stock, count status, role grant or profile policy changed', async () => {
      await db.exec('reset role');
      assert.deepEqual((await db.query('select distinct status from public.inventory_counts')).rows, [{ status: 'open' }]);
      assert.deepEqual((await db.query('select * from public.inventory_movements')).rows, []);
      assert.equal((await db.query("select count(*)::int as n from pg_policies where tablename='profiles'")).rows[0].n, 1);
    });
    await t.test('new submission notes and review notes cannot erase automatic provenance', async () => {
      await db.exec('reset role');
      const marker = 'Segunda verificación ciega automática de bebidas con diferencias. Los demás grupos permanecen en revisión normal del Máster.';
      await db.query('update inventory_counts set notes=$1 where id=592', [marker]);
      await db.query('update inventory_counts set notes=$1 where id=592', ['Revisada la reserva']);
      const note = async () => (await db.query<{notes: string}>('select notes from inventory_counts where id=592')).rows[0].notes;
      assert.equal(await note(), marker + '\nRevisada la reserva');
      await db.exec("update inventory_counts set notes=notes || E'\\nAceptado' where id=592");
      assert.equal(await note(), marker + '\nRevisada la reserva\nAceptado');
      await db.exec('update inventory_counts set notes=null where id=592');
      assert.equal(await note(), marker);
      await db.exec("update inventory_counts set notes='Observación manual' where id=593");
      assert.equal((await db.query<{notes: string}>('select notes from inventory_counts where id=593')).rows[0].notes, 'Observación manual');
    });
  } finally { await db.close(); }
});
