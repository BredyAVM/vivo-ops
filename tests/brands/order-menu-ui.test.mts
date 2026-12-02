import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { orderMenuGraph, ids } from './order-menu-fixtures.ts';
import { defaultMenuOrderSelection } from '../../src/lib/brands/order-menu.ts';
import { approvedMenu, approvedMenuIds } from '../../scripts/data/muerdeme-menu-20261202.ts';
const stub='data:text/javascript,export async function loadMuerdemeOrderMenu(){};export async function loadMuerdemeTastingBalances(){return []};export async function quoteMuerdemeOrderProduct(){};export async function searchMuerdemeOrderMenu(){};';
Reflect.get(nodeModule,'registerHooks')({resolve(s,c,next){
 if(s==='next/dynamic')return{url:'data:text/javascript,export default function dynamic(){return function Deferred(){return null;}}',shortCircuit:true};
 if(s==='@/lib/brands/order-menu-actions')return{url:stub,shortCircuit:true};
 if(s==='./ProductConfigurationDialog')return next(new URL('../../src/components/orders/ProductConfigurationDialog.tsx',import.meta.url).href,c);
 if(s==='@/lib/orders/catalog-families')return next(new URL('../../src/lib/orders/catalog-families.ts',import.meta.url).href,c);
 if(s.startsWith('@/lib/brands/'))return next(new URL('../../src/lib/brands/'+s.split('/').at(-1)+'.ts',import.meta.url).href,c);
 return next(s,c);
},load(url,c,next){
 if(/\/(MuerdemeOrderPicker|ProductConfigurationDialog|OrderProductCatalog)\.tsx$/.test(url))return{format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(fileURLToPath(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText};
 return next(url,c);
}});
const {MuerdemeProductConfigurator:Configurator}=await import('../../src/components/orders/MuerdemeOrderPicker.tsx');
const {default:Picker}=await import('../../src/components/orders/OrderProductCatalog.tsx');
const graph=orderMenuGraph();

test('approved burger UI shows only simple/double plus optional 120 g fries at USD 1, initially unchecked',()=>{
 const approved={salesEnabled:false,entries:approvedMenu.map((e,i)=>({...e,revision:1,updatedAt:'2026-12-02T12:00:00Z',productId:e.document.kind==='extra'?null:500+i}))};
 const entry=approved.entries.find(e=>e.entryId===approvedMenuIds.muerdeme)!;
 const html=renderToStaticMarkup(createElement(Configurator,{graph:approved,initial:defaultMenuOrderSelection(entry),onCancel:()=>{},onConfirm:()=>{}}));
 assert.ok(html.includes('Añadir papas')); assert.ok(html.includes('120 g')); assert.ok(html.includes('+USD 1,00'));
 assert.match(html,/<option value="single" selected="">/); assert.match(html,/<option value="double">/);
 assert.doesNotMatch(html,/<option value="(?:single|double)_fries">/);
 assert.match(html,/<input type="checkbox"[^>]*\/><span>Añadir papas/);
 assert.doesNotMatch(html,/<input[^>]*checked=""[^>]*\/><span>Añadir papas/);
});
test('unified catalog starts with one search and families, without automatic data or a brand switch',()=>{
 const html=renderToStaticMarkup(createElement(Picker,{onAdd:()=>{},choices:[],query:'',onQueryChange:()=>{},onSelect:()=>{}}));
 for(const label of ['Buscar productos','Hamburguesas','Fritos','Packs y combos','Prefritos','Bebidas','Salsas','Delivery','Otros']) assert.ok(html.includes(label));
 assert.doesNotMatch(html,/>Crudos<|>Papas<|>Obsequios<|Fritos y packs/);
 assert.equal((html.match(/<input/g)||[]).length,1);
 assert.doesNotMatch(html,/Consultar menú|Muérdeme · menú|Desde USD|Administrar catálogo/);
});
test('burger configuration displays included ingredients, forbidden removals and extra quantities with USD labels',()=>{
 const entry=graph.entries.find(e=>e.entryId===ids.burger)!;
 const html=renderToStaticMarkup(createElement(Configurator,{graph,initial:defaultMenuOrderSelection(entry),onCancel:()=>{},onConfirm:()=>{}}));
 for(const text of ['Incluye','desmarca para retirar','Extras · USD','USD 0,75','USD 5,00','Añadir al pedido'])assert.ok(html.includes(text));
 assert.match(html,/<input[^>]*disabled=""[^>]*checked=""/);assert.ok(html.includes('Cantidad de Ensayo Tocineta'));
});
test('combo config gives each burger its own choices and keeps base-price total compact',()=>{
 const entry=graph.entries.find(e=>e.entryId===ids.combo)!;const selection=defaultMenuOrderSelection(entry);selection.slots[0].removed=['sauce'];
 const html=renderToStaticMarkup(createElement(Configurator,{graph,initial:selection,onCancel:()=>{},onConfirm:()=>{}}));
 for(const text of ['Hamburguesas 1','Hamburguesas 2','Elegir hamburguesas 1','Elegir hamburguesas 2','Papas 1','Papas 2','Bebida 1','USD 15,00'])assert.ok(html.includes(text));
 assert.ok(html.includes('1 retiro(s)'));assert.doesNotMatch(html,/@muerdeme|text-3xl|text-4xl/);
});

test('changed combo groups do not crash and require an explicit reset; current price is disclosed before confirming',()=>{
 const changed=structuredClone(graph),entry=changed.entries.find(e=>e.entryId===ids.combo)!;
 const previous=defaultMenuOrderSelection(entry);
 entry.document.comboGroups[0].quantity=3;
 const html=renderToStaticMarkup(createElement(Configurator,{graph:changed,initial:previous,onCancel:()=>{},onConfirm:()=>{}}));
 assert.ok(html.includes('falta revisar'));assert.ok(html.includes('Elegir de nuevo'));assert.ok(html.includes('restablece las opciones'));
 const b=graph.entries.find(e=>e.entryId===ids.burger)!;
 const q={version:1,brand:'muerdeme',productId:b.productId!,title:'Anterior',unitUsd:4,selection:defaultMenuOrderSelection(b),revisions:{[b.entryId]:0},detailLines:[]} as const;
 const priceHtml=renderToStaticMarkup(createElement(Configurator,{graph,initial:q.selection,previousQuote:q,onCancel:()=>{},onConfirm:()=>{}}));
 assert.ok(priceHtml.includes('Precio anterior: USD 4,00'));assert.ok(priceHtml.includes('actual: USD 5,00'));assert.ok(priceHtml.includes('cancelar conserva'));
});
