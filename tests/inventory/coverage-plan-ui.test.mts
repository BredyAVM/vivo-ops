import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement,type ComponentType} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {mapInventoryCoveragePlan,inventoryCoveragePriority} from '../../src/lib/inventory/coverage-plan.ts';
const source=readFileSync('src/components/orders/InventoryCoverageNotice.tsx','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const exports:{default?:ComponentType<Record<string,unknown>>}={};
new Function('require','exports',compiled)(createRequire(import.meta.url),exports);
const render=(plan:unknown)=>renderToStaticMarkup(createElement(exports.default!,{plan,unit:'UND'}));
const row={status:'needs_coverage',required_units:70,gaps:[
 {needed_at:'2026-12-11T16:00:00Z',additional_units:50,demand_through_date:200,incoming_through_date:100},
 {needed_at:'2026-12-12T16:00:00Z',additional_units:20,demand_through_date:220,incoming_through_date:100},
]};
test('shows first incremental need and Caracas deadline, with later gaps inside compact detail',()=>{
 const p=mapInventoryCoveragePlan(row);assert.ok(p);const html=render(p);
 assert.match(html,/Por cubrir: 50 UND/);assert.match(html,/Antes del 11/);assert.match(html,/12:00/);
 assert.match(html,/<details/);assert.match(html,/12[^<]*: 20 UND adicionales/);
 assert.match(html,/Total adicional en el horizonte: 70 UND/);assert.match(html,/entradas previstas 100 UND/);
 assert.doesNotMatch(html,/agotado|prohibido|no se puede vender/i);
});
test('covered with incoming is distinguished from physical coverage and late receipts require review',()=>{
 const incoming=mapInventoryCoveragePlan({...row,status:'covered_with_incoming',required_units:0,gaps:[]});
 assert.match(render(incoming),/Cubierto con entradas previstas/);
 assert.match(render(mapInventoryCoveragePlan({...row,status:'covered',required_units:0,gaps:[],overdue_incoming_count:1})),/entrada\(s\) vencida\(s\)/);
 assert.match(render(mapInventoryCoveragePlan({...row,status:'covered',required_units:0,gaps:[]})),/Cubierto con existencia actual/);
});
test('invalid/absent plans never turn into a fabricated covered signal',()=>{
 for(const value of [null,{}, {...row,required_units:NaN}, {...row,gaps:[]}, {...row,gaps:[{...row.gaps[0],needed_at:'invalid'}]}, {...row,status:'covered'}])
  assert.equal(mapInventoryCoveragePlan(value),null);
 assert.match(render(null),/Planificación no disponible/);
});
test('a negative starting balance is disclosed as a balance review, not a new order',()=>{
 const p=mapInventoryCoveragePlan({...row,on_hand_units:-70,gaps:[{...row.gaps[0],additional_units:70,demand_through_date:0,incoming_through_date:0}]});
 const html=render(p);assert.match(html,/Revisar saldo actual: -70 UND/);assert.match(html,/no es un pedido nuevo/);
});
test('cooked coverage shows raw and free prefried separately, with no fake stock or second reservation',()=>{
 const p=mapInventoryCoveragePlan({...row,on_hand_units:61,required_units:24,
  prefried_support:{name:'Mandocas Pre-Fritas',ratio:25,on_hand_services:5,committed_services:1,free_services:4,available_units:100,allocated_units:100},
  gaps:[{...row.gaps[0],additional_units:24,demand_through_date:185,incoming_through_date:0,prefried_through_date:100}]});
 const html=render(p);assert.match(html,/Cobertura para fritos/);assert.match(html,/61 UND crudas/);
 assert.match(html,/4 servicios prefritos libres = 100 UND/);assert.match(html,/5 servicios en existencia − 1 comprometidos/);
 assert.match(html,/Por cubrir: 24 UND/);assert.match(html,/Cobertura prevista con prefritos: 100 UND/);
 assert.match(html,/no un descuento ni una reserva adicional/);assert.match(html,/No cubre ventas en crudo/);
 assert.doesNotMatch(render(mapInventoryCoveragePlan(row)),/Cobertura para fritos/);
});
test('future needs rank above thresholds and expected replenishment is informational, not a shortage',()=>{
 assert.equal(inventoryCoveragePriority(mapInventoryCoveragePlan(row),false),4);
 assert.equal(inventoryCoveragePriority(mapInventoryCoveragePlan({...row,status:'covered_with_incoming',required_units:0,gaps:[]}),false),2);
 assert.equal(inventoryCoveragePriority(mapInventoryCoveragePlan({...row,status:'covered',required_units:0,gaps:[]}),true),1);
 const page=readFileSync('src/app/app/master/ops/inventory/page.tsx','utf8');
 const client=readFileSync('src/app/app/master/ops/inventory/MasterInventoryClient.tsx','utf8');
 assert.match(page,/coveragePlan: mapInventoryCoveragePlan\(item.coverage_plan\)/);
 assert.equal((client.match(/<InventoryCoverageNotice plan=\{item.coveragePlan\}/g)??[]).length,2);
 assert.match(client,/Qué cubrir y para cuándo/);assert.match(client,/No bloquea órdenes/);
 assert.match(client,/setReceiptItemId\(String\(item.id\)\); showView\('supplies'\)/);
});
