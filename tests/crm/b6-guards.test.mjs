import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {asRole} from './b6-activation-fixture.mjs';
import {actor,row,uid} from './b6-cycle-fixture.mjs';
import {writerEdit,writerLines} from './b6-writer-fixture.mjs';
import {setupLinked} from './b6-linked-fixture.mjs';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {installMenuStock} from './b6-menu-stock-fixture.mjs';
import {reservationSql} from './b6-reserve-fixture.mjs';

// Read-only pg_proc and pg_trigger fingerprints from 2026-12-31, independent
// of this checkout. No runtime access to the production database.
const expected = {
  order_items_pricing_guard: 'fc3c96711e9e99cf48eb64d8f60d033a',
  order_items_recalc_order_total: 'dd005bee60dc1ce5dfc5f15ab6672de8',
  order_items_recalc_total: 'd4a82b2ec7ae3fdf4ed9fc6582440e6d',
  orders_lock_guard: 'aa1d84e52cc7495f7b4864eb064a2386',
  orders_queue_reapproval_guard: 'c545471dccfc78cae8814ac9cd37f986',
};
const read = file => readFileSync(new URL('../../' + file, import.meta.url),'utf8').replaceAll('\r','');
const schema = read('supabase/migrations/20260324215850_initial_schema.sql');
const routines = read('supabase/migrations/20260324220958_functions_only.sql');
function extract(source,marker,end=';') {
  const start = source.indexOf(marker), last = source.indexOf(end,start);
  assert.ok(start >= 0 && last > start,marker);
  return source.slice(start,last + end.length);
}
const fn = (name,src=routines) => extract(src,'CREATE OR REPLACE FUNCTION public.'+name+'(', '$function$;');
const hook = name => extract(schema,'CREATE TRIGGER '+name+' ');
const counter = read('supabase/migrations/20260724230435_counter_block1_authority_boundary.sql');
// 2026-12-31 pg_policies: same expressions for the three order policies, the
// July SELECT boundaries and the two ordinary item policies. The fixture
// stores status and role as text instead of production enums.
const policy = (name,src=schema) =>
  extract(src,'create policy "' + name + '"').replaceAll('::public.order_status','::text');
async function install(db) {
  assert.ok(db instanceof PGlite);
  // Keep the existing pricing function with its subsequent patches. Restore
  // trigger names and ordering, add the missing recalculations and order guards.
  await db.exec(`
    alter trigger b_pricing_guard on order_items rename to order_items_pricing_guard;
    alter trigger c_set_pricing on order_items rename to order_items_set_pricing;
    ${fn('recalc_order_total')}
    ${fn('trg_order_items_recalc_order_total',read('tests/orders/fixtures/delivered-pricing-triggers.sql'))}
    ${fn('trg_order_items_recalc_total')}
    ${fn('trg_orders_lock_guard')}
    ${fn('trg_orders_queue_reapproval_guard')}
    ${Object.keys(expected).slice(1).map(hook).join('\n')}
    drop policy writer_fixture on orders;
    drop policy if exists orders_insert_policy on orders;
    ${policy('orders_insert_policy')}
    ${policy('orders_select_policy',counter)}
    ${policy('orders_update_policy')}
    alter table order_items enable row level security;
    ${policy('order_items_insert')}
    ${policy('order_items_select',counter)}
    ${policy('order_items_update')}
    create policy "Advisors can insert own order items" on order_items for insert to authenticated
      with check (exists (select 1 from orders o where o.id=order_items.order_id and
        o.attributed_advisor_id=auth.uid() and o.status<>'cancelled')
        and exists (select 1 from user_roles ur where ur.user_id=auth.uid() and ur.role='advisor'));
    grant select on user_roles to authenticated;
    alter table clients enable row level security;
    drop policy if exists client_read on clients;
    create policy clients_insert_master_admin on clients for insert to authenticated with check(is_master_or_admin());
    create policy clients_insert_staff on clients for insert to authenticated with check(is_master_or_admin() or has_role('advisor'));
    create policy clients_select_authenticated on clients for select to authenticated using(true);
    create policy clients_update_staff on clients for update to authenticated
      using(is_master_or_admin() or has_role('advisor')) with check(is_master_or_admin() or has_role('advisor'));
    ${extract(schema,'grant update on table "public"."orders" to "authenticated"')}
  `);
  const policies=(await db.query(`select policyname from pg_policies where schemaname='public'
    and tablename in ('clients','orders','order_items') and cmd in ('SELECT','ALL','UPDATE','INSERT')`)).rows;
  assert.deepEqual(policies.map(p=>p.policyname).sort(),['clients_insert_master_admin','clients_insert_staff',
    'clients_select_authenticated','clients_update_staff','Advisors can insert own order items','order_items_insert',
    'order_items_select','order_items_update','orders_insert_policy','orders_select_policy','orders_update_policy'].sort());
  const triggers = (await db.query(`select t.tgname, md5(replace(p.prosrc,chr(13),'')) body,
    pg_get_triggerdef(t.oid) hook from pg_trigger t join pg_proc p on p.oid=t.tgfoid
    where t.tgrelid in ('orders'::regclass,'order_items'::regclass)
      and t.tgenabled='O' and t.tgname=any($1::text[])`,[Object.keys(expected)])).rows;
  assert.equal(triggers.length,Object.keys(expected).length);
  for (const t of triggers) {
    assert.equal(t.body,expected[t.tgname],t.tgname);
    assert.equal(t.hook.replace('FUNCTION public.','FUNCTION '),hook(t.tgname).replace('FUNCTION public.','FUNCTION ').slice(0,-1));
  }
  const aux = await row(db,`select md5(replace(prosrc,chr(13),'')) body,prosecdef,
    has_function_privilege('authenticated',oid,'execute') can_execute,
    has_table_privilege('authenticated','public.orders','update') can_update,
    has_column_privilege('authenticated','public.orders','total_usd','update') usd,
    has_column_privilege('authenticated','public.orders','total_bs_snapshot','update') bs
    from pg_proc where oid='public.recalc_order_total(bigint)'::regprocedure`);
  assert.deepEqual(aux,{body:'5db0f37ab208828675ab27df2d5f32a5',prosecdef:false,can_execute:true,can_update:true,usd:true,bs:true});
}

