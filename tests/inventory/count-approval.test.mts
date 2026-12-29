import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const admin='00000000-0000-4000-8000-000000000001';
const advisor='00000000-0000-4000-8000-000000000002';
const kitchen='00000000-0000-4000-8000-000000000005';
const master='00000000-0000-4000-8000-000000000004';
const migration='supabase/migrations/20261208195801_inventory_count_approval_cutover_v1.sql';

test('physical counts remain evidence until individual approval',async t=>{
 const db=new PGlite();
 try{
  for(const file of ['tests/brands/fixtures/foundation-schema.sql','tests/inventory/fixtures/count-schema.sql',
    'tests/inventory/fixtures/count-functions-before-approval.sql','tests/inventory/fixtures/count-support-before-approval.sql',migration,
    'supabase/migrations/20261211191802_inventory_recount_actor_names_v1.sql'])
    await db.exec(readFileSync(file,'utf8'));
  await db.exec(`insert into public.profiles(id) values('${kitchen}');insert into public.user_roles values('${kitchen}','kitchen');
    create trigger guard_child before update of status on public.inventory_counts for each row execute function app_private.inventory_guard_unresolved_child_acceptance_v1();
    create trigger capture_submitter before update of status on public.inventory_counts for each row execute function app_private.inventory_capture_count_submitter_v1();
    create or replace function app_private.inventory_item_is_staged_draft_v1(p_inventory_item_id bigint)returns boolean language sql as $$select not is_active from public.inventory_items where id=$1$$;`);
  await db.exec(`grant usage on schema app_private to authenticated;
    create table public.inventory_alerts(inventory_count_id bigint,status text,alert_type text,details jsonb,
      resolved_at timestamptz, resolved_by_user_id uuid, updated_at timestamptz);`);
  await db.exec(readFileSync('supabase/migrations/20261229205140_inventory_void_pending_count_v1.sql','utf8'));
  const query=async <T=Record<string,unknown>,>(sql:string,args:unknown[]=[]) =>(await db.query<T>(sql,args)).rows;
  const val=async <T=unknown,>(sql:string,args:unknown[]=[]) =>(await query<{v:T}>(sql,args))[0]?.v;
  const auth=async(who=admin)=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[who]);await db.exec('set role authenticated');};
  let seq=0;
  const item=async(stock=400,group='raw',initialized=true)=>{
    await db.exec('reset role');const id=++seq;
    await db.query('insert into public.inventory_items(id,name,current_stock_units,inventory_group)values($1,$2,$3,$4)',[id,'Ítem '+id,stock,group]);
    if(initialized)await db.query("insert into public.inventory_movements(inventory_item_id,movement_type,quantity_units,reason_code,operation_id,created_by_user_id)values($1,'stock_count',$2,'opening_balance',$3,$4)",[id,stock,randomUUID(),admin]);
    await auth();return id;
  };
  const stock=async(id:number)=>Number(await val('select current_stock_units v from public.inventory_items where id=$1',[id]));
  const lines=(pairs:number[][])=>pairs.map(([id,qty])=>({inventory_item_id:id,counted_quantity_units:qty}));
  const submit=async(pairs:number[][],op=randomUUID(),kind='requested',existing:number|null=null)=>{
    await auth(kitchen);return await val<{inventory_count_id:number,status:string}>(
      'select public.inventory_submit_count_v1($1,$2,$3::jsonb,null,null,$4) v',[op,kind,JSON.stringify(lines(pairs)),existing]);
  };
  const accept=async(id:number)=>{await auth(master);return val('select public.inventory_review_count_v1($1,\'accept\',null,null) v',[id]);};
  const recount=async(id:number,items:number[])=>{
    await auth(master);const ids=(await query<{id:number}>('select id from inventory_count_lines where inventory_count_id=$1 and inventory_item_id=any($2::bigint[])',[id,items])).map(x=>x.id);
    return (await val<{recount_inventory_count_id:number}>("select public.inventory_review_count_v1($1,'request_recount',$2::bigint[],null) v",[id,ids])).recount_inventory_count_id;
  };
  const resubmit=async(id:number,pairs:number[][],op=randomUUID(),who=kitchen)=>{await auth(who);return val('select public.inventory_submit_staged_recount_v1($1,$2,$3::jsonb,null) v',[op,id,JSON.stringify(lines(pairs))]);};
  const physical=async(id:number,delta:number,type='sale_out')=>{await db.exec('reset role');await val('select app_private.inventory_apply_delta_v1($1,$2,$3,$4,\'test_physical\',null,null,null,$5,null) v',[randomUUID(),id,type,delta,admin]);await auth();};
  const cancel=async(id:number,who=master,reason='Conteo erróneo')=>{
    await auth(who);
    return val<{status:string,closed_ids:number[],resolved_alerts:number}>('select inventory_void_pending_count_v1($1,$2) v',[id,reason]);
  };
  const status=(id:number)=>val('select status v from inventory_counts where id=$1',[id]);
  await t.test('only active managers can void an unapplied submission, once, with a reason',async()=>{
    const a=await item();const {inventory_count_id:id}=await submit([[a,190]]);
    for(const user of [kitchen,advisor])await assert.rejects(()=>cancel(id,user),/Solo Máster/);
    await assert.rejects(()=>cancel(id,master,'  '),/motivo/);
    await assert.rejects(()=>val('select app_private.inventory_void_pending_core_v1($1,$2,$3) v',[id,'spoof',admin]),/permission denied/);
    assert.equal((await cancel(id,admin)).status,'applied');
    assert.equal((await cancel(id)).status,'replayed');
    assert.equal(await status(id),'cancelled');
    assert.equal(await val('select reviewed_by_user_id v from inventory_counts where id=$1',[id]),admin);
    await assert.rejects(()=>accept(id),/presentado/);
    assert.equal(await stock(a),400);
    const next=await submit([[a,395]]);await accept(next.inventory_count_id);
    await assert.rejects(()=>cancel(next.inventory_count_id),/presentados/);
    assert.equal(await stock(a),395);
  });
  await t.test('void a supplemental recount without reversing an earlier adjustment',async()=>{
    const a=await item();const {inventory_count_id:id}=await submit([[a,382]]);await accept(id);
    const original=await query('select id,movement_id from inventory_count_lines where inventory_count_id=$1',[id]);
    const child=await val<{recount_inventory_count_id:number}>('select public.inventory_request_supplemental_recount_v1($1,$2::bigint[],null) v',[id,[original[0].id]]);
    await resubmit(child.recount_inventory_count_id,[[a,232]]);
    await physical(a,-10);await cancel(child.recount_inventory_count_id);
    assert.equal(await stock(a),372);assert.equal(await status(id),'accepted');
    assert.deepEqual(await query('select id,movement_id from inventory_count_lines where inventory_count_id=$1',[id]),original);
  });
  await t.test('void two nested pending levels, keep accepted siblings and resolve only related alerts',async()=>{
    const a=await item(10),b=await item(5);
    const {inventory_count_id:id}=await submit([[a,8],[b,6]]);
    const child=await recount(id,[a]);await resubmit(child,[[a,8]]);
    const leaf=await recount(child,[a]);await resubmit(leaf,[[a,8]]);
    await db.exec('reset role');
    await db.query("insert into inventory_alerts(inventory_count_id,status,alert_type) values($1,'open','count_variance'),($2,'managed','recount_requested'),($3,'open','count_overdue'),($1,'open','other')",[leaf,child,id]);
    const result=await cancel(leaf);assert.equal(result.resolved_alerts,3);
    assert.deepEqual(result.closed_ids.map(Number),[leaf,child,id].map(Number));
    assert.equal(await status(leaf),'cancelled');assert.equal(await status(child),'cancelled');
    assert.equal(await status(id),'accepted');assert.equal(await stock(a),10);assert.equal(await stock(b),6);
    const next=await val<{inventory_count_id:number}>('select inventory_request_count_v1($1,$2::bigint[],null,null) v',[randomUUID(),[a]]);
    assert.equal(await status(next.inventory_count_id),'open');
  });
  await t.test('competing decisions are mutually exclusive in either serialized order',async()=>{
    for(const approveFirst of [false,true]){
      const a=await item(10);const {inventory_count_id:id}=await submit([[a,8]]);await auth(master);
      const approve=()=>val("select inventory_review_count_v1($1,'accept',null,null) v",[id]);
      const voidCount=()=>val("select inventory_void_pending_count_v1($1,'Prueba') v",[id]);
      const results=await Promise.allSettled((approveFirst?[approve,voidCount]:[voidCount,approve]).map(run=>run()));
      assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
      assert.equal(await status(id),approveFirst?'accepted':'cancelled');
      assert.equal(await stock(a),approveFirst?8:10);
    }
  });
  await t.test('automatic beverage child must be handled first and cannot pre-approve its parent',async()=>{
    const a=await item(24,'beverages');await auth(kitchen);
    const c=await val<{inventory_count_id:number,recount_inventory_count_id:number}>("select public.inventory_submit_shift_count_with_recount_v1($1,$2::jsonb,null,null) v",[randomUUID(),JSON.stringify(lines([[a,23]]))]);
    await resubmit(c.recount_inventory_count_id,[[a,22]]);
    await assert.rejects(()=>cancel(c.inventory_count_id),/primero/);
    await cancel(c.recount_inventory_count_id);
    assert.equal(await status(c.inventory_count_id),'submitted');assert.equal(await stock(a),24);
    await accept(c.inventory_count_id);assert.equal(await stock(a),23);
  });
  await t.test('400 vs 200 remains 400 pending, repeated 200 compares against 400, approval applies once',async()=>{
    const a=await item();const c=await submit([[a,200]]);assert.equal(await stock(a),400);
    const child=await recount(c.inventory_count_id,[a]);await resubmit(child,[[a,200]]);assert.equal(await stock(a),400);
    const row=(await query<{expected_quantity_units:string,difference_quantity_units:string}>("select expected_quantity_units,difference_quantity_units from inventory_count_lines where inventory_count_id=$1",[child]))[0];
    assert.equal(Number(row.expected_quantity_units),400);assert.equal(Number(row.difference_quantity_units),-200);
    const context=await val<{original_expected_units:number,first_counted_units:number}[]>('select public.inventory_count_reference_context_v1($1) v',[child]);
    assert.equal(Number(context[0].original_expected_units),400);assert.equal(Number(context[0].first_counted_units),200);
    await accept(child);assert.equal(await stock(a),200);await accept(child);assert.equal(await stock(a),200);
    assert.equal(await val('select status v from inventory_counts where id=$1',[c.inventory_count_id]),'accepted');
  });
  await t.test('sales, receipts and losses after counting survive approval',async()=>{
    const a=await item();const c=await submit([[a,200]]);await physical(a,-20);await physical(a,30,'inbound');await physical(a,-3,'damage');
    assert.equal(await stock(a),407);await accept(c.inventory_count_id);assert.equal(await stock(a),207);
  });
  await t.test('only items not sent to recount are approved; others keep the previous balance',async()=>{
    const a=await item(),b=await item(100);const c=await submit([[a,200],[b,90]]);const child=await recount(c.inventory_count_id,[a]);
    assert.equal(await stock(a),400);assert.equal(await stock(b),90);
    await physical(a,-20);await resubmit(child,[[a,180]]);assert.equal(await stock(a),380);
    assert.equal(Number(await val('select expected_quantity_units v from inventory_count_lines where inventory_count_id=$1',[child])),380);
    await accept(child);assert.equal(await stock(a),180);assert.equal(await stock(b),90);
  });
  await t.test('a second or third recount never accepts the prior reported number',async()=>{
    const a=await item();const c=await submit([[a,200]]);const child=await recount(c.inventory_count_id,[a]);await resubmit(child,[[a,250]]);
    const grandchild=await recount(child,[a]);await resubmit(grandchild,[[a,300]]);assert.equal(await stock(a),400);
    const ctx=await val<{original_expected_units:number,first_counted_units:number}[]>('select public.inventory_count_reference_context_v1($1) v',[grandchild]);
    assert.equal(Number(ctx[0].original_expected_units),400);assert.equal(Number(ctx[0].first_counted_units),200);
    await accept(grandchild);assert.equal(await stock(a),300);assert.equal(await val('select status v from inventory_counts where id=$1',[c.inventory_count_id]),'accepted');
  });
  await t.test('a supplemental recount keeps an already-approved baseline until its new approval',async()=>{
    const a=await item();const c=await submit([[a,200]]);await accept(c.inventory_count_id);
    const ids=(await query<{id:number}>('select id from inventory_count_lines where inventory_count_id=$1',[c.inventory_count_id])).map(x=>x.id);
    const child=(await val<{recount_inventory_count_id:number}>('select public.inventory_request_supplemental_recount_v1($1,$2::bigint[],null) v',[c.inventory_count_id,ids])).recount_inventory_count_id;
    await resubmit(child,[[a,195]]);assert.equal(await stock(a),200);
    const ctx=await val<{original_expected_units:number}[]>('select public.inventory_count_reference_context_v1($1) v',[child]);
    assert.equal(Number(ctx[0].original_expected_units),200);await accept(child);assert.equal(await stock(a),195);
  });
  await t.test('submission retries are idempotent and changed payloads cannot reuse the same key',async()=>{
    const a=await item();const op=randomUUID();const c=await submit([[a,200]],op);const again=await submit([[a,200]],op);
    assert.equal(c.inventory_count_id,again.inventory_count_id);assert.equal(again.status,'replayed');assert.equal(await stock(a),400);
    await assert.rejects(()=>submit([[a,201]],op),/otras cantidades/);
    const child=await recount(c.inventory_count_id,[a]);const childOp=randomUUID();await resubmit(child,[[a,200]],childOp);await resubmit(child,[[a,200]],childOp);assert.equal(await stock(a),400);
  });
  await t.test('older and newer submissions approved in either order cannot overwrite the newer physical count',async()=>{
    const a=await item();const old=await submit([[a,200]]);await physical(a,-10);const newer=await submit([[a,180]]);
    await accept(old.inventory_count_id);assert.equal(await stock(a),190);await accept(newer.inventory_count_id);assert.equal(await stock(a),180);
    const b=await item();const oldB=await submit([[b,200]]);const newB=await submit([[b,300]]);await accept(newB.inventory_count_id);await accept(oldB.inventory_count_id);
    assert.equal(await stock(b),300);assert.equal(await val('select line_status v from inventory_count_lines where inventory_count_id=$1',[oldB.inventory_count_id]),'superseded');
  });
  await t.test('automatic beverage verification preserves the reference and never adjusts before approval',async()=>{
    const a=await item(24,'beverages');const op=randomUUID();await auth(kitchen);
    const c=await val<{inventory_count_id:number,recount_inventory_count_id:number}>("select public.inventory_submit_shift_count_with_recount_v1($1,$2::jsonb,null,null) v",[op,JSON.stringify(lines([[a,23]]))]);
    assert.ok(c.recount_inventory_count_id);assert.equal(await stock(a),24);
    await assert.rejects(()=>accept(c.inventory_count_id),/reconteo vinculado/);
    await auth(kitchen);
    await val('select public.inventory_submit_staged_recount_v1($1,$2,$3::jsonb,$4) v',
      [randomUUID(),c.recount_inventory_count_id,JSON.stringify(lines([[a,23]])),'Revisada la reserva']);
    assert.match(String(await val('select notes v from inventory_counts where id=$1',[c.recount_inventory_count_id])),/^Segunda verificación ciega automática de bebidas[^\n]*\nRevisada la reserva$/);
    assert.equal(await stock(a),24);await accept(c.recount_inventory_count_id);assert.equal(await stock(a),23);
    await accept(c.inventory_count_id);assert.equal(await stock(a),23);
  });
  await t.test('opening requires approval, including a recount of an inactive draft',async()=>{
    const a=await item(0,'raw',false);await auth();const opening=await val<{inventory_count_id:number}>("select public.inventory_submit_count_v1($1,'opening',$2::jsonb,null,null,null) v",[randomUUID(),JSON.stringify(lines([[a,50]]))]);
    assert.equal(await stock(a),0);await assert.rejects(()=>submit([[a,20]]),/apertura/);
    await assert.rejects(()=>cancel(opening.inventory_count_id),/apertura/);
    const child=await recount(opening.inventory_count_id,[a]);await resubmit(child,[[a,48]],randomUUID(),admin);
    await assert.rejects(()=>cancel(child),/apertura/);
    await accept(child);assert.equal(await stock(a),48);
    const b=await item(0,'raw',false);await db.exec('reset role');await db.query('update inventory_items set is_active=false where id=$1',[b]);await auth();
    const op=randomUUID();const draft=await val<{inventory_count_id:number}>('select public.inventory_submit_draft_opening_v1($1,$2,10,null) v',[op,b]);
    assert.equal(await stock(b),0);await val('select public.inventory_submit_draft_opening_v1($1,$2,10,null) v',[op,b]);
    const re=await recount(draft.inventory_count_id,[b]);await resubmit(re,[[b,9]],randomUUID(),admin);await accept(re);assert.equal(await stock(b),9);
  });
  await t.test('kitchen cannot approve; advisors cannot read the reference or submit; unauthenticated calls fail',async()=>{
    const a=await item();const c=await submit([[a,200]]);
    await assert.rejects(()=>val("select public.inventory_review_count_v1($1,'accept',null,null) v",[c.inventory_count_id]),/Solo/);
    await auth(advisor);assert.deepEqual(await val('select public.inventory_count_reference_context_v1($1) v',[c.inventory_count_id]),[]);
    await assert.rejects(()=>val("select public.inventory_submit_count_v1($1,'requested',$2::jsonb,null,null,null) v",[randomUUID(),JSON.stringify(lines([[a,2]]))]),/Solo/);
    await auth('');await assert.rejects(()=>val("select public.inventory_review_count_v1($1,'accept',null,null) v",[c.inventory_count_id]),/Autentic/);
  });
 }finally{await db.close();}
});

