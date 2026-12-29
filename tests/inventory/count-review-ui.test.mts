import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement,type ComponentType,type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import * as display from '../../src/app/app/inventory/display.ts';
import * as presentation from '../../src/app/app/inventory/count-presentation.ts';
import {parseDecimalInput} from '../../src/lib/number-input.ts';
const source=readFileSync(new URL('../../src/app/app/inventory/counts/[countId]/InventoryCountDetailClient.tsx',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nativeRequire=createRequire(import.meta.url);
const attributionSource=readFileSync(new URL('../../src/app/app/inventory/InventoryRecountAttribution.tsx',import.meta.url),'utf8');
const attributionExports:{default?:ComponentType<Record<string,unknown>>}={};
new Function('require','exports',ts.transpileModule(attributionSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText)(nativeRequire,attributionExports);
const exports:{default?:ComponentType<Record<string,unknown>>}={};
new Function('require','exports',compiled)((name:string)=>{
 if(name==='react'||name==='react/jsx-runtime')return nativeRequire(name);
 if(name==='@/components/navigation/ContextLink')return {default:({href,children}:{href:string,children:ReactNode})=>createElement('a',{href},children)};
 if(name==='@/components/navigation/useWorkspaceRouter')return {useWorkspaceRouter:()=>({})};
 if(name==='@/lib/number-input')return {parseDecimalInput};
 if(name==='../../actions')return {};
 if(name==='../../display')return display;
 if(name==='../../count-presentation')return presentation;
 if(name==='../../InventoryRecountAttribution')return attributionExports;
 throw Error('Unexpected dependency '+name);
},exports);
const count={id:562,countKind:'recount',status:'submitted',responsibleRole:'kitchen',parentCountId:561,
 notes:null,createdAt:'2026-12-08T19:30:00Z',submittedAt:'2026-12-08T19:35:00Z',reviewedAt:null,shiftBusinessDate:null};
const line={id:1,inventoryItemId:1,itemName:'Mini Tequeños Crudos',unitName:'UND',inventoryGroup:'raw',countLocationCode:null,
 expectedQuantityUnits:400,originalExpectedQuantityUnits:400,firstCountedQuantityUnits:200,currentStockUnits:400,
 countedQuantityUnits:200,differenceQuantityUnits:-200,lineStatus:'submitted',note:null};
const render=(overrides:Record<string,unknown>={})=>renderToStaticMarkup(createElement(exports.default!,{
 count,lines:[line],childrenCounts:[],isAdmin:false,canReview:true,returnHref:'/app/master/ops/inventory?view=counts',...overrides}));
test('only a submitted leaf outside opening offers void with mandatory reason',()=>{
 assert.match(render(),/Anular sin aplicar/);assert.match(render(),/motivo obligatorio/);
 assert.match(render({isAdmin:true}),/Anular sin aplicar/);
 for(const override of [{canReview:false},{count:{...count,status:'accepted'}},{count:{...count,status:'cancelled'}},
  {count:{...count,countKind:'opening'}},{childrenCounts:[{id:568,status:'submitted'}]}])
  assert.doesNotMatch(render(override),/Anular sin aplicar/);
});
test('review shows original reference, first report, recount and original difference together',()=>{
 const html=render();const text=html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
 for(const label of ['Referencia original','Primer conteo','Reconteo','Diferencia original','400 UND','-200 UND','Presentar o recontar no cambia las existencias'])assert.ok(text.includes(label),label);
 assert.match(text,/Recontar 0 y aprobar los demás/);
});
test('legitimate later movements are distinguished from the original discrepancy',()=>{
 const text=render({lines:[{...line,expectedQuantityUnits:380,currentStockUnits:370,countedQuantityUnits:180,differenceQuantityUnits:-200}]}).replace(/<[^>]*>/g,' ');
 assert.match(text,/Esperado al contar: 380/);assert.match(text,/-220 UND/);assert.match(text,/Con movimientos: -200/);
});
test('open physical capture remains blind, including the previous report',()=>{
 const html=render({count:{...count,status:'open'},isAdmin:true});
 assert.match(html,/Conteo ciego/);assert.doesNotMatch(html,/400 UND|-200 UND|Saldo vigente: 400/);
 assert.equal((html.match(/Oculto/g)||[]).length,2);
});
test('kitchen and opening messaging no longer claim stock changed on submission',()=>{
 const kitchen=readFileSync(new URL('../../src/app/app/kitchen/inventory/counts/KitchenInventoryCountClient.tsx',import.meta.url),'utf8');
 const opening=readFileSync(new URL('../../src/app/app/inventory/opening/InventoryOpeningClient.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(kitchen,/existencia ya quedó ajustada|quedó aplicado/);
 assert.match(kitchen,/Máster apruebe cada ítem/);
 assert.doesNotMatch(opening,/Al presentar, el saldo pasa/);
});

test('detail separates automatic request, actual counter and manual child requester',()=>{
 const automatic=presentation.inventoryRecountAttribution({count_kind:'recount',notes:'Segunda verificación ciega automática de bebidas con diferencias.',requested_by:{full_name:'Anyeli'},submitted_by:{full_name:'Anyeli'},submitted_at:'2026-12-11T18:29:00Z'});
 const manual=presentation.inventoryRecountAttribution({count_kind:'recount',notes:null,requested_by:{full_name:'Jacqueline'},submitted_by:{full_name:'Anyeli'},submitted_at:'2026-12-11T18:32:00Z'});
 const text=render({count:{...count,recountAttribution:automatic},lines:[{...line,countedByName:'Anyeli'}],childrenCounts:[{id:593,status:'submitted',recountAttribution:manual}]}).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
 assert.match(text,/Solicitado automáticamente por el sistema/);
 assert.match(text,/Solicitado por: Jacqueline/);
 assert.match(text,/Reconteo realizado por: Anyeli/);
 assert.match(text,/Contó: Anyeli/);
 assert.doesNotMatch(text,/Solicitado por: Anyeli/);
});
