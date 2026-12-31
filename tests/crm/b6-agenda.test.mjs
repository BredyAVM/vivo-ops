import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import * as navigation from '../../src/lib/daily-tasks/navigation.ts';
import * as advisorNavigation from '../../src/lib/advisor-navigation.ts';

function component(file, deps){
  const exports={};
  const code=ts.transpileModule(readFileSync(new URL('../../src/app/app/advisor/'+file,import.meta.url),'utf8'),{
    fileName:file,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText;
  runInNewContext(code,{exports,require:id=>({react:React,'react/jsx-runtime':jsx,...deps})[id]});
  return exports;
}
test('B6 · Ver Metas sigue el permiso de navegación del asesor sin otra consulta',()=>{
  const context=component('GoalsVisibility.ts',{});
  const Agenda=component('tasks/Agenda.tsx',{
    '@/lib/daily-tasks/navigation':navigation,'@/lib/advisor-navigation':advisorNavigation,
    '../GoalsVisibility':context,'next/link':{default:({href,children})=>React.createElement('a',{href},children)},'next/navigation':{useRouter:()=>({})}
  }).default;
  const day='2027-01-02',data={today:day,from:day,until:day,view:'today',tasks:[],advisors:[]};
  const view=value=>renderToStaticMarkup(React.createElement(context.GoalsVisibility.Provider,{value},React.createElement(Agenda,{data})));
  assert.match(view(true),/href="\/app\/advisor\/commissions\?returnTo=%2Fapp%2Fadvisor%2Ftasks%3Fview%3Dtoday"[^>]*>Ver Metas/);
  assert.doesNotMatch(view(false),/Ver Metas|advisor\/commissions/);
  assert.match(view(false),/Sin tareas activas/);
});
