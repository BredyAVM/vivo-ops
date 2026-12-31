import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import * as plans from '../../src/lib/crm/play-group-plan.ts';
import * as review from '../../src/lib/crm/play-group-review.ts';
import * as terms from '../../src/lib/crm/play-group-terms.ts';
import * as schedule from '../../src/lib/crm/play-schedule.ts';

// Real server action, draft checks, display and button handlers. Authentication,
// PostgREST, catalog and React state transport are isolated in memory.
function load(fileName,modules,globals){
 const code=readFileSync(new URL('../../src/app/app/master/plays/'+fileName,import.meta.url),'utf8');
 const out=ts.transpileModule(code,{fileName,compilerOptions:{target:ts.ScriptTarget.ES2022,
   module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={};
 runInNewContext(out,{exports,Error,TypeError,require:id=>modules[id]??{},...globals});
 return exports;
}
const revision={id:'ficticio',version:2};
const order={revision,day:'2027-01-06',maximum:8,follow:false};
const group=(id,kind,value)=>({id,name:id,kind,value,message:kind==='control'?'':'Hola [nombre]',benefits:[]});
async function scenario(kind){
 const menu=kind==='md', ordinary=kind==='ordinary';
 const brand=menu?'muerdeme':'vivo';
 const rows=['Big Tasty','Cheeseburger','Muérdeme','Oklahoma'].map((name,i)=>({name,entryId:'item-'+i,productId:121+i,kind:'burger'}));
 const lab={admin:true,menuVersion:1,calls:[],invalidated:[],summaryError:null,error:null,count:menu?3:2,
  budget:menu?{companyCents:357,advisorCents:0,valueCents:0,limitCents:1000}:
    {companyCents:600,advisorCents:200,valueCents:800,limitCents:1000}};
 const catalog={
  search:async()=>({rows,hasNext:false}),
  graph:async id=>({entries:rows.filter(r=>r.entryId===id).map(r=>({...r,revision:lab.menuVersion,
    document:{name:r.name,kind:'burger',variants:[1,2].flatMap(pattyCount=>[null,{quantity:1}].map(includedFries=>({burger:{pattyCount,includedFries}})))}}))})
 };
 const groups=menu?[...['A','B'].map(arm=>({...group(arm,'benefit',25),menuOffer:{arm,weekStartsOn:'2027-01-07',burgers:[]}})),
  group('C','contact',25),group('D','control',25)]:[group('Control','control',50),ordinary?group('Saludo','contact',50):
    {...group('Cheque','benefit',50),cheque:{kind,version:1,valueCents:400,minimumCents:1500}}];
 const plan=await terms.bindDraftTerms({mode:'percent',swaps:[],groups},catalog,false);
 const cut={...revision,seed:'local',plan,definition:{brand,kind:menu||ordinary?'custom':kind,plannedBudgetUsd:10,
   startsOn:'2027-01-01',endsOn:'2027-01-31',recurrenceMode:'once'},
  excluded:[],audience:[1,2,3,4].map(clientId=>({clientId,advisorId:'test',clientName:'Ficticio',advisorName:'Asesor',segment:'prueba'}))};
 Object.assign(cut,plans.prepareDistribution(cut,[],plan));
 const env={VIVO_PLAY_GROUPS:'1',VIVO_B6_ACTIVATE:'1',VIVO_B6_REVIEW:'1',VIVO_B6_ORDER:'1',
  NEXT_PUBLIC_VIVO_B6_ORDER:'1',SUPABASE_URL:'local',SUPABASE_SERVICE_ROLE_KEY:'ficticio'};
 const priv={rpc:async(name,{p_request:q})=>{
  assert.equal(name,'crm_play_group_draft_v1');assert.equal(q.actorId,'admin');if(q.op==='list')return {data:[{...revision,name:'Prueba'}]};assert.equal(q.op,'get');
  return {data:cut};
 }};
 const rpc=async(name,args)=>{
   lab.calls.push({name,...args});
   if(name==='crm_b6_review_v1')return {error:lab.summaryError,data:{...revision,brand,counts:Object.fromEntries(groups.map(g=>[g.id,cut.assignments.filter(a=>a.groupId===g.id).length]))}};
   if(name==='crm_b6_schedule_v2')return {error:lab.error,data:{ok:true,count:lab.count,days:lab.loads,budget:ordinary?undefined:lab.budget}};
   assert.equal(name,'crm_b6_activate_v1');
   return {error:lab.error,data:{ok:true,count:lab.count,budget:ordinary?undefined:lab.budget}};
 };
 const actions=load('actions.ts',{
  '@/lib/crm/play-schedule':schedule,
  'next/cache':{revalidatePath:path=>lab.invalidated.push(path)},
  '@supabase/supabase-js':{createClient:()=>priv},
  '@/lib/auth':{requireAdminContext:async()=>{if(!lab.admin)throw Error('Admin');return {user:{id:'admin'},supabase:{rpc}};}},
  '@/lib/brands/order-menu-actions':{searchMuerdemeOrderMenu:catalog.search,loadMuerdemeOrderMenu:catalog.graph},
  '@/lib/crm/play-group-plan':plans,'@/lib/crm/play-group-review':review,'@/lib/crm/play-group-terms':terms,
 },{process:{env}});
 return Object.assign(lab,{cut,env,actions,call:(op,more={})=>actions.groupDraftAction({op,...order,...more})});
}
function view(lab){
 const window={confirm:()=>true};
 const slots={};let current,index;
 const hooks={
  useState(initial){const k=index++;if(!(k in current))current[k]=initial;
   const local=current;return [local[k],v=>{local[k]=typeof v==='function'?v(local[k]):v;}];},
  useRef(value){return current[index++]??={current:value};}
 };
 const component=load('GroupDesigner.tsx',{
   react:hooks,'react/jsx-runtime':jsx,'./actions':lab.actions,'@/lib/crm/play-group-plan':plans,
   '@/components/navigation/ContextLink':{default:'a'},
 },{window});
 const render=(name,fn,props)=>{current=slots[name]??=[];index=0;return fn(props);};
 const walk=el=>React.isValidElement(el)?[el,...React.Children.toArray(el.props.children).flatMap(walk)]:[];
 const release=()=>walk(render('root',component.default,{reviewGroups:true,products:[],renderDefinition:()=>null})).find(n=>n.type?.name==='Release');
 const base=()=>walk(render('root',component.default,{reviewGroups:true,products:[],renderDefinition:()=>null}));
 const click=async x=>{assert(x&&!x.props.disabled); x.props.onClick();await new Promise(r=>setImmediate(r));};
 const form=()=>{const el=release(); assert(el);return render('release',el.type,el.props);};
 return {window,release,base,click,form,open:async()=>{
   await click(base().find(n=>n.props.children==='Abrir borradores'));
   await click(base().find(n=>n.type==='button'&&JSON.stringify(n.props.children).includes('Revisar distribución')));
 },input:type=>walk(form()).find(n=>n.type==='input'&&n.props.type===type),
 button:()=>walk(form()).find(n=>n.type==='button'),text:()=>renderToStaticMarkup(form())};
}

for(const kind of ['new_client','reconnect','md','ordinary'])test('Admin · '+kind+' revisión, agenda y confirmación',async()=>{
 const lab=await scenario(kind);
 const r=await lab.call('review');
 assert.equal(r.ok,true,r.message);
 assert.equal(r.review.actions,lab.count);
 const next=await lab.call('schedule');
 assert.equal(next.ok,true,next.message);
 assert.equal(next.published,false);
 assert.equal(lab.invalidated.length,0);
 if(kind==='ordinary')assert.equal(next.budget,undefined);
 else assert.equal(next.budget.companyCents,lab.budget.companyCents);
 const result=await lab.call('activate',{expectedBudget:next.budget});
 assert.equal(result.published,true,result.message);
 assert.equal(lab.calls.filter(x=>x.p_preview===false).length,1);
 assert(!('budget' in lab.calls.at(-1)));
 assert.equal(lab.invalidated.length,3);
});
test('Admin · bloqueos de permisos, revisión, versión y activación selectiva',async()=>{
 const lab=await scenario('new_client');
 lab.admin=false;await assert.rejects(lab.call('review'),/Admin/);lab.admin=true;
 for(const flag of ['VIVO_PLAY_GROUPS','VIVO_B6_REVIEW','VIVO_B6_ACTIVATE','VIVO_B6_ORDER','NEXT_PUBLIC_VIVO_B6_ORDER']){
  lab.env[flag]='0';
  assert.equal((await lab.call('review')).release,undefined);
  for(const op of ['schedule','activate'])assert.equal((await lab.call(op,{expectedBudget:lab.budget})).ok,false);
  lab.env[flag]='1';
 }
 for(const op of ['schedule','activate'])assert.equal((await lab.call(op,{revision:{...revision,version:1}})).ok,false);
 lab.summaryError={code:'P6003'};
 assert.match((await lab.call('schedule')).message,/preferencia/);
 assert.equal(lab.calls.filter(x=>x.name==='crm_b6_activate_v1').length,0);
 const plain=await scenario('ordinary');
 plain.env.VIVO_B6_ORDER=plain.env.NEXT_PUBLIC_VIVO_B6_ORDER='0';
 assert((await plain.call('review')).release);
 assert((await plain.call('schedule')).ok);
});
test('Calendario · el servidor valida solo los días elegidos y las tareas visibles, nunca confía en etiquetas del navegador',async()=>{
 const lab=await scenario('new_client');
 const days=[{day:order.day,max:1},{day:'2027-01-08',max:8}];
 lab.loads=days.map(d=>({...d,advisor:'test',used:0,assigned:1}));
 assert.equal((await lab.call('schedule',{days})).ok,false);
 lab.env.VIVO_B6_CUSTOM_DAYS='1';
 assert.equal((await lab.call('review')).release.customDays,true);
 const r=await lab.call('schedule',{days});
 assert.ok(r.ok,r.message);
 assert.deepEqual(r.days.map(d=>d.label),['Asesor','Asesor']);
 assert.equal(lab.calls.at(-1).p_expected,null);
 const expected=r.days.map(d=>({...d,label:'Falso'}));
 assert.ok((await lab.call('activate',{days,expected,expectedBudget:r.budget})).published);
 assert.deepEqual(JSON.parse(JSON.stringify(lab.calls.at(-1).p_expected)),lab.loads);
 lab.error={code:'P6010'};
 assert.match((await lab.call('activate',{days,expected,expectedBudget:r.budget})).message,/carga de trabajo/);
});
test('Calendario · la agenda termina al cierre del mes original aunque la vigencia sea mayor',async()=>{
 const lab=await scenario('ordinary');
 lab.cut.definition.endsOn='2027-02-09';
 lab.env.VIVO_B6_CUSTOM_DAYS='1';
 const r=await lab.call('review');
 assert.equal(r.release.end,'2027-01-31');
 assert.equal((await lab.call('schedule',{days:[{day:order.day,max:1},{day:'2027-02-02',max:8}]})).ok,false);
});
test('Calendario · impide publicar días inválidos, mezclar asesores y omitir la vista previa',async()=>{
 const lab=await scenario('ordinary');
 lab.env.VIVO_B6_CUSTOM_DAYS='1';
 const first={day:order.day,max:8};
 for (const days of [[],[first,first],[{...first,max:7}],[first,{...first,day:'2027-02-01'}],
    [first,{...first,day:'2027-01-32'}],[first,{day:'2027-01-10',max:0}]]){
   assert.equal((await lab.call('schedule',{days})).ok,false);
 }
 for (const expected of [undefined,[],[{...first,advisor:'otro',used:0,assigned:2}],
    [{...first,advisor:'test',used:7,assigned:2}],[{...first,advisor:'test',used:1,assigned:1}]]) {
   assert.equal((await lab.call('activate',{days:[first],expected})).ok,false);
 }
 assert.equal(lab.calls.filter(c=>c.name==='crm_b6_schedule_v2').length,0);
});
test('Admin · sin presupuesto verificado no se ofrece cerrar',async()=>{
 const lab=await scenario('reconnect');
 const saved=lab.budget;
 for(const budget of [null,{...saved,companyCents:601},{...saved,limitCents:500},{...saved,valueCents:400},{...saved,companyCents:-1}]){
  lab.budget=budget;
  assert.match((await lab.call('schedule')).message,/presupuesto/);
  assert.match((await lab.call('activate',{expectedBudget:budget})).message,/presupuesto/);
 }
 lab.budget=saved;
 for(const [code,msg] of [['P6107',/habilitada/],['P6108',/presupuesto/],['P6109',/cheque/]]){
   lab.error={code};assert.match((await lab.call('schedule')).message,msg);
 }
 assert.equal(lab.calls.filter(x=>x.p_preview===false).length,0);
});
test('Admin · Muérdeme valida semana, seguimiento, gráfico del menú y costos',async()=>{
 const lab=await scenario('md');
 for(const data of [{day:'2027-01-05'},{day:'2027-01-11'},{follow:true}])
   assert.match((await lab.call('schedule',data)).message,/miércoles/);
 for(const [code,msg] of [['P6108',/costo adicional/],['P6109',/menú/]]){
   lab.error={code};assert.match((await lab.call('schedule')).message,msg);
 }
 lab.menuVersion++;
 assert.match((await lab.call('activate',{expectedBudget:lab.budget})).message,/Cambió el menú/);
 assert.equal(lab.calls.filter(x=>x.p_preview===false).length,0);
});

for(const kind of ['new_client','reconnect','md'])test('Interfaz Admin · '+kind+' exige comprobar y volver a confirmar al cambiar la agenda',async()=>{
 const lab=await scenario(kind);
 const ui=view(lab);
 await ui.open();
 assert.equal(!!ui.input('checkbox'),kind!=='md');
 if(kind==='md'){
   assert.equal(ui.input('date').props.min,'2027-01-06');
   assert.equal(ui.input('date').props.max,'2027-01-10');
 }
 ui.input('number').props.onChange({target:{value:'8'}});
 await ui.click(ui.button());
 assert.match(ui.text(),/Presupuesto si se usan todas las ofertas/);
 if(kind==='md'){
  assert.match(ui.text(),/USD 3.57/);
  assert.doesNotMatch(ui.text(),/cheques/);
 }else{
  for(const text of ['USD 8.00','USD 6.00','USD 2.00'])assert(ui.text().includes(text));
 }
 ui.input('number').props.onChange({target:{value:'6'}});
 assert.doesNotMatch(ui.text(),/Cerrar reparto|Presupuesto si/);
 await ui.click(ui.button());
 ui.window.confirm=()=>false;
 await ui.click(ui.button());
 assert(!lab.calls.some(x=>x.p_preview===false));
 ui.window.confirm=()=>true;
 await ui.click(ui.button());
 assert.match(ui.text(),/Distribución cerrada/);
 assert.equal(lab.calls.filter(x=>x.p_preview===false).length,1);
 assert.equal(lab.calls.at(-1).p_max,6);
});
test('Interfaz Admin · si se apaga la oferta sigue la revisión sin activación',async()=>{
 const lab=await scenario('md');
 lab.env.VIVO_B6_ORDER='0';
 const ui=view(lab);
 await ui.open();
 assert.equal(ui.release(),undefined);
 assert(ui.base().some(el=>String(el.props.children).includes('canje en Pedidos')));
});
