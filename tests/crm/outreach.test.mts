import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {outreachState} from '../../src/lib/crm/outreach.ts';
const read = file => readFileSync('supabase/migrations/'+file,'utf8');
const advisor='00000000-0000-4000-8000-000000000002';
const other='00000000-0000-4000-8000-000000000003';
const migration=read('20261215173003_crm_play_independent_followup.sql');

test('a purchase is not a redemption and an unanswered greeting never blocks the proposal',()=>{
 const base={workflow_status:'contacted',benefit_status:'available',contacted_at:'now',responded_at:null,play_launched_at:null,next_follow_up_at:null,request:null,orderId:null};
 assert.equal(outreachState(base).propose,true);
 assert.equal(outreachState({...base,orderId:2}).outcome,'Sin canje');
 assert.equal(outreachState({...base,play_launched_at:'now'}).answered,false);
 for (const benefit_status of ['reserved','redeemed']) {
  const result=outreachState({...base,benefit_status});
  assert.ok(result.blocked&&result.contacted&&result.answered&&result.launched);
  assert.equal(result.redeemed,benefit_status==='redeemed');
 }
});

test('Postgres · dialog, audit, reservations and corrections',async t=>{
 const db=new PGlite();
 try {
 await db.exec(`
 create role anon;create role service_role;create role authenticated;
 create schema app_private;create schema auth;
 create function auth.uid() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
 create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
 create function public.is_master_or_admin() returns boolean language sql as $$select auth.uid()='${other}' and current_setting('test.admin',true)='yes'$$;
 create function app_private.crm_refresh_published_play_summary_v1(bigint) returns void language sql as $$select null::void$$;
 create table crm_plays(id bigint primary key,status text,starts_at timestamptz,ends_at timestamptz,copied_from_play_id bigint,message_template text,advisor_guidance text,created_by_user_id uuid);
 create table crm_play_amendments(play_id bigint,amendment_type text,previous_values jsonb,new_values jsonb,reason text,created_by_user_id uuid,created_at timestamptz);
 create table crm_play_members(id bigint primary key,play_id bigint,client_id bigint,advisor_id_snapshot uuid,workflow_status text default 'pending',benefit_status text default 'available',contacted_at timestamptz,responded_at timestamptz,play_launched_at timestamptz,accepted_at timestamptz,converted_at timestamptz,workflow_closed_at timestamptz,last_contact_at timestamptz,last_contact_channel text,contact_attempt_count int default 0,next_follow_up_at timestamptz,last_event_at timestamptz,last_note text,updated_at timestamptz default now());
 create function stamp() returns trigger language plpgsql as $$begin new.updated_at:=now();return new;end;$$;
 create trigger stamp before update on crm_play_members for each row execute function stamp();
 create table crm_play_member_events(play_member_id bigint,event_type text,from_status text,to_status text,channel text,note text,follow_up_at timestamptz,actor_user_id uuid not null,created_at timestamptz);
 create table orders(id bigint primary key,client_id bigint,status text);
 create table crm_play_redemptions(id bigint primary key,order_id bigint,play_member_id bigint,status text,reserved_by_user_id uuid,reserved_at timestamptz default now(),created_at timestamptz default now());
 insert into crm_plays(id,status) values(1,'active'),(2,'closed');
 insert into crm_play_members(id,play_id,client_id,advisor_id_snapshot) select i,case when i=4 then 2 else 1 end,10,'${advisor}' from generate_series(1,4) i;
 insert into orders values(5,10,'created');
 insert into crm_play_redemptions(id,order_id,play_member_id,status,reserved_by_user_id) values(1,5,1,'reserved','${advisor}'),(2,5,4,'reserved','${advisor}');
 set test.actor='${advisor}';
 `);
 await db.exec(read('20260910135830_lock_redeemed_play_follow_up_v1.sql'));
 await db.exec(migration);
 const readRow=async id=>(await db.query('select * from crm_play_members where id=$1',[id])).rows[0];
 const act=async (id,a,n=null)=>(await db.query('select crm_record_play_member_action_v3($1,$2,$3) result',[id,a,n])).rows[0].result;
 await t.test('active reservations only are reconciled',async()=>{
  const row=await readRow(1);assert.ok(row.contacted_at&&row.responded_at&&row.play_launched_at);
  assert.equal((await readRow(4)).contacted_at,null);
  await assert.rejects(act(4,'contact'));
 });
 await t.test('independent and reversible milestones, later and interest',async()=>{
  const token=(await act(2,'contact')).undo_token;
  const proposal=(await act(2,'launched')).undo_token;
  assert.ok(token&&proposal);
  assert.equal((await readRow(2)).responded_at,null);
  await assert.rejects(act(2,'undo_outreach',token));
  await act(2,'undo_outreach',proposal);
  assert.equal((await readRow(2)).play_launched_at,null);
  await act(2,'launched');await act(2,'later');await act(2,'responded');
  assert.equal((await readRow(2)).workflow_status,'follow_up_scheduled');
  await act(2,'accepted');assert.equal((await readRow(2)).workflow_status,'accepted');
 });
 await t.test('reservation without outreach, cancellation, corrections, duplicate lines',async()=>{
  await db.exec("insert into crm_play_redemptions(id,order_id,play_member_id,status) values(3,5,3,'reserved'),(4,5,3,'reserved')");
  const m=await readRow(3);assert.ok(m.contacted_at&&m.responded_at&&m.play_launched_at);
  assert.equal((await db.query("select count(*)::int n from crm_play_member_events where play_member_id=3")).rows[0].n,1);
  await assert.rejects(act(3,'clear_launch','No se lanzó'));
  await db.exec("update crm_play_redemptions set status='voided' where play_member_id=3;update orders set status='cancelled'");
  assert.deepEqual(await readRow(3),m);
  await assert.rejects(act(3,'clear_launch'));
  await act(3,'clear_launch','No llegó a ofrecerse');
  const after=await readRow(3);assert.ok(after.contacted_at&&after.responded_at&&!after.play_launched_at);
  await act(3,'clear_response','No hubo respuesta');await act(3,'clear_contact','Nunca se le escribió');
  assert.equal((await readRow(3)).workflow_status,'pending');
  await db.exec("update crm_play_members set benefit_status='redeemed' where id=3");
  await assert.rejects(act(3,'clear_launch','No se lanzó'));
 });
 await t.test('assigned advisor only, admin copy audited, draft copy retains greeting',async()=>{
  await assert.rejects(db.exec("select crm_amend_play_message_v2(1,'propuesta','pauta','ajuste','Hola [Nombre]')"));
  await db.exec(`set test.actor='${other}'`);await assert.rejects(act(2,'contact'));
  await db.exec("set test.admin='yes'; select crm_amend_play_message_v2(1,'propuesta','pauta','ajuste','Hola [Nombre]');insert into crm_plays(id,status,copied_from_play_id) values(3,'draft',1)");
  assert.equal((await db.query('select greeting_template from crm_plays where id=3')).rows[0].greeting_template,'Hola [Nombre]');
  assert.equal((await db.query('select new_values from crm_play_amendments')).rows[0].new_values.greeting_template,'Hola [Nombre]');
 });
 }finally{await db.close()}
});
