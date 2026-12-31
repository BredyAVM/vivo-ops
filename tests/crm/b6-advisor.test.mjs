import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { decodeWork, matchesTreatment, playTreatment } from '../../src/lib/daily-tasks/play-work.ts';
import { dailyRange, decodeAgenda } from '../../src/lib/daily-tasks/model.ts';

const require = createRequire(import.meta.url);
const owner = '00000000-0000-4000-8000-000000000009';
const rules = { b6:true, b6_brand:'muerdeme', b6_contact_only:true };
const work = { member:12, version:4, contactOnly:true, brand:'muerdeme',
  groupMessage:'¡Hola [nombre]! Te escribe {asesor} de Muérdeme.',
  allowFollow:false, day:null, suggested:null, response:null, closed:false, initialDone:false };

test('La marca y modalidad deben coincidir con el contrato de la participación', () => {
  const treatment = playTreatment(rules);
  const state = decodeWork([{...work, arm:'privado'}],[12]).get(12);
  assert.equal(state.arm, undefined);
  assert.equal(matchesTreatment(treatment, state), true);
  assert.equal(matchesTreatment(treatment, undefined), false);
  assert.equal(matchesTreatment(treatment, {...state,brand:'vivo'}), false);
  assert.equal(matchesTreatment(treatment, {...state,contactOnly:false}), false);
  assert.equal(matchesTreatment(playTreatment({b6:true}), state), false);
  assert.equal(matchesTreatment(playTreatment({}), state), false);
  assert.equal(matchesTreatment(playTreatment({}), undefined), true);
  for (const bad of [{brand:'otro'},{brand:null},{groupMessage:' '},{groupMessage:'[BENEFICIO]'},{groupMessage:null}]) {
    assert.equal(decodeWork([{...work,...bad}],[12]),null);
  }
});

test('Agenda admite Muérdeme con marca de origen, incluso retirada, sin proyectar el grupo', () => {
  const range = dailyRange('advisor',{},new Date('2027-01-06T15:00:00Z'));
  const task = {id:'00000000-0000-4000-8000-000000000003',advisor:owner,day:range.today,originalDay:range.today,
    title:'Saludar',kind:'followup',status:'open',reason:null,version:1,doneAt:null,doneDay:null,
    playStep:'contact',brand:'muerdeme',playBrand:'muerdeme',outreach:{member:12,play:3,step:'contact',arm:'privado'}};
  const decode = patch => decodeAgenda({today:range.today,advisors:[],tasks:[{...task,...patch}]},'advisor',owner,range);
  assert.deepEqual(decode({}).tasks[0].outreach,{member:12,play:3,step:'contact'});
  assert.equal(decode({playBrand:undefined}),null);
  assert.equal(decode({playBrand:'vivo'}),null);
  assert.equal(decode({brand:'vivo'}),null);
  assert.equal(decode({status:'withdrawn',outreach:null}).tasks[0].status,'withdrawn');
});

