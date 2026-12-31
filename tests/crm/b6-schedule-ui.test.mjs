import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

// Actual React handlers and rendering, synthetic server responses only.
const path = new URL('../../src/app/app/master/plays/GroupDesigner.tsx',import.meta.url);
const compiled = ts.transpileModule(readFileSync(path,'utf8'),{
  fileName:'GroupDesigner.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,
  module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
const dates = [{day:'2027-01-07',max:4},{day:'2027-01-09',max:8}];
const loads = dates.map(({day,max},i)=>({
  day,max,advisor:'internal-id',label:'Asesor de práctica',used:i===0?3:6,assigned:i===0?1:2
}));
const budget={companyCents:99,limitCents:100,advisorCents:0,valueCents:0};
const walk=el=>React.isValidElement(el)?[el,...React.Children.toArray(el.props.children).flatMap(walk)]:[];

async function setup({allowed=true,actions=3,menu=false}={}) {
  let frame,index;
  const root=[],release=[],calls=[],exports={};
  const hooks={
    useState(initial){
      const slot=index++,local=frame;
      if (!(slot in local)) local[slot]=initial;
      return [local[slot],value=>{local[slot]=typeof value==='function'?value(local[slot]):value;}];
    },
    useRef(initial){return frame[index++]??={current:initial};}
  };
  const lab={calls,accept:true,preview:loads};
  const action=async cmd=>{
    if(cmd.op==='list')return {ok:true,list:[{id:'draft',name:'Ficticia',version:1}]};
    if(cmd.op==='review')return {ok:true,review:{
      brand:menu?'muerdeme':'vivo',version:1,total:10,actions,
      groups:[{name:'Propuesta',kind:'benefit',count:actions}]
    },release:{customDays:allowed,start:'2027-01-05',end:'2027-01-10',special:menu}};
    calls.push(JSON.parse(JSON.stringify(cmd)));
    if(lab.fail)throw Error('simulated interruption');
    if(lab.reject)return {ok:false,message:'Cambió el cupo. Revisa la agenda.'};
    if(cmd.op==='activate')return {ok:true,count:actions,published:true};
    return {ok:true,count:actions,published:false,days:lab.preview,budget:menu?budget:undefined};
  };
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:['2027-01-07T02:00:00Z']));}
  }
  const deps={'./actions':{groupDraftAction:action},react:hooks,'react/jsx-runtime':jsx,
    '@/components/navigation/ContextLink':{default:'a'}};
  runInNewContext(compiled,{exports,require:id=>deps[id]??{},Date:Clock,window:{confirm:()=>lab.accept}});
  function renderRoot(){
    frame=root;index=0;
    return walk(exports.default({reviewGroups:true,products:[],renderDefinition:()=>null}));
  }
  async function click(el){
    assert(el&&!el.props.disabled);
    el.props.onClick();
    await new Promise(r=>setImmediate(r));
  }
  await click(renderRoot().find(x=>x.props.children==='Abrir borradores'));
  await click(renderRoot().find(x=>x.type==='button'&&String(x.props.children).includes('Revisar distribución')));
  function form(){
    const el=renderRoot().find(x=>x.type?.name==='Release');
    frame=release;index=0;return el.type(el.props);
  }
  function find(type,i=0){
    return walk(form()).filter(el=>type==='select'?el.type==='select':el.type==='input'&&el.props.type===type)[i];
  }
  const button=label=>walk(form()).find(el=>el.type==='button'&&el.props.children===label);
  const set=(type,value,i=0)=>find(type,i).props.onChange({target:{value}});
  return Object.assign(lab,{button,find,set,click:name=>click(button(name)),html:()=>renderToStaticMarkup(form())});
}
async function chosen(options){
  const ui=await setup(options);
  ui.set('select','days');
  ui.set('date','2027-01-09');ui.set('number','8');
  await ui.click('Añadir día');
  ui.set('date','2027-01-07',1);ui.set('number','4',1);
  return ui;
}

test('B6 · el modo de siempre, el apagado y la observación sin tareas no exigen calendario',async()=>{
  for(const options of [{allowed:false},{actions:0},{}]){
    const ui=await setup(options);
    if(options.allowed===false||options.actions===0)assert.equal(ui.find('select'),undefined);
    if(options.actions!==0)ui.set('number','4');
    ui.set('date','2027-01-07');
    await ui.click('Comprobar agenda');
    assert.equal('days' in ui.calls[0],false);
    assert.equal('expected' in ui.calls[0],false);
    assert.equal(ui.calls[0].maximum,options.actions===0?1:4);
  }
});

