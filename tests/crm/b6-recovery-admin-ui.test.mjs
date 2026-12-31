import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {setupMenu,setupAssignment,user,scalar} from './b6-menu-fixture.mjs';
import {reservationSql as sql} from './b6-reserve-fixture.mjs';
import {asRole} from './b6-activation-fixture.mjs';
import {installMenuWriters} from './b6-menu-linked-fixture.mjs';
import {writerLines} from './b6-writer-fixture.mjs';

function load(fileName,modules,env) {
 const code=readFileSync(new URL('../../src/app/app/master/ops/'+fileName,import.meta.url),'utf8');
 const compiled=ts.transpileModule(code,{fileName,compilerOptions:{
   module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
 }}).outputText;
 const exports={};
 runInNewContext(compiled,{exports,crypto:{randomUUID},process:{env},require:id=>modules[id]});
 return exports;
}

// Real component and actions, with local hook storage, isolated session and
// transport to the two SQL functions only. Does not use the browser or Auth.
function panel(actions,id) {
 const slots=[];
 let i=0,effect,previous;
 const hooks={
   useState(initial){
     const k=i++;
     if(!(k in slots))slots[k]=initial;
     return [slots[k],v=>{slots[k]=typeof v==='function'?v(slots[k]):v;}];
   },
   useRef(current){return slots[i++]??={current};},
   useEffect(fn,deps){if(JSON.stringify(deps)!==previous){previous=JSON.stringify(deps);effect=fn;}},
 };
 const component=load('CrmOrderValidityPanel.tsx',{
   react:hooks,'react/jsx-runtime':jsx,'./crm-validity-actions':actions,
 }).CrmOrderRecovery;
 const render=()=>{i=0;return component({orderId:id});};
 const walk=el=>React.isValidElement(el)?[el,...React.Children.toArray(el.props.children).flatMap(walk)]:[];
 const field=t=>walk(render()).find(n=>n.type===t)?.props;
 return {render,field,query:async()=>{
   render();effect();await actions.wait();await Promise.resolve();
 }};
}

for(const [arm,item,key,usd,bs] of [['A',101,'double',23.99,21225.16],['B',102,'double_fries',24.99,22109.91]]){
 test('Recuperación Admin de Muérdeme '+arm+' · panel, acción y SQL con identidad y transporte simulados',async()=>{
  const db=new PGlite();
  try{
   const {root}=await setupMenu(db);
   await setupAssignment(db,root);
   if(arm==='B')await db.exec(`update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,menuOffer,arm}','"B"')`);
   for(const name of ['reserve','writer-credit','recovery'])await db.exec(sql(name));
   await installMenuWriters(db);
   await db.exec(sql('recovery-admin'));
   // Same synthetic time as the local menu quote and order timestamp.
   for(const name of ['recovery','recovery-admin']){
     const source=sql(name);
     const start=source.indexOf('create function ');
     const end=source.indexOf('revoke all on function');
     assert.ok(start>0&&end>start);
     await db.exec(source.slice(start,end).replaceAll('create function ','create or replace function ')
       .replaceAll('clock_timestamp()', "current_setting('test.local_time')::timestamptz"));
   }
   const lines=(await writerLines(db,20)).filter(i=>[12,13,15,item].includes(Number(i.id)));
   const extra=await scalar(db,'select extra_fields v from orders where id=20');
   const fields={...extra,b6_request:{memberId:41,entryId:root.entryId,variantKey:key}};
   const create=()=>asRole(db,'authenticated',()=>scalar(db,`select public.advisor_create_order_contact_v1(
     $1,1,'pickup',$2,$3,null,null,null,null,$4,$5,null,'client',null,null) v`,
     [randomUUID(),usd,bs,fields,JSON.stringify(lines)]));
   const {orderId}=await create();
   await db.exec(`select set_config('request.jwt.claim.sub','${user(1)}',false);`);
   await db.query("update orders set status='cancelled' where id=$1",[orderId]);
   await db.exec("update app_private.crm_b6_switch_v1 set recovery_enabled=true");
   const env={};
   let authorized=true,active=true,calls=0,inFlight;
   const rpc=async(name,p)=>{
     calls++;
     const read=name==='crm_b6_recovery_read_v1';
     assert.ok(read||name==='crm_b6_recovery_decide_v1');
     const data=await asRole(db,'authenticated',()=>scalar(db,read
       ? 'select public.crm_b6_recovery_read_v1($1) v'
       : 'select public.crm_b6_recovery_decide_v1($1,$2,$3,$4,$5) v',
       read?[p.p_order]:[p.p_order,p.p_request_id,p.p_fingerprint,p.p_local_failure,p.p_reason]));
     return {data,error:null};
   };
   const profile={select:()=>profile,eq:()=>profile,maybeSingle:async()=>({data:{is_active:active}})};
   const auth=async()=>{
     if(!authorized)throw new Error('Solo Admin');
     return {user:{id:user(1)},supabase:{from:t=>{assert.equal(t,'profiles');return profile;},rpc}};
   };
   const actions=load('crm-validity-actions.ts',{'next/cache':{revalidatePath:()=>{}},'@/lib/auth':{requireAdminContext:auth}},env);
   assert.equal(await actions.loadCrmRecoveryAction(orderId),null);
   env.VIVO_B6_RECOVERY='1';env.NEXT_PUBLIC_VIVO_B6_RECOVERY='1';
   authorized=false;
   assert.equal(await actions.loadCrmRecoveryAction(orderId),null);
   authorized=true;active=false;
   assert.equal(await actions.loadCrmRecoveryAction(orderId),null);
   assert.equal(calls,0);
   active=true;
   const ui=panel({...actions,loadCrmRecoveryAction:n=>inFlight=actions.loadCrmRecoveryAction(n),wait:()=>inFlight},orderId);
   await db.exec("select set_config('test.local_time','2027-01-10T21:00:01-04:00',false)");
   assert.equal((await actions.loadCrmRecoveryAction(orderId)).status,'outside_window');
   await db.exec("select set_config('test.local_time','2027-01-07T17:00:00-04:00',false)");
   await ui.query();
   const html=renderToStaticMarkup(ui.render());
   assert.match(html,/Muérdeme/);
   assert.doesNotMatch(html,/group8|control|memberId|fingerprint/i);
   assert.equal(ui.field('button').disabled,true);
   ui.field('textarea').onChange({target:{value:'Incidencia ficticia en la cocina'}});
   assert.equal(ui.field('button').disabled,true);
   ui.field('input').onChange({target:{checked:true}});
   assert.equal(ui.field('button').disabled,false);
   const click=ui.field('button').onClick;
   await Promise.all([click(),click()]);
   await ui.query();
   assert.match(renderToStaticMarkup(ui.render()),/Recuperación autorizada/);
   assert.equal(ui.field('button'),undefined);
   assert.equal(await scalar(db,"select count(*)::int v from order_timeline_events where event_type='crm_b6_recovery_approved'"),1);
   await db.exec(`select set_config('request.jwt.claim.sub','${user(2)}',false);`);
   assert.equal((await create()).totalUsd,arm==='A'?21.99:22.74);
  }finally{await db.close();}
 });
}