test('audited legacy cutover restores pending balances, preserves approved items and remains fully traceable',async()=>{
 const db=new PGlite();
 try{
  for(const file of ['tests/brands/fixtures/foundation-schema.sql','tests/inventory/fixtures/count-schema.sql',
    'tests/inventory/fixtures/count-functions-before-approval.sql','tests/inventory/fixtures/count-support-before-approval.sql'])
    await db.exec(readFileSync(file,'utf8'));
  await db.exec(`insert into profiles(id)values('${kitchen}');insert into user_roles values('${kitchen}','kitchen');
    alter sequence inventory_counts_id_seq restart with 561;
    insert into inventory_items(id,name,current_stock_units)select n,'Ítem '||n,400 from generate_series(1,8)n;
    insert into inventory_movements(inventory_item_id,movement_type,quantity_units,reason_code,operation_id,created_by_user_id)
      select n,'stock_count',400,'opening_balance',md5(n::text)::uuid,'${admin}' from generate_series(1,8)n;`);
  const auth=async(who:string)=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[who]);await db.exec('set role authenticated');};
  const value=async <T=unknown,>(sql:string,args:unknown[]=[]) =>(await db.query<{v:T}>(sql,args)).rows[0]?.v;
  const payload=(n:number,q:number)=>JSON.stringify(Array.from({length:n},(_,i)=>({inventory_item_id:i+1,counted_quantity_units:q})));
  await auth(kitchen);await value("select inventory_submit_count_v1($1,'requested',$2::jsonb,null,null,null)v",[randomUUID(),payload(8,200)]);
  await auth(master);const ids=(await db.query<{id:number}>('select id from inventory_count_lines where inventory_count_id=561 and inventory_item_id<=7')).rows.map(x=>x.id);
  await value("select inventory_review_count_v1(561,'request_recount',$1::bigint[],null)v",[ids]);
  await db.exec('reset role');await value("select app_private.inventory_apply_delta_v1($1,1,'sale_out',-5,'test',null,null,null,$2,null)v",[randomUUID(),admin]);
  await auth(kitchen);await value('select inventory_submit_staged_recount_v1($1,562,$2::jsonb,null)v',[randomUUID(),payload(7,210)]);
  await db.exec('reset role');await value("select app_private.inventory_apply_delta_v1($1,1,'sale_out',-20,'test',null,null,null,$2,null)v",[randomUUID(),admin]);
  await db.exec(readFileSync(migration,'utf8'));
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await db.exec(readFileSync('supabase/repairs/20261208_pending_count_approval_cutover.sql','utf8'));
  assert.equal(Number(await value('select current_stock_units v from inventory_items where id=1')),375);
  assert.equal(Number(await value('select current_stock_units v from inventory_items where id=8')),200);
  assert.equal(Number(await value('select expected_quantity_units v from inventory_count_lines where inventory_count_id=562 and inventory_item_id=1')),395);
  assert.equal(Number(await value("select count(*) v from inventory_movements where reason_code='pending_count_approval_cutover'")),14);
  assert.equal(Number(await value("select count(*) v from inventory_count_lines where inventory_count_id in(561,562) and line_status in('submitted','recount_requested') and movement_id is null")),14);
  await auth(master);await value("select inventory_review_count_v1(562,'accept',null,null)v");
  assert.equal(Number(await value('select current_stock_units v from inventory_items where id=1')),190);
  assert.equal(Number(await value('select current_stock_units v from inventory_items where id=8')),200);
 }finally{await db.close();}
});
