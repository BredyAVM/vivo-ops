import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {queryDraft} from './b5-sql-fixture.mjs';
import {choose} from './b3-filtros-fixture.mjs';
import {activate,asRole,draft,group,identity,setupActivation} from './b6-activation-fixture.mjs';

test('B6 · Cierre nativo desde B5, con B3, B4 y datos ficticios',async t=>{
 const db=new PGlite();
 const exec=s=>db.exec(s);
 const one=async (s,p=[])=> (await db.query(s,p)).rows[0];
 const isolated=async fn=>{await exec('begin');try{await fn();}finally{await exec('rollback');}};
 const empty=async()=>{
   const counts=await one(`select (select count(*) from app_private.crm_b6_batch_v1) batches,
    (select count(*) from app_private.crm_b6_permit_v1) permits,
    (select count(*) from app_private.crm_b6_play_v1) maps,(select count(*) from crm_plays) plays,
    (select count(*) from crm_play_members) members,(select count(*) from crm_play_benefits) benefits,
    (select count(*) from app_private.daily_tasks_v1) tasks,(select count(*) from app_private.daily_task_events_v1) events`);
   assert.ok(Object.values(counts).every(n=>Number(n)===0),JSON.stringify(counts));
 };
 const make=()=>[group('A','control',50),group('B','contact',25),group('C','benefit',25)];
 try{
   await setupActivation(db);
   const d=await draft(db,make());
   const expected=d.assignments.filter(a=>a.groupId!=='A');
   await t.test('Inicio apagado, perfiles, restricciones de API y ausencia de permisos directos',async()=>{
     await assert.rejects(activate(db,d),{code:'42501'});
     await exec('update app_private.crm_b6_switch_v1 set enabled=true');
     for(const role of ['anon','service_role'])await assert.rejects(activate(db,d,{role}),{code:'42501'});
     for(const actor of [2,4,5,6]){
       await exec(identity(actor));
       await assert.rejects(activate(db,d),{code:'42501'});
     }
     await exec(identity(1));
     for(const table of ['play','switch','permit','batch'])await assert.rejects(
       asRole(db,'authenticated',()=>one('select * from app_private.crm_b6_'+table+'_v1')),{code:'42501'});
     await isolated(async()=>{
       await exec('alter table public.crm_play_redemptions disable trigger crm_b6_reservation_guard');
       await assert.rejects(activate(db,d),{code:'P6007'});
     });
     await empty();
   });
   await t.test('La vista previa no toma secuencias. Al cambiar el mes se cierra la programación.',async()=>{
     const sequence=()=>one('select last_value,is_called from crm_plays_id_seq');
     const before=await sequence();
     assert.deepEqual(await activate(db,d,{preview:true}),{ok:true,count:expected.length});
     assert.deepEqual(await sequence(),before);
     const {day}=await one("select (date_trunc('month',now() at time zone 'America/Caracas')+interval '1 month - 1 day')::date::text as day");
     await assert.rejects(activate(db,d,{day,max:1,preview:true}),{code:'P6005'});
     await assert.rejects(activate(db,d,{day,max:1}),{code:'P6005'});
     await assert.rejects(activate(db,d,{max:0}),{code:'P6005'});
     await empty();
   });
   await t.test('Baja posterior, titular distinto y oferta inactiva impiden cualquier cierre parcial',async()=>{
     for(const sql of [choose(expected[0].clientId,'withdraw','vivo','whatsapp'),
       'update public.clients set advisor_assignment_updated_at=clock_timestamp() where id='+expected[0].clientId,
       'update public.products set is_active=false where id=1']){
       await isolated(async()=>{
         await exec(sql);
         await assert.rejects(activate(db,d),{code:sql.includes('products')?'42501':'P6003'});
       });
       await empty();
     }
   });
   await t.test('Fallo en la segunda tarea revierte el reparto, ambas jugadas, beneficios, tareas y eventos',async()=>{
     await exec(`create function app_private.stop_after_first() returns trigger language plpgsql as $$
       begin if exists(select from app_private.daily_tasks_v1) then raise exception 'Corte ficticio' using errcode='P6999';end if;
       return new;end$$;
       create trigger second_job before insert on app_private.daily_tasks_v1 for each row execute function app_private.stop_after_first();`);
     await assert.rejects(activate(db,d),{code:'P6999'});
     await empty();
     await exec('drop trigger second_job on app_private.daily_tasks_v1');
   });
   await t.test('Control puro guarda solo el cierre privado. Ningún mensaje, producto, miembro ni tarea',()=>isolated(async()=>{
     const control=await draft(db,[group('D','control',100)],'muerdeme');
     for(const preview of [true,false,false])assert.deepEqual(await activate(db,control,{preview}),{ok:true,count:0});
     assert.equal(Number((await one('select count(*) n from app_private.crm_b6_batch_v1')).n),1);
     for(const table of ['crm_plays','crm_play_members','crm_play_benefits','app_private.daily_tasks_v1','app_private.crm_b6_play_v1'])
       assert.equal(Number((await one('select count(*) n from '+table)).n),0);
   }));
   await t.test('Muérdeme C/D conserva marca, mantiene D oculto y evita la baja exclusiva de esa marca',()=>isolated(async()=>{
     const md=await draft(db,[group('C','contact',50),group('D','control',50)],'muerdeme');
     assert.equal(md.assignments.some(a=>a.clientId===11),false);
     assert.equal(md.assignments.some(a=>a.clientId===3),true);
     const result=await activate(db,md);
     assert.equal(result.count,md.assignments.filter(a=>a.groupId==='C').length);
     const {valid}=await one(`select bool_and(p.kind='contact' and t.brand='muerdeme' and j.gift_product_id is null
       and j.greeting_template='Hola [nombre]' and not w.allow_follow and w.contact_only and t.status='open') valid
       from app_private.crm_b6_play_v1 p join crm_plays j on p.play_id=j.id join crm_play_members m on j.id=m.play_id
       join app_private.crm_b4_work_v1 w on w.mid=m.id join app_private.crm_b4_link_v1 l on l.member=w.mid
       join app_private.daily_tasks_v1 t on t.id=l.task`);
     assert.equal(valid,true);
   }));
   await t.test('Sin variante probada de menú, se rechaza la tanda A/B/C/D completa',async()=>{
     const md=await draft(db,[group('A','benefit',25),group('B','benefit',25,2),group('C','contact',25),group('D','control',25)],'muerdeme');
     await assert.rejects(activate(db,md),{code:'P6103'});
     await empty();
   });
   await t.test('VIVO admite dos beneficios distintos en grupos separados sin multiplicar el presupuesto',async()=>{
     const arms=[group('A','benefit',50),group('B','benefit',50,2)];
     const poor=await draft(db,arms,'vivo',{plannedBudgetUsd:1});
     await assert.rejects(activate(db,poor),{code:'P6007'});
     await empty();
     await isolated(async()=>{
       const funded=await draft(db,arms,'vivo',{plannedBudgetUsd:500});
       assert.equal((await activate(db,funded)).count,funded.assignments.length);
       const rows=(await db.query('select group_key,product_id from app_private.crm_b6_play_v1 join crm_play_benefits using(play_id) order by 1')).rows;
       assert.deepEqual(rows.map(r=>[r.group_key,Number(r.product_id)]),[['A',1],['B',2]]);
     });
   });
   await t.test('Una tarea por miembro operativo, productos solo en estímulo y misma versión en reintento',async()=>{
     for(let i=0;i<2;i++)assert.deepEqual(await activate(db,d),{ok:true,count:expected.length});
     await assert.rejects(activate(db,d,{follow:false}),{code:'P6004'});
     await assert.rejects(activate(db,d,{max:499}),{code:'P6004'});
     // Legacy preference filtering sees the now-protected controls before the
     // B5 history insert. Also exercise the independent private history guard.
     await assert.rejects(asRole(db,'service_role',()=>queryDraft(db,{op:'save',id:d.id,version:d.version,plan:null,excluded:[]})),{code:'P3001'});
     await assert.rejects(db.query(`insert into app_private.crm_group_history_v1
       select id,version+1,cut_id,seed,actor_id,recorded_at,op,excluded,plan,original,assignments
       from app_private.crm_group_history_v1 where id=$1 and version=$2`,[d.id,d.version]),{code:'P6004'});
     const rows=(await db.query(`select m.id,m.client_id,m.advisor_id_snapshot,m.decision_snapshot,
       j.status,j.gift_product_id,j.message_template,j.rules_snapshot,j.pricing_exchange_rate_ves_per_usd,
       p.group_key,w.contact_only,w.allow_follow,w.sent,l.step,t.title,t.brand,t.advisor,t.status task_status,
       b.unit_company_cost_usd,b.unit_advisor_cost_usd,b.product_name_snapshot
       from public.crm_play_members m join public.crm_plays j on m.play_id=j.id
       join app_private.crm_b6_play_v1 p on p.play_id=j.id
       join app_private.crm_b4_work_v1 w on w.mid=m.id
       join app_private.crm_b4_link_v1 l on l.member=m.id join app_private.daily_tasks_v1 t on t.id=l.task
       left join crm_play_benefits b on b.play_id=m.play_id`)).rows;
     assert.equal(rows.length,expected.length);
     assert.equal(new Set(rows.map(r=>r.client_id)).size,expected.length);
     for(const r of rows){
       const a=expected.find(x=>x.clientId===Number(r.client_id));
       assert.equal(a.groupId,r.group_key);
       assert.equal(r.advisor,d.audience.find(p=>p.clientId===a.clientId).advisorId);
       assert.equal(r.advisor,r.advisor_id_snapshot);
       assert.equal(r.status,'active');assert.equal(r.task_status,'open');assert.equal(r.sent,false);
       assert.equal(r.brand,'vivo');assert.equal(Number(r.pricing_exchange_rate_ves_per_usd),10);
       assert.doesNotMatch(JSON.stringify([r.decision_snapshot,r.rules_snapshot]),/clientId|seed|groupId|excluded_client_ids|draft|control/);
       const contact=a.groupId==='B';
       assert.equal(r.contact_only,contact);assert.equal(r.allow_follow,!contact);
       assert.equal(r.gift_product_id===null,contact);
       assert.equal(r.step,contact?'contact':'launched');
       assert.equal(r.message_template,make().find(g=>g.id===a.groupId).message);
       if(contact)assert.equal(r.product_name_snapshot,null);
       else{
         assert.equal(Number(r.unit_company_cost_usd),3);assert.equal(Number(r.unit_advisor_cost_usd),1);
         assert.equal(r.product_name_snapshot,'Producto ficticio');
       }
     }
     assert.equal(Number((await one('select count(*) n from app_private.daily_task_events_v1')).n),expected.length);
     assert.equal(Number((await one('select count(*) n from public.crm_play_redemptions')).n),0);
     await assert.rejects(db.query('insert into public.crm_play_redemptions(play_member_id,status) values($1,\'reserved\')',
       [rows.find(r=>r.contact_only).id]),{code:'42501'});
   });
   await t.test('El escritor tradicional mantiene producto obligatorio, incluso con marcador falsificado',async()=>{
     const insert=`insert into crm_plays(series_key,name,created_by_user_id,gift_product_id,rules_snapshot)
       values('normal','Tradicional',auth.uid(),$1,$2)`;
     await assert.rejects(db.query(insert,[null,{}]),{code:'23514'});
     await assert.rejects(db.query(insert,[null,{b6:true,b6_contact_only:true}]),{code:'42501'});
     await db.query(insert,[1,{}]);
     await assert.rejects(exec(`update crm_plays set gift_product_id=null,rules_snapshot='{"b6":true,"b6_contact_only":true}'
       where series_key='normal'`),{code:'42501'});
     assert.equal(Number((await one("select gift_product_id from crm_plays where series_key='normal'")).gift_product_id),1);
   });
 }finally{await db.close();}
});
