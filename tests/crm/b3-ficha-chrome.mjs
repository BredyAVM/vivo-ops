// Run explicitly from the isolated checkout, with Chrome and Playwright already installed.
// Real React form. Mocked router + save action. No HTTP server, login, external requests or database.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const local = createRequire(import.meta.url);
const { chromium } = local(process.env.PLAYWRIGHT_PATH || join(process.env.USERPROFILE,
  '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const css = readdirSync('.next/static/css').filter(name => name.endsWith('.css'))
  .map(name => readFileSync(join('.next/static/css', name), 'utf8')).join('\n');
assert(css.length > 0);
const form = ts.transpileModule(readFileSync('src/app/app/advisor/clients/[id]/ContactPreference.tsx','utf8'), {
  fileName: 'ContactPreference.tsx',
  compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX},
}).outputText;
const library = ['react','react-dom','scheduler','react/jsx-runtime','react-dom/client']
  .map(name => {
    const file = name.replace('/','-');
    const folder = name.split('/')[0];
    const content = readFileSync('node_modules/'+folder+'/cjs/'+file+'.production.js', 'utf8');
    return 'lib["'+name+'"]={};(function(exports){'+content+'\n})(lib["'+name+'"]);';
  }).join('\n');
const script = `
  const lib = {}, require = name => lib[name];
  ${library}
  window.pendingCalls = [];
  window.refreshes = 0;
  lib["next/navigation"] = { useRouter:()=>({refresh:()=>window.refreshes++}) };
  lib["./preference-actions"] = { savePreference:async input=>{
    window.pendingCalls.push(input);
    if(window.pendingCalls.length===1) throw new Error('offline');
    return {command:input.command,sequence:window.pendingCalls.length};
  }};
  const exports = {};
  ${form}
  const root=lib['react-dom/client'].createRoot(document.getElementById('fixture'));
  window.mount = excluded => root.render(lib.react.createElement(exports.default,{
    client:42, key:String(excluded), assignmentUpdatedAt:'2026-12-30T12:15:00.000327+00:00',lastChoice:0,excluded,
  }));
  window.mount(false);
`;
const browser = await chromium.launch({channel:'chrome',headless:true,args:[
  '--disable-background-networking','--disable-sync','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND',
]});
try {
  for (const width of [360,1100]) {
    const page = await browser.newPage({viewport:{width,height:800},serviceWorkers:'block'});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    const origin = 'http://127.0.0.1:35409/';
    await page.route('**/*', route => route.request().url()===origin ? route.fulfill({
      contentType:'text/html',body:'<!doctype html><html lang="es"><meta charset="UTF-8"><body class="bg-zinc-950 text-white"><div id="fixture" class="p-4"></div></body></html>',
    }) : route.abort());
    await page.goto(origin);
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    assert.deepEqual(errors,[]);
    const summary = page.getByText('Cambiar preferencias',{exact:true});
    await summary.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('button',{name:/No responde a estímulos/}).count(),1);
    assert.equal(await page.getByRole('combobox').count(),0);
    await page.getByText('El cliente pidió no recibir propuestas',{exact:true}).click();
    const submit = page.getByRole('button',{name:'Registrar baja de promociones'});
    await submit.click();
    assert.equal(await page.evaluate(()=>window.pendingCalls.length),0);
    await page.getByLabel('Marca').selectOption('muerdeme');
    await page.getByLabel('Canal').selectOption('instagram');
    await page.getByRole('checkbox').check();
    await submit.click();
    await page.getByText('No se confirmó el cambio.',{exact:false}).waitFor();
    assert.equal(await page.getByLabel('Canal').inputValue(),'instagram');
    await submit.click();
    await page.getByText('Baja de promociones registrada.').waitFor();
    await page.getByRole('button',{name:/No responde a estímulos/}).click();
    await page.getByText('Cliente excluido de todas las Jugadas.').waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.evaluate(()=>window.mount(true));
    await summary.click();
    await page.getByRole('button',{name:'Quitar exclusión de Jugadas'}).click();
    await page.getByText('Exclusión retirada.',{exact:false}).waitFor();
    const calls = await page.evaluate(()=>window.pendingCalls);
    assert.deepEqual(calls[0],calls[1]);
    assert.deepEqual(calls.map(({brand,channel,command})=>[brand,channel,command]),[
      ['muerdeme','instagram','withdraw'],['muerdeme','instagram','withdraw'],['all','all','exclude'],['all','all','resume'],
    ]);
    assert.equal(await page.evaluate(()=>window.refreshes),3);
    assert.deepEqual(errors,[]);
    console.log('OK Chrome '+width+'px: keyboard, required scope, retry, exclude/resume, no overflow.');
    await page.close();
  }
} finally {
  await browser.close();
}
