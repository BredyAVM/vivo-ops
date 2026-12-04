// Isolated visual/interaction fixture: real page and editor, synthetic contact only.
// No Supabase connection and no real customer edits.
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const { chromium } = process.env.CLIENT_CONTACT_BROWSER_PACKAGES
  ? createRequire(join(process.env.CLIENT_CONTACT_BROWSER_PACKAGES, 'fixture.cjs'))('playwright') : require('playwright');
const modules = [], ids = new Map();
const virtual = {
  '@fixture/contact': `exports.contact={id:7,full_name:'Ana María de la Prueba de Contacto',phone:'+584140000007',notes:'Contacto de prueba aislada',updated_at:'2026-12-04T10:00:00Z',client_type:'assigned',is_active:true};`,
  '@fixture/data': `const {contact}=require('@fixture/contact');exports.loadMasterClientDirectory=async()=>({client:contact,clients:[contact,{id:8,full_name:'Ana de otra ficha',phone:'+584140000008'}]});`,
  '@fixture/actions': `const {contact}=require('@fixture/contact');const {normalizeClientContact}=require('@/lib/clients/contact-edit');
    exports.saveMasterClientContactAction=async(input)=>{window.fixtureCalls.push(input);await new Promise(r=>setTimeout(r,150));
      if(input.phone.includes('999'))return{ok:false,message:'El teléfono ya pertenece a otro cliente. Revisa la ficha existente antes de guardar.'};
      const next=normalizeClientContact(input);return{ok:true,client:{...contact,full_name:next.fullName,phone:next.phone,notes:next.notes,updated_at:'2026-12-04T11:00:00Z'}}};`,
  '@fixture/auth': `exports.getAuthContext=async()=>({roles:['master']});exports.isMasterOrAdminRole=()=>true;exports.resolveHomePath=()=>'/app/master/ops';`,
  '@fixture/link': `const React=require('react');module.exports=function({prefetch,children,...props}){return React.createElement('a',props,children)};`,
  '@fixture/back': `const React=require('react');exports.__esModule=true;exports.default=function({fallbackHref,children,...props}){return React.createElement('a',{...props,href:'/app/master/ops?focusDate=2026-12-03'},children)};exports.ReturnContextField=function(){return React.createElement('input',{type:'hidden',name:'returnTo',value:'/app/master/ops?focusDate=2026-12-03'})};`,
  '@fixture/navigation': `exports.redirect=function(){throw Error('Unexpected redirect')};`,
  '@fixture/main': `import React from 'react';import {createRoot} from 'react-dom/client';import Page from '@/app/app/master/ops/clients/page';
    window.fixtureCalls=[];Page({searchParams:Promise.resolve({q:'Ana',client:'7',returnTo:'/app/master/ops?focusDate=2026-12-03'})}).then(tree=>createRoot(document.getElementById('root')).render(tree));`,
};
function locate(name, parent) {
  const mocks = { '@/lib/auth':'@fixture/auth', '@/components/navigation/ContextLink':'@fixture/link', '@/components/navigation/BackLink':'@fixture/back',
    'next/navigation':'@fixture/navigation', './data':'@fixture/data', './actions':'@fixture/actions' };
  if (mocks[name]) return mocks[name];
  if (name.startsWith('@fixture/')) return name;
  if (name.startsWith('@/') || name.startsWith('.')) {
    const base = name.startsWith('@/') ? resolve('src', name.slice(2)) : resolve(dirname(parent), name);
    for (const ext of ['', '.ts', '.tsx', '.js']) if (existsSync(base + ext)) return base + ext;
    throw Error('Missing fixture module ' + base);
  }
  return createRequire(parent.startsWith('@') ? import.meta.url : parent).resolve(name);
}
function bundle(file) {
  if (ids.has(file)) return ids.get(file);
  const id = modules.length; ids.set(file, id); modules.push(null);
  let code = virtual[file] ?? readFileSync(file, 'utf8');
  if (file.startsWith('@fixture') || /\.tsx?$/.test(file)) code = ts.transpileModule(code, { compilerOptions: { module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true,target:ts.ScriptTarget.ES2020 },fileName:file+'.tsx' }).outputText;
  code = code.replace(/process\.env\.NODE_ENV/g, '"production"');
  if (file.endsWith('index.js') || file.endsWith('client.js') || file.endsWith('jsx-runtime.js')) code = code.replace(/if \("production" === 'production'\) \{([\s\S]*?)\} else \{[\s\S]*?\}/g, '$1');
  const map = {}; for (const m of code.matchAll(/require\(["']([^"']+)["']\)/g)) map[m[1]] = bundle(locate(m[1], file));
  modules[id] = `function(module,exports,load){const require=name=>load(${JSON.stringify(map)}[name]);\n${code}\n}`; return id;
}
const entry = bundle('@fixture/main');
const script = `const modules=[${modules.join(',')}],cache={};function load(id){if(cache[id])return cache[id].exports;const m=cache[id]={exports:{}};modules[id](m,m.exports,load);return m.exports}load(${entry});`;
const cssDir = existsSync('.next/static/css') ? '.next/static/css' : '.next/static/chunks';
const css = readdirSync(cssDir).filter(f=>f.endsWith('.css')).map(f=>readFileSync(join(cssDir,f),'utf8')).join('\n');
const server = createServer((req,res)=>{if(req.url==='/fixture.js'){res.setHeader('Content-Type','application/javascript');res.end(script);}else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}body{margin:0;font-family:Arial,sans-serif}</style><div id="root"></div><script src="/fixture.js"></script></html>`);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser = await chromium.launch({headless:true,channel:'msedge'});
const output = resolve(process.env.CLIENT_CONTACT_BROWSER_OUTPUT ?? 'outputs/client-contact'); mkdirSync(output,{recursive:true});
try {
  for (const width of [390,1366]) {
    const page = await browser.newPage({viewport:{width,height:980}}), errors=[];
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByLabel('Nombre del cliente',{exact:true}).waitFor();
    assert.equal(await page.locator('a[href$="#ficha-cliente"]').count(),2);
    assert.equal(await page.getByRole('link',{name:'← Volver a Operación'}).getAttribute('href'),'/app/master/ops?focusDate=2026-12-03');
    await page.getByLabel('Teléfono',{exact:true}).fill('04149999999');
    await page.getByRole('button',{name:'Guardar datos',exact:true}).click();
    await page.getByRole('alert').waitFor();assert.match(await page.getByRole('alert').innerText(),/ya pertenece/);
    await page.getByLabel('Nombre del cliente',{exact:true}).fill('Ana María corregida');
    await page.getByLabel('Teléfono',{exact:true}).fill('04140000007');
    await page.getByRole('button',{name:'Guardar datos',exact:true}).click();
    await page.getByRole('status').waitFor();assert.equal(await page.getByLabel('Teléfono',{exact:true}).inputValue(),'+584140000007');
    assert.equal(await page.evaluate(()=>window.fixtureCalls.length),2);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
    await page.screenshot({path:join(output,`clients-${width}.png`),fullPage:true});
    console.log(`PASS ${width}px: real page/editor, duplicate rejection, save, normalized phone, return context, no overflow/errors`);
    await page.close();
  }
} finally {await browser.close();server.close();}