// The lightweight menu fixture starts with a pre-coupon pricing snapshot.
// Obtain the patched definition from the independent, also synthetic, VIVO
// migration chain. Only install that definition when its fingerprint matches.
async function currentGuard() {
  const db=new PGlite();
  try {
    await setupLinked(db);
    const def=await row(db,`select pg_get_functiondef(oid) routine,md5(replace(prosrc,chr(13),'')) body
      from pg_proc where oid='public.trg_order_items_pricing_guard()'::regprocedure`);
    assert.equal(def.body,expected.order_items_pricing_guard);
    return def.routine;
  } finally {await db.close();}
}

const snapshot = (db,id) => row(db,`select total_usd::float usd,total_bs_snapshot::float bs,
  extra_fields#>'{pricing,b6_credit}' receipt,
  (select count(*)::int from app_private.crm_b6_reservation_v1 where order_id=o.id) uses
  from orders o where o.id=$1`,[id]);

test('B6 · dos recálculos, precio y bloqueo · LC conserva crédito al crear y editar',async()=>{
  const db=new PGlite();
  try {
    const {create,target,extra}=await setupLinked(db);
    await install(db);
    const result=await create(),id=result.orderId;
    const before=await snapshot(db,id);
    assert.deepEqual([before.usd,before.bs,before.receipt.creditCents,before.uses],[23,230,400,1]);
    assert.deepEqual(await create(),{...result,replayed:true});
    const transaction = f => asRole(db,'authenticated',f);
    await assert.rejects(transaction(()=>db.query('update orders set is_price_locked=true where id=$1',[id])),/Only master\/admin/);
    await actor(db,target.advisor===uid(2)?uid(3):uid(2));
    assert.equal((await transaction(()=>writerLines(db,id))).length,0);
    await actor(db,target.advisor);
    const patch={client_id:target.client,attributed_advisor_id:target.advisor,source:'advisor',
      status:'created',fulfillment:'pickup',extra_fields:{...extra,pricing:{fx_rate:10}},notes:'Ensayo de edición'};
    const edit=async expected=> {
      const items=await writerLines(db,id);
      return transaction(()=>writerEdit(db,{id,items,patch,expected}));
    };
    const edited=await edit(null);
    assert.equal(edited.total_usd,23);
    await actor(db,uid(4));
    assert.equal((await edit(edited.last_modified_at)).total_usd,23);
    assert.deepEqual(await snapshot(db,id),before);
    await assert.rejects(db.query('update order_items set notes=notes where order_id=$1',[id]),{code:'P6516'});
    assert.deepEqual(await snapshot(db,id),before);
  } finally {await db.close();}
});

test('B6 · dos recálculos, precio y bloqueo · menú certificado A/B',async()=>{
  const guard=await currentGuard();
  const db=new PGlite();
  try {
    const {root}=await setupMenu(db);
    await setupAssignment(db,root);
    for (const file of ['reserve','writer-credit']) await db.exec(reservationSql(file));
    const extra=await scalar(db,'select extra_fields v from orders where id=20');
    await installMenuWriters(db);
    await installMenuStock(db);
    await db.exec('alter table order_items add column if not exists crm_coupon_source_currency text;');
    await db.exec(guard);
    await install(db);
    const items=await writerLines(db,20);
    for(const [arm,key,item,usd,bs,net,local,cents] of [
      ['A','double',101,23.99,21225.16,21.99,19455.66,200],
      ['B','double_fries',102,24.99,22109.91,22.74,20119.22,225],
    ]){
      await db.exec('begin');
      try {
        if(arm==='B')await db.exec("update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','\"B\"')");
        const fields={...extra,b6_request:{memberId:41,entryId:root.entryId,variantKey:key}};
        const lines=items.filter(i=>[12,13,15,item].includes(Number(i.id)));
        const order=await asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
          $1,1,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
          [randomUUID(),usd,bs,fields,JSON.stringify(lines)]));
        await db.exec('set constraints all immediate; set constraints all deferred');
        const id=order.orderId,before=await snapshot(db,id);
        assert.deepEqual([before.usd,before.bs,before.receipt.creditCents,before.uses],[net,local,cents,1]);
        const patch={client_id:1,attributed_advisor_id:user(2),source:'advisor',status:'created',
          fulfillment:'pickup',extra_fields:fields,notes:'Ensayo de edición'};
        const basket=await writerLines(db,id);
        await asRole(db,'authenticated',()=>writerEdit(db,{id,items:basket,patch}));
        await db.exec('set constraints all immediate');
        assert.deepEqual(await snapshot(db,id),before);
      } finally {await db.exec('rollback');}
    }
  } finally {await db.close();}
});
