import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {compile} from './advisor-play-history-fixture.mjs';
import {compareGroups, decodeEffectiveness,horizons} from '../../src/lib/crm/play-effectiveness.ts';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const report=()=>({brand:'vivo', start:'2027-01-01',asOf:'2027-01-31',
  groups:['control','contact','benefit'].map((kind,i)=>({
    id:String(i),kind,label:'Grupo '+(i+1),assigned:10,clients:['Privado'],
    windows:horizons.map(days=>({days,mature:days===30,orders:5+i,buyers:2+i,repeatBuyers:1,
      managed:i?7:0,redeemed:i===2?1:0,phone:'Privado'}))
  }))});
const {Comparison}=compile('../../src/app/app/master/plays/PlayEffectivenessPanel.tsx',{'./effectiveness-action':{}});
const draw=(data,days=30)=>renderToStaticMarkup(React.createElement(Comparison,{data,days}));
test('30 días completos y todos los asignados. Diferencia en puntos, sin exponer registros',()=>{
  const d=decodeEffectiveness(report());
  assert.ok(d); assert.doesNotMatch(JSON.stringify(d),/Privado/);
  const result=compareGroups(d,30);
  assert.equal(result[0].rate,20);
  assert.equal(result[2].delta,20);
  const html=draw(d);
  assert.match(html,/20,0 puntos porcentuales/);
  assert.match(html,/Atención habitual/);
  assert.ok(!draw(d,60).includes('puntos porcentuales'));
  assert.match(draw(d,180),/Datos parciales/);
});
test('Sin control o sin conciliación no hay comparación inventada',()=>{
  const d=report();
  d.groups[0].windows[0].repeatBuyers=d.groups[0].windows[0].buyers=d.groups[0].windows[0].orders=null;
  const data=decodeEffectiveness(d);
  assert.equal(compareGroups(data,30)[2].delta,null);
  assert.doesNotMatch(draw(data),/puntos porcentuales/);
  d.groups.shift();
  assert.match(draw(decodeEffectiveness(d)),/Sin un grupo de control comparable/);
  d.groups.length=1;
  d.groups[0].assigned=0;
  d.groups[0].windows.forEach(w=>{w.repeatBuyers=w.buyers=w.orders=w.managed=w.redeemed=0;});
  assert.equal(compareGroups(decodeEffectiveness(d),30)[0].rate,null);
});
test('Rechaza fechas prematuras, ventanas ausentes, contadores imposibles e identificadores repetidos',()=>{
  for (const change of [r=>r.groups[0].windows[0].repeatBuyers=3,r=>r.asOf='2027-01-30',r=>r.groups[2].windows.pop(),r=>r.groups[0].windows[1].buyers=11,
    r=>r.groups[0].windows[1].orders=-1,r=>r.groups[1].id='0',r=>r.brand='otra']){
    const d=report();change(d);assert.equal(decodeEffectiveness(d),null);
  }
});
test('El servidor exige sesión Admin y distingue selector de tanda de selector de Jugada',async()=>{
  const env={VIVO_B6_EFFECTIVENESS:'0',VIVO_PLAY_GROUPS:'1'};
  const calls=[]; let granted=false; let value=report();
  const source=readFileSync(new URL('../../src/app/app/master/plays/effectiveness-action.ts',import.meta.url),'utf8');
  const exports={};
  runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    {exports,process:{env},require:id=>id==='@/lib/auth'?{requireAdminContext:async()=>{
      if(!granted)throw Error('Admin');
      return {supabase:{rpc:async(name,args)=>{calls.push([name,args]);return {data:value};}}};
    }}:{decodeEffectiveness}});
  const read=exports.readEffectiveness;
  assert.equal((await read({play:1})).ok,false);
  env.VIVO_B6_EFFECTIVENESS='1';
  await assert.rejects(read({play:1}),/Admin/);
  granted=true;
  assert.equal((await read({play:2,draft:'x'})).ok,false);
  assert.equal(calls.length,0);
  assert.ok((await read({play:1})).ok);
  assert.equal(calls[0][1].p_play_id,1);
  value=null;
  const draft='aaaaaaaa-1111-4222-8333-444444444444';
  assert.match((await read({draft,version:3})).message,/cerrada/);
  assert.equal(calls[1][1].p_version,3);
});
