// Local, isolated browser fixture. Never connects to Supabase or creates orders.
// Usage: $env:CATALOG_BROWSER_PACKAGES='<directory containing playwright>'; node --experimental-strip-types tests/brands/unified-catalog-browser.mjs
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import ts from 'typescript';

const root = process.cwd();
const require = createRequire(import.meta.url);
const { chromium } = process.env.CATALOG_BROWSER_PACKAGES
  ? createRequire(join(process.env.CATALOG_BROWSER_PACKAGES, 'fixture.cjs'))('playwright')
  : require('playwright');
const modules = [], ids = new Map();
const virtual = {
  '@fixture/actions': `const {approvedMenu}=require('@data'); const {quoteMenuOrder}=require('@/lib/brands/order-menu');
    const graph={salesEnabled:${process.env.MUERDEME_OPEN_FIXTURE === '1'},entries:approvedMenu.map((e,i)=>({...e,revision:1,updatedAt:'2026-12-02T12:00:00Z',productId:e.document.kind==='extra'?null:500+i}))};
    exports.searchMuerdemeOrderMenu=async()=>{window.fixtureReads.push('index');return {salesEnabled:graph.salesEnabled,page:1,hasNext:false,rows:graph.entries.filter(e=>e.document.kind!=='extra').map(e=>({entryId:e.entryId,productId:e.productId,name:e.document.name,kind:e.document.kind,fromUsd:Math.min(...e.document.variants.map(v=>v.priceUsd))}))}};
    exports.loadMuerdemeOrderMenu=async(id)=>{window.fixtureReads.push('graph:'+id);return graph};
    exports.quoteMuerdemeOrderProduct=async(selection)=>quoteMenuOrder(graph,selection);
    exports.loadMuerdemeTastingBalances=async()=>[{advisorId:'00000000-0000-4000-8000-000000000002',name:'Asesor de prueba',limit:5,reserved:0,used:0,available:5,history:[]}];
    exports.previewMuerdemePreparation=async()=>{throw Error('Not part of this isolated fixture')};`,
  '@fixture/dynamic': `const React=require('react');module.exports=function dynamic(loader){const Lazy=React.lazy(()=>loader().then(m=>({default:m.default??m})));return function Deferred(props){return React.createElement(React.Suspense,{fallback:React.createElement('p',{},'Cargando…')},React.createElement(Lazy,props))}};`,
  '@fixture/main': `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import Catalog from '@/components/orders/OrderProductCatalog';
    import Dialog from '@/components/orders/ProductConfigurationDialog';
    import {catalogSearchText} from '@/lib/orders/catalog-families';
    window.fixtureReads=[];
    const products=[{id:1,name:'Single Pack (6 UND)',price:'US$ 4.00',family:'packs'},{id:2,name:'Malta 250 ml',price:'US$ 1.00',family:'beverages'},{id:3,name:'Salsa tártara 5 oz',price:'US$ 1.00',family:'sauces'},{id:4,name:'Delivery 1',price:'US$ 2.00',family:'delivery'}];
    function App(){const[query,setQuery]=useState(''),[cart,setCart]=useState([]),[pack,setPack]=useState(false),[edit,setEdit]=useState(null);
      return <main className="mx-auto max-w-3xl space-y-4 p-4"><h1 className="text-xl font-semibold">Pedido · catálogo unificado</h1>
        <Catalog query={query} onQueryChange={setQuery} choices={products.filter(p=>catalogSearchText(p.name).includes(catalogSearchText(query)))}
          edit={edit} onEditDone={()=>setEdit(null)} onSelect={id=>{const p=products.find(p=>p.id===id);if(id===1)setPack(true);else setCart(c=>[...c,{title:p.name,unitUsd:Number(p.price.split(' ')[1])}])}}
          onAdd={(q)=>setCart(c=>edit?c.map((row,i)=>i===Number(edit.key)?q:row):[...c,q])}/>
        {pack?<Dialog title="Single Pack (6 UND)" onClose={()=>setPack(false)}><label>Mini tequeños<input aria-label="Unidades de mini tequeños" type="number" defaultValue="6" className="rounded-xl border bg-black p-2"/></label><button type="button" onClick={()=>setPack(false)}>Cancelar</button></Dialog>:null}
        <section aria-label="Pedido agregado" className="space-y-2">{cart.map((q,i)=><div key={i} className="rounded-xl border border-[#303044] p-3"><strong>{q.title} · US$ {q.unitUsd.toFixed(2)}</strong>{q.selection?<button type="button" className="ml-3 min-h-11" onClick={()=>setEdit({key:String(i),quote:q})}>Editar</button>:null}<ul>{q.detailLines?.map((l,j)=><li key={j}>{l}</li>)}</ul></div>)}</section>
      </main>};createRoot(document.getElementById('root')).render(<App/>);`,
};
function locate(name, parent) {
  if (name === 'next/dynamic') return '@fixture/dynamic';
  if (name === '@/lib/brands/order-menu-actions' || name === '@/lib/brands/inventory-menu-actions') return '@fixture/actions';
  if (name === '@data') return resolve('scripts/data/muerdeme-menu-20261202.ts');
  if (name.startsWith('@fixture/')) return name;
  if (name.startsWith('@/') || name.startsWith('.')) {
    const base = name.startsWith('@/') ? resolve('src', name.slice(2)) : resolve(dirname(parent), name);
    for (const ext of ['', '.ts', '.tsx', '.js']) if (existsSync(base + ext)) return base + ext;
    throw Error('Missing fixture module '+base);
  }
  return createRequire(parent.startsWith('@') ? import.meta.url : parent).resolve(name);
}
function bundle(file) {
  if (ids.has(file)) return ids.get(file);
  const id = modules.length; ids.set(file,id); modules.push(null);
  let code = virtual[file] ?? readFileSync(file,'utf8');
  if (file.startsWith('@fixture') || /\.tsx?$/.test(file)) code = ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true,target:ts.ScriptTarget.ES2020},fileName:file+'.tsx'}).outputText;
  code=code.replace(/process\.env\.NODE_ENV/g,'"production"');
  // React CJS has conditional dev imports: bundling only the production branch avoids Node-only debugging helpers.
  if (file.endsWith('index.js') || file.endsWith('client.js') || file.endsWith('jsx-runtime.js')) code=code.replace(/if \("production" === 'production'\) \{([\s\S]*?)\} else \{[\s\S]*?\}/g,'$1');
  const mapping={};
  for(const match of code.matchAll(/require\(["']([^"']+)["']\)/g)) mapping[match[1]]=bundle(locate(match[1],file));
  modules[id]=`function(module,exports,load){const require=name=>load(${JSON.stringify(mapping)}[name]);\n${code}\n}`;
  return id;
}
const entry=bundle('@fixture/main');
const script=`const modules=[${modules.join(',')}],cache={};function load(id){if(cache[id])return cache[id].exports;const m=cache[id]={exports:{}};modules[id](m,m.exports,load);return m.exports}load(${entry});`;
const css=readdirSync('.next/static/chunks').filter(f=>f.endsWith('.css')).map(f=>readFileSync(join('.next/static/chunks',f),'utf8')).join('\n');
const server=createServer((req,res)=>{if(req.url==='/fixture.js'){res.setHeader('Content-Type','application/javascript; charset=utf-8');res.end(script);}else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nbody{background:#09090c;color:#f5f7fb;font-family:Arial,sans-serif}</style><div id="root"></div><script src="/fixture.js"></script></html>`);}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:'msedge'});
const output=resolve('outputs/catalog-unified-20261202');mkdirSync(output,{recursive:true});
try {
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('button',{name:'Hamburguesas',exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.fixtureReads),[]);
    await page.getByRole('button',{name:'Hamburguesas',exact:true}).click();
    await page.getByRole('button',{name:/Muérdeme.*Desde/}).waitFor({timeout:5000}).catch(async error=>{console.log({errors,body:await page.locator('body').innerText(),reads:await page.evaluate(()=>window.fixtureReads)});throw error;});
    await page.screenshot({path:join(output,`catalog-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:/Muérdeme.*Desde/}).click();
    const dialog=page.getByRole('dialog',{name:'Configurar Muérdeme',exact:true});await dialog.waitFor();
    assert.ok(await dialog.getByText('USD 5,99',{exact:true}).isVisible());
    await dialog.getByLabel('Añadir papas',{exact:false}).check();
    await dialog.getByRole('combobox',{name:/Cantidad de Extra de tocineta/}).selectOption('1');
    assert.ok(await dialog.getByText('USD 7,99',{exact:true}).isVisible());
    await page.screenshot({path:join(output,`burger-${width}.png`),fullPage:true});
    const bounds=await dialog.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width+1);
    await dialog.getByRole('button',{name:'Añadir al pedido',exact:true}).click();await dialog.waitFor({state:'hidden'});
    assert.ok(await page.getByRole('region',{name:'Pedido agregado'}).getByText(/US\$ 7.99/).isVisible());
    await page.getByRole('button',{name:'Otros',exact:true}).click();
    await page.getByRole('button',{name:/Papas fritas.*US\$ 2.00/}).click();
    await page.getByRole('dialog').getByRole('button',{name:'Añadir al pedido',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.ok(await page.getByRole('region',{name:'Pedido agregado'}).getByText(/US\$ 2.00/).isVisible());
    await page.getByRole('button',{name:'Bebidas',exact:true}).click();
    await page.getByRole('button',{name:/Malta 250 ml/}).click();
    await page.getByRole('button',{name:'Packs y combos',exact:true}).click();
    await page.getByRole('button',{name:/Single Pack/}).click();
    await page.getByRole('dialog',{name:/Single Pack/}).waitFor();
    await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
    const cart=await page.getByRole('region',{name:'Pedido agregado'}).innerText();assert.ok(!cart.includes('Single Pack'));assert.ok(cart.includes('Malta'));
    await page.getByRole('button',{name:'Editar',exact:true}).first().click();
    await dialog.waitFor();assert.ok(await dialog.getByLabel('Añadir papas',{exact:false}).isChecked());
    await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.equal(await page.getByRole('region',{name:'Pedido agregado'}).innerText(),cart);
    await page.getByRole('button',{name:'Hamburguesas',exact:true}).click();
    await page.getByRole('button',{name:/Muérdeme.*Desde/}).click();await dialog.waitFor();
    await dialog.getByRole('button',{name:'Degustaciones · ver cupos',exact:true}).click();
    await dialog.getByLabel('Aplicar obsequio · incluye hamburguesa y papas',{exact:true}).check();
    assert.ok(await dialog.getByText('USD 0,00',{exact:true}).isVisible());
    assert.ok(await dialog.getByLabel(/Papas incluidas en el obsequio/).isDisabled());
    await dialog.getByRole('combobox',{name:'Presentación',exact:true}).selectOption('double');
    assert.ok(await dialog.getByText('USD 0,00',{exact:true}).isVisible());
    await dialog.getByRole('combobox',{name:/Cantidad de Extra de tocineta/}).selectOption('1');
    assert.ok(await dialog.getByText('USD 1,00',{exact:true}).isVisible());
    await page.screenshot({path:join(output,`tasting-${width}.png`),fullPage:true});
    await dialog.getByRole('button',{name:'Añadir al pedido',exact:true}).click();await dialog.waitFor({state:'hidden'});
    const gifts=await page.getByRole('region',{name:'Pedido agregado'}).innerText();
    assert.ok(gifts.includes('Degustación'));assert.ok(gifts.includes('US$ 1.00'));assert.ok(gifts.includes('US$ 7.99'));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);console.log(`PASS ${width}px: catalog, paid burger, standalone fries, drink, cancel/edit, five tasting allowances, free simple/double+fries, paid extra, no overflow/errors`);
    await page.close();
  }
} finally {await browser.close();server.close();}
