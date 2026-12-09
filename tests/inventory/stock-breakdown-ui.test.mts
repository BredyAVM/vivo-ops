import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement,type ComponentType} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
const source=readFileSync('src/components/orders/InventoryStockBreakdown.tsx','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const exports:{default?:ComponentType<Record<string,unknown>>}={};
new Function('require','exports',compiled)(createRequire(import.meta.url),exports);
const render=(props:Record<string,unknown>)=>renderToStaticMarkup(createElement(exports.default!,props));

test('master sees 11 existing, 3 committed and 8 free services together, never an unexplained 8',()=>{
 const html=render({stock:11,committed:3,free:8,unit:'servicios'});
 assert.match(html,/Existencia[\s\S]*11 servicios/);
 assert.match(html,/Comprometidos[\s\S]*3 servicios/);
 assert.match(html,/Libres[\s\S]*8 servicios/);
 assert.match(html,/Próximos 10 días/);assert.match(html,/Sin sumar reposiciones/);
});
test('negative physical balance is preserved and unknown availability is not invented',()=>{
 const html=render({stock:-2,committed:3,free:null,unit:'UND'});
 assert.match(html,/-2 UND/);assert.match(html,/text-red-300/);assert.match(html,/—/);
 assert.doesNotMatch(html,/NaN/);
 assert.match(render({stock:2.5,committed:1,free:1.5,unit:'servicios'}),/1,5 servicios/);
});
test('master attention and general stock headers use explicit units, horizon and separate replenishment',()=>{
 const master=readFileSync('src/app/app/master/ops/inventory/MasterInventoryClient.tsx','utf8');
 const general=readFileSync('src/app/app/inventory/InventoryGeneralOverviewClient.tsx','utf8');
 assert.match(master,/<InventoryStockBreakdown stock=\{item.currentStockUnits\} committed=\{item.commitmentUnits\} free=\{item.availableWithoutIncomingUnits\} unit=\{item.unitName\}/);
 assert.match(master,/Comprometidos · 10 días/);assert.match(master,/Libres · sin reposición/);
 assert.match(general,/Comprometidos · \{workspace.horizon_days\} días/);
 assert.match(general,/Libres · sin reposición/);assert.doesNotMatch(general,/Libre hoy/);
});