// Run the actual server pages and React contact list. No network, browser or DB.
const sources = new Map();
function load(file, deps, env, globals={}) {
  if (!sources.has(file)) sources.set(file,ts.transpileModule(
    readFileSync(new URL('../../src/app/app/advisor/'+file,import.meta.url),'utf8'),
    {fileName:file,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}
  ).outputText);
  const exports={};
  runInNewContext(sources.get(file), { exports, console, URLSearchParams,process:{env},...globals,require:id=>{
    if(id in deps) return deps[id];
    if(id.startsWith('@/lib/')) return require('../../src/'+id.slice(2)+'.ts');
    return {default:()=>null};
  }});
  return exports;
}
const EmptyBlock=({title})=>title;
const SectionCard=({children,subtitle})=>React.createElement('section',null,subtitle,children);
const ui={SectionCard,EmptyBlock,StatusBadge:()=>null,PageIntro:()=>null,MetricCard:()=>null};
const Link=({href,children})=>React.createElement('a',{href},children);
test('Agenda · una gestión sin enlace queda en pausa, nunca se completa como tarea manual',()=>{
  const deps={react:React,'react/jsx-runtime':jsx,'next/link':{default:Link},
    'next/navigation':{useRouter:()=>({})},'../GoalsVisibility':{GoalsVisibility:React.createContext(false)}};
  const Agenda=load('tasks/Agenda.tsx',deps,{}).default;
  const day='2027-01-04';
  const render=patch=>renderToStaticMarkup(React.createElement(Agenda,{data:{
    today:day,from:day,until:day,view:'today',advisors:[],tasks:[{id:'1',title:'Saludar',brand:'muerdeme',
      kind:'followup',status:'open',day,originalDay:day,playStep:'contact',...patch}]}}));
  assert.match(render({}),/Gestión en pausa/);
  assert.doesNotMatch(render({}),/Marcar realizada|focusMember|Ver Metas/);
  const linked=render({outreach:{play:3,member:12,step:'contact'}});
  assert.match(linked,/plays\?play=3&amp;focusMember=12/);
  assert.doesNotMatch(linked,/Marcar realizada|Gestión en pausa/);
  assert.match(render({playStep:undefined}),/Marcar realizada/);
});
function setup({patch={},states=[work],allowed=[12],enabled=true,blockedBrand='vivo',sent=false,denyOpen=false,noProducts=false}={}) {
  const play={id:3, name:'Ejercicio', status:'active', starts_at:null,ends_at:null,rules_snapshot:{...rules,...patch},
    greeting_template:'Saludo habitual para [Nombre]',message_template:'Plantilla tradicional',benefit_selection_mode:'single'};
  const member={id:12,client_id:5,play_id:3,play,client:{id:5,full_name:'Ana Prueba'},workflow_status:'pending',
    contacted_at:sent?'2027-01-01T12:00:00Z':null,benefit_status:'available',
    next_follow_up_at:states[0]?.allowFollow?'2027-01-12T12:00:00Z':null};
  const tables={crm_plays:[play],crm_play_members:[member],crm_play_benefits:noProducts || play.rules_snapshot.b6_contact_only
    ? [] : [{id:7,quantity:2,product:{name:'Tequeño'}}]};
  const profile={client:member.client,metrics:{},classification:{},pending_orders:[],recent_activity:[],generated_at:new Date().toISOString()};
  const ctx={roles:['advisor'],user:{id:owner,user_metadata:{full_name:'Luis Prueba'}},supabase:{
    from:table=>{
      const result={data:tables[table]??[],error:null};
      for(const method of ['select','eq','order','range','in','limit']) result[method]=()=>result;
      result.maybeSingle=()=>({data:null,error:null});
      return result;
    },
    rpc:async name=>({data:({crm_b4_status_v1:states,crm_preference_list_v1:allowed,crm_advisor_client_profile_v1:profile})[name]}),
  }};
  const env={VIVO_B4_TASKS:enabled?'1':'0',VIVO_DAILY_TASKS:'1',VIVO_CRM_PREFERENCES:'1'};
  const calls=[],checks=[],copied=[],buttons=new Map(),pending=[];
  function capture(tag,props,key){
    if(tag==='button' && typeof props.children==='string')buttons.set(props.children,props.onClick);
    return jsx.jsx(tag,props,key);
  }
  const deps={
    'react/jsx-runtime':{...jsx,jsx:capture},react:{...React,useTransition:()=>[false,fn=>pending.push(fn())]},
    'next/link':{default:Link},'next/navigation':{useRouter:()=>({refresh(){}})},
    '@/lib/auth':{getAuthContext:async()=>ctx},'@/lib/advisor-navigation':{withAdvisorReturnTo:href=>href},
    '@/lib/phone/normalize-phone':{normalizePhoneDetailed:()=>({e164:'+000'})},
    '../advisor-ui':ui,'../../advisor-ui':ui,
    '../clients/[id]/actions':{recordClientPlayFollowUpAction:async input=>{calls.push(input);return {ok:true};}},
    '../clients/[id]/preference-actions':{verifyOutreach:async (...args)=>{checks.push(args);return !denyOpen;}},
    '@/lib/crm/preference-outreach':{...require('../../src/lib/crm/preference-outreach.ts'),
      checkedOutreach:async check=>await check()?null:'denegado'},
    './ClientBenefitSelector':{default:()=> 'SELECTOR'},'./PlayMessageCard':{default:()=> 'COPIA AUTOMÁTICA'},
    './ClientFollowUpPanel':{default:()=> 'SEGUIMIENTO TRADICIONAL'},
  };
  deps['./AgendaResponse']=load('plays/AgendaResponse.tsx',deps,env);
  deps['./PlayContactList']=load('plays/PlayContactList.tsx',deps,env,{
    navigator:{clipboard:{writeText:async text=>copied.push(text)}}});
  const pref=load('clients/[id]/PreferencePanel.tsx',deps,env);
  deps['./PreferencePanel']={...pref,default:()=>null,loadPreferenceProfile:async()=>({excluded:false,
    rows:new Map(['vivo','muerdeme'].map(b=>[b+'/whatsapp',blockedBrand===b?'withdrawn':'default']))})};
  const render=async (file,query)=>renderToStaticMarkup(await load(file,deps,env).default({
    params:{id:'5'},searchParams:query}));
  return {calls,checks,copied,buttons,click:async text=>{await buttons.get(text)();await Promise.all(pending);},
    list:(id='12')=>render('plays/page.tsx',{play:'3',focusMember:id}),
    profile:(id='12')=>render('clients/[id]/page.tsx',{playMember:id})};
}