test('B6 · fechas válidas en Maracaibo, filas incompletas, cupos y fechas repetidas',async()=>{
  const ui=await chosen();
  assert.equal(ui.find('date').props.min,'2027-01-06');
  assert.equal(ui.find('date').props.max,'2027-01-10');
  for(const day of ['','2027-01-05','2027-01-09','2027-01-11','2027-01-32']){
    ui.set('date',day,1);
    assert.equal(ui.button('Comprobar agenda').props.disabled,true);
    if(day==='2027-01-09')assert.match(ui.html(),/se repite/);
  }
  ui.set('date','2027-01-06',1);
  for(const max of ['','0','-2','3.1','1e2','501']){
    ui.set('number',max,1);
    assert.equal(ui.button('Comprobar agenda').props.disabled,true);
  }
  ui.set('number','500',1);
  assert.equal(ui.button('Comprobar agenda').props.disabled,false);
  ui.set('select','auto');
  assert.equal(ui.find('date',1),undefined);
  ui.set('select','days');
  assert.equal(ui.find('number',1).props.value,'500');
  await ui.click('Quitar día');
  assert.equal(ui.find('date',1),undefined);
  assert.equal(ui.find('date').props.value,'2027-01-06');
  assert.equal(ui.calls.length,0);
});

for(const menu of [false,true]) test('B6 · carga diaria revisada antes de confirmar '+(menu?'Muérdeme':'VIVO'),async()=>{
  const ui=await chosen({menu});
  await ui.click('Comprobar agenda');
  assert.deepEqual(ui.calls[0].days,dates);
  assert.equal(ui.calls[0].day,dates[0].day);
  assert.equal(ui.calls[0].maximum,8);
  assert.equal(ui.calls[0].expected,undefined);
  const html=ui.html();
  assert.match(html,/Asesor de práctica/);
  assert.match(html,/Previas/);
  assert.match(html,/4 \/ 4/);
  assert.doesNotMatch(html,/internal-id/);
  if(menu){
    assert.equal(ui.find('checkbox'),undefined);
    assert.match(html,/Costo adicional/);
  }
  ui.accept=false;
  await ui.click('Cerrar reparto y publicar');
  assert.equal(ui.calls.length,1);
  ui.accept=true;
  await ui.click('Cerrar reparto y publicar');
  assert.deepEqual(ui.calls[1].expected,loads);
  assert.deepEqual(ui.calls[1].days,dates);
  if(menu)assert.deepEqual(ui.calls[1].expectedBudget,budget);
  assert.match(ui.html(),/Distribución cerrada/);
});

test('B6 · cambios invalidan el reparto anterior y fallos conservan el calendario',async()=>{
  const ui=await chosen();
  for(const [field,value] of [['number','9'],['date','2027-01-10'],['checkbox',true]]){
    await ui.click('Comprobar agenda');
    assert.ok(ui.button('Cerrar reparto y publicar'));
    if(field==='checkbox')ui.find(field).props.onChange({target:{checked:value}});
    else ui.set(field,value);
    assert.equal(ui.button('Cerrar reparto y publicar'),undefined);
    assert.doesNotMatch(ui.html(),/Asesor de práctica/);
    if(field==='date')ui.set(field,'2027-01-09');
  }
  ui.fail=true;
  await ui.click('Comprobar agenda');
  assert.match(ui.html(),/No llegó la confirmación/);
  assert.equal(ui.find('number').props.value,'9');
  ui.fail=false;ui.preview=[];
  await ui.click('Comprobar agenda');
  assert.equal(ui.button('Cerrar reparto y publicar'),undefined);
  ui.preview=loads;
  await ui.click('Comprobar agenda');
  ui.reject=true;
  await ui.click('Cerrar reparto y publicar');
  assert.match(ui.html(),/Cambió el cupo/);
  assert.equal(ui.button('Cerrar reparto y publicar'),undefined);
  assert.equal(ui.find('date',1).props.value,'2027-01-07');
});
