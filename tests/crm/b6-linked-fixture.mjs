// Isolated writer tests use the internal primitives. Public activation tests
// reuse only the writer setup and the subsequent authenticated B4 actions.
import {randomUUID} from 'node:crypto';
import {setupActivation,asRole,group,draft} from './b6-activation-fixture.mjs';
import {actor,installCycle,installStock,row} from './b6-cycle-fixture.mjs';
import {installWriters,writerItem,writerCreate} from './b6-writer-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';
import assert from 'node:assert/strict';

export async function setupLinked(db,kind='reconnect'){
 await setupActivation(db);
 await db.exec("set timezone='America/Caracas';update app_private.crm_b6_switch_v1 set enabled=true");
 const arm={...group('promo','benefit',50),benefits:[],cheque:{kind,minimumCents:1500,valueCents:400,version:1}};
 const d=await draft(db,[arm,group('base','control',50)],'vivo',
   {kind,minimumOrderAmountUsd:15,purchaseRequirementMode:'minimum_order'});
 const params=[d.id,d.version];
 await db.query('select app_private.crm_b6_pin_v1($1,$2,current_date,500)',params);
 const {pid}=await row(db,`select app_private.crm_b6_native_v1(h.id,c.source,h.plan#>'{groups,0}') pid
   from app_private.crm_group_history_v1 h join app_private.crm_group_cuts_v1 c using(cut_id)
   where h.id=$1 and h.version=$2`,params);
 const source=sql('activate'),begin=source.indexOf('insert into public.crm_play_members(');
 assert.ok(begin>0);
 const add=source.slice(begin,source.indexOf('order by q.client;',begin)+18)
   .replaceAll('stamp','statement_timestamp()').replaceAll(/\bp_id\b/g,'$1').replace("(src->>'metric_window')::integer","90");
 await db.query(add,[d.id]);
 await db.query("update crm_plays set status='frozen',snapshot_at=now(),pricing_snapshot_at=now(),pricing_exchange_rate_ves_per_usd=10 where id=$1",[pid]);
 await db.query("update crm_plays set status='active',activated_at=now(),activated_by_user_id=auth.uid() where id=$1",[pid]);
 const target=await row(db,'select id::int mid,client_id::int client,advisor_id_snapshot advisor from crm_play_members where play_id=$1 order by id limit 1',[pid]);
 await db.query("insert into app_private.crm_b4_work_v1(mid,advisor,contact_only,allow_follow) values($1,$2,false,true)",[target.mid,target.advisor]);
 await db.query("select app_private.crm_b4_plan_task_v1($1,'launched',current_date,'schedule')",[target.mid]);
 const restoreWriters=await installLinkedWriters(db);
 return confirmLinked(db,target,restoreWriters);
}

export async function installLinkedWriters(db){
 await installCycle(db);
 await installStock(db);
 await installWriters(db);
 await db.exec(`
  alter table order_events add column if not exists created_at timestamptz default now();
  create table if not exists commercial_vivo_order_facts(client_id bigint,fact_origin text,event_kind text,net_total_usd numeric);
  insert into products(id,sku,name,type,is_active,extra_fields,base_price_usd,source_price_currency,source_price_amount,inventory_group)
    values(11,'FOOD','Comida','product',true,'{}',13,'USD',13,'main'),
      (12,'COKE355ML','Bebida','product',true,'{}',2,'USD',2,'beverages'),
      (13,'MD-OTHER','MD','product',true,'{"commercial_brand":"muerdeme"}',9,'USD',9,'other'),
      (14,'DEL_1','Delivery Zona 1','service',true,'{}',3,'USD',3,'other');
 `);
 const original=await db.query("select pg_get_functiondef(oid) body from pg_proc where oid in ('public.advisor_create_order_atomic_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint)'::regprocedure,'app_private.update_order_core_atomic_v1(bigint,timestamptz,jsonb,jsonb)'::regprocedure)");
 const restoreWriters=async()=>{for(const r of original.rows)await db.exec(r.body)};
 for(const file of ['cheque','allocation','recheck','reserve','writer-credit','writer-link','writer-b4'])await db.exec(sql(file));
 // Include the installed Master insert policy, not a fake grant to advisors.
 const {readFileSync}=await import('node:fs');
 const base=readFileSync(new URL('../../supabase/migrations/20260324215850_initial_schema.sql',import.meta.url),'utf8');
 const start=base.indexOf('create policy "orders_insert_policy"');
 assert.ok(start>0);
 await db.exec(base.slice(start,base.indexOf(';',start)+1));
 assert.equal((await row(db,"select has_function_privilege('authenticated','app_private.crm_b6_finish_created_v1(bigint,uuid)','execute') ok")).ok,false);
 return restoreWriters;
}

export async function confirmLinked(db,target,restoreWriters){
 await actor(db,target.advisor);
 for(const [v,step] of [[1,'contact'],[2,'launched']]){
   const {r}=await asRole(db,'authenticated',()=>row(db,"select public.crm_b4_record_v1($1,$2,$3,null,null) r",[target.mid,v,step]));
   assert.equal(r.ok,true,JSON.stringify(r));
 }
 const {r}=await asRole(db,'authenticated',()=>row(db,"select public.crm_b4_record_v1($1,3,'date',current_date,null) r",[target.mid]));
 assert.equal(r.ok,true,JSON.stringify(r));
 const items=[writerItem(11,13),writerItem(12,2),writerItem(13,9),writerItem(14,3)];
 const request=randomUUID();
 const extra={b6_request:{memberId:target.mid}};
 const create=(changes={},conn=db)=>asRole(conn,'authenticated',()=>writerCreate(conn,{client:target.client,request,items,extra,...changes}));
 return {target,items,request,extra,create,restoreWriters};
}