for (const [brand,offer,label] of [
  ['vivo','new_client','Cheque de USD 4 desde USD 15 en producto VIVO'],
  ['vivo','reconnect','Cheque de USD 4 desde USD 15 en producto VIVO'],
  ['muerdeme','double','Doble al precio de sencilla del mismo sabor'],
  ['muerdeme','fries_drink','Papas y Coca-Cola bombita de 355 ml'],
]) test('Tareas con oferta validada sin producto tradicional · '+offer,async()=>{
  const input={patch:{b6_brand:brand,b6_contact_only:false,b6_scoped:true},sent:true,noProducts:true,
    blockedBrand:brand==='vivo'?'muerdeme':'vivo',states:[{...work,brand,offer,contactOnly:false,groupMessage:'Tienes {beneficio}.'}]};
  const app=setup(input);
  const html=await app.list();
  assert.ok(html.includes('Tienes '+label));
  assert.doesNotMatch(html,/0 alternativas|Plantilla tradicional|Pendiente de configurar/);
  assert.doesNotMatch(await app.profile(),/SELECTOR|COPIA AUTOMÁTICA/);
  assert.ok((await app.profile()).includes(label));
  if (brand==='vivo') {
    const scheduled=setup({...input,states:[{...input.states[0],initialDone:true,allowFollow:true,day:'2027-01-12',response:'date'}]});
    assert.match(await scheduled.profile(),/Próximo seguimiento/);
  }
  await app.click('Copiar y abrir WhatsApp ↗');
  assert.equal(app.calls.length,0);
  await app.click('Ya la lancé');
  assert.deepEqual(app.calls.map(c=>[c.action,c.workVersion]),[['launched',4]]);
  for(const change of [{allowed:[]},{noProducts:false},{states:[{...input.states[0],offer:undefined}]},
    {states:[{...input.states[0],offer:brand==='vivo'?'double':'reconnect'}]}]){
    const denied=await setup({...input,...change}).list();
    assert.doesNotMatch(denied,/Ya la lancé|Copiar y abrir WhatsApp|Tienes /);
  }
});
test('Solo contacto MD · ficha sin oferta, apertura sin registro y confirmación versionada',async()=>{
  const app=setup();
  const html=await app.list();
  assert.match(html,/¡Hola Ana! Te escribe Luis de Muérdeme/);
  assert.doesNotMatch(html,/Plantilla tradicional|Ya la lancé|Por proponer|Reservas|Crear pedido/);
  const profile=await app.profile();
  assert.match(profile,/Abrir gestión en Jugadas/);
  assert.match(profile,/href="\/app\/advisor\/new\?client=5"/);
  assert.doesNotMatch(profile,/SELECTOR|COPIA AUTOMÁTICA|SEGUIMIENTO TRADICIONAL/);
  await app.click('Copiar y abrir WhatsApp ↗');
  assert.deepEqual(app.checks,[[5,12,4,'contact']]);
  assert.deepEqual(app.copied,['¡Hola Ana! Te escribe Luis de Muérdeme.']);
  assert.equal(app.calls.length,0);
  await app.click('Ya saludé');
  assert.deepEqual(app.calls.map(c=>[c.action,c.workVersion]),[['contact',4]]);
});
test('VIVO · saludo y propuesta del grupo pasan por la misma gestión B4',async()=>{
  const options={patch:{b6_brand:'vivo',b6_contact_only:false},blockedBrand:'muerdeme',
    states:[{...work,brand:'vivo',contactOnly:false,groupMessage:'[Nombre], tienes {beneficio} [vigencia].'}]};
  const hello=setup(options);
  assert.match(await hello.list(),/Saludo habitual para Ana/);
  const app=setup({...options,sent:true});
  assert.match(await app.profile(),/SELECTOR/);
  const html=await app.list();
  assert.match(html,/Ana, tienes 2 × Tequeño durante esta jugada/);
  assert.doesNotMatch(html,/Plantilla tradicional/);
  await app.click('Copiar y abrir WhatsApp ↗');
  assert.deepEqual(app.checks,[[5,12,4,'launched']]);
  assert.equal(app.calls.length,0);
  await app.click('Ya la lancé');
  assert.deepEqual(app.calls.map(c=>[c.action,c.workVersion]),[['launched',4]]);
});
test('Sin vínculo, marca equivocada, baja o B4 apagado jamás vuelve al lanzamiento automático',async()=>{
  for(const options of [{states:[]},{states:[{...work,brand:'vivo'}]},{allowed:[]},{enabled:false}]){
    const app=setup(options);
    assert.doesNotMatch(await app.list(),/Ya saludé|Copiar y abrir|Hola Ana/);
    const profile=await app.profile();
    assert.doesNotMatch(profile,/Abrir gestión en Jugadas|COPIA AUTOMÁTICA|SEGUIMIENTO TRADICIONAL/);
    assert.match(profile,/Crear pedido/);
  }
  const app=setup({denyOpen:true});
  await app.list();
  await app.click('Copiar y abrir WhatsApp ↗');
  assert.equal(app.copied.length+app.calls.length,0);
  assert.doesNotMatch(await app.list('999'),/Ana Prueba/);
  assert.doesNotMatch(await app.profile('999'),/Abrir gestión en Jugadas/);
});
