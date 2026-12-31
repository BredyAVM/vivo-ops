import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {setupActivation,group,draft,activate,identity} from './b6-activation-fixture.mjs';
import {choose} from './b3-filtros-fixture.mjs';

test('B6 · Protección por período, fichas y gestión de una participación nativa', async t=>{
 const db=new PGlite();
 const one=async(s,p=[])=>(await db.query(s,p)).rows[0];
 try{
   await setupActivation(db);
   await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
   const d=await draft(db,[group('a','control',50),group('b','contact',50)]);
   await activate(db,d,{follow:false});
   const control=d.assignments.find(x=>x.groupId==='a').clientId;
   const legacy=async shift=>(await one(`insert into public.crm_plays(series_key,name,created_by_user_id,gift_product_id,rules_snapshot,starts_at,ends_at)
     values(gen_random_uuid()::text,'Normal',auth.uid(),1,'{}',now()+$1::int*interval '1 day',now()+($1::int+2)*interval '1 day') returning id`,[shift])).id;
   const add=(id,client)=>one(`insert into public.crm_play_members(play_id,client_id,advisor_id_snapshot,eligible_at,purchase_count,net_revenue_usd,cadence_window)
     select $1,id,primary_advisor_id,now(),1,20,6 from public.clients where id=$2 returning id`,[id,client]);
   const maySelect=async id=>(await one('select app_private.crm_b6_candidate_v1($1,$2,null) allowed',[control,id])).allowed;
   await t.test('El control no entra por alta ni por cambio de vigencia. Una fecha futura sin cruce sí funciona',async()=>{
     const current=await legacy(0),future=await legacy(120);
     assert.equal(await maySelect(current),false);
     await assert.rejects(add(current,control),{code:'P3001'});
     assert.equal(await maySelect(future),true);
     assert.ok((await add(future,control)).id);
     await assert.rejects(one("update crm_plays set starts_at=now() where id=$1",[future]),{code:'P3001'});
     await db.exec('update app_private.crm_b6_switch_v1 set enabled=false');
     assert.equal(await maySelect(current),false);
     assert.ok((await one('select is_active from clients where id=$1',[control])).is_active);
     await db.exec('update app_private.crm_b6_switch_v1 set enabled=true');
   });
   const members=(await db.query(`select m.id,m.client_id,right(m.advisor_id_snapshot::text,1) who from crm_play_members m
     join app_private.crm_b6_play_v1 g on g.play_id=m.play_id order by m.id`)).rows;
   for(const [index,name] of ['preferencia','reasignación de ida y vuelta','No aplica aprobado'].entries()){
     await t.test(name+' retira el pendiente y no otorga crédito ni expone el mensaje',async()=>{
       const m=members[index];
       await db.exec(identity(m.who));
       const permitted=async()=>(await one("select public.crm_b4_can_open_v1($1,$2,1,'contact') ok",[m.client_id,m.id])).ok;
       assert.ok(await permitted());
       if(index===0){
         await db.exec(choose(m.client_id,'withdraw','muerdeme','whatsapp'));
         assert.ok(await permitted());
         await db.exec(choose(m.client_id,'withdraw','vivo','whatsapp'));
       }else if(index===1)await db.exec('update clients set advisor_assignment_updated_at=clock_timestamp() where id='+m.client_id);
       else await db.query("insert into crm_play_no_apply_requests(play_member_id,client_id,status) values($1,$2,'approved')",[m.id,m.client_id]);
       assert.ok(!(await permitted()));
       const result=(await one("select public.crm_b4_record_v1($1,1,'contact',null,null) r",[m.id])).r;
       assert.equal(result.ok,false);
       await db.exec("select public.crm_b4_agenda_v1(jsonb_build_object('op','list','scope','advisor','from',current_date,'until',current_date))");
       const status=await one("select public.crm_b4_status_v1(array[$1::bigint]) r",[m.id]);
       assert.equal(status.r[0].groupMessage,undefined);
       assert.equal((await one('select t.status from app_private.daily_tasks_v1 t join app_private.crm_b4_link_v1 l on l.task=t.id where l.member=$1',[m.id])).status,'withdrawn');
     });
   }
 }finally{await db.close();}
});
