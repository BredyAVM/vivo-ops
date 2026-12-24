import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement,type ComponentType} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {mapAutomaticPrefriedUses} from '../../src/lib/inventory/automatic-prefried.ts';
const source=readFileSync('src/components/orders/AutomaticPrefriedNotice.tsx','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nativeRequire=createRequire(import.meta.url);
const exports:{default?:ComponentType<Record<string,unknown>>}={};
new Function('require','exports',compiled)(nativeRequire,exports);
const row={raw_inventory_item_id:19,prefried_inventory_item_id:17,prefried_name:'Bombys Pre-Fritos',raw_quantity_units:12,prefried_quantity_units:0.48};
const rows=mapAutomaticPrefriedUses([row]);
const render=(props:Record<string,unknown>)=>renderToStaticMarkup(createElement(exports.default!,props));
test('master sees estimate in units and services before consumption, not an approval requirement',()=>{
 const html=render({preview:rows});
 assert.match(html,/Esta orden necesitaría prefritos/);assert.match(html,/12 UND/);assert.match(html,/0,48/);
 assert.match(html,/no una reserva/);assert.match(html,/No requiere seleccionar una ruta/);
 assert.doesNotMatch(html,/ya descontados/);
});
test('master distinguishes a kitchen reservation from an estimate or a deduction',()=>{
 const html=render({preview:mapAutomaticPrefriedUses([{...row,kitchen_assigned:true}])});
 assert.match(html,/Reservados en cocina/);assert.match(html,/12 UND/);
 assert.doesNotMatch(html,/no una reserva|ya descontados/);
});
test('master sees actual historical consumption separately after counts and delivery',()=>{
 const html=render({used:rows});
 assert.match(html,/Prefritos ya descontados/);assert.match(html,/No vuelve a descontarse al entregar/);
 assert.doesNotMatch(html,/necesitaría/);
});
test('remaining amendment and already consumed units can coexist without hiding either',()=>{
 const html=render({preview:rows,used:rows});
 assert.match(html,/necesitaría/);assert.match(html,/ya descontados/);
 assert.equal(render({}), '');
});
test('invalid or absent payloads cannot render NaN/negative stock as a substitution',()=>{
 assert.deepEqual(mapAutomaticPrefriedUses(null),[]);
 assert.deepEqual(mapAutomaticPrefriedUses([{},null,{...row,prefried_quantity_units:-1}]),[]);
 assert.equal(rows[0].units,12);
 const action=readFileSync('src/app/app/master/ops/actions.ts','utf8');
 const workspace=readFileSync('src/components/orders/OrdersWorkspaceClient.tsx','utf8');
 assert.match(action,/mapAutomaticPrefriedUses\(preview.automatic_prefried_preview\)/);
 assert.match(workspace,/<AutomaticPrefriedNotice preview=\{inventory.automaticPrefriedPreview\}/);
});
