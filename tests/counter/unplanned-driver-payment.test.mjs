import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const source=readFileSync(new URL('../../src/app/app/counter/CounterDeliveryWorkspace.tsx',import.meta.url),'utf8');
function driver(status,orderStatus='delivered',fail=false) {
  const slots=[],effects=[];let cursor=0,reads=0,writes=0,rendered=0;
  const hooks={useState(v){const i=cursor++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return[slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v];},
    useRef(v){const i=cursor++;return slots[i]??(slots[i]={current:v});},useMemo:f=>f(),
    useCallback(f,deps){const i=cursor++;if(!slots[i]||deps.some((v,j)=>v!==slots[i].deps[j]))slots[i]={f,deps};return slots[i].f;},
    useEffect(f,deps){const i=cursor++;if(!slots[i]||deps.some((v,j)=>v!==slots[i][j])){slots[i]=deps;effects.push(f);}}};
  const module={exports:{}};
  new Function('require','exports','module',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText)(id=>{
    if(id==='react')return hooks;if(id==='react/jsx-runtime')return require(id);
    if(id==='./read-actions')return {loadCounterDeliverySettlementDetailAction:async()=>{reads++;if(fail)throw Error('No se pudo consultar la liquidación');
      return {id:1575,orderId:4697,status,orderStatus,orderPendingUsd:51.5,clientName:'Cliente',responsibleName:'Ronald',
        dispatchedAt:'2026-12-10T14:55:00Z',currencyBreakdown:[],entries:[]};}};
    if(id==='./actions')return {recordCounterDeliveryReturnAction:()=>{writes++;throw Error('No real payments');}};
    return {};
  },module.exports,module);
  const props={orderId:4697,paymentAccounts:[],activeBsRate:938.4,
    renderPaymentEntry:detail=>{rendered++;assert.equal(detail.orderId,4697);return 'EXISTING_CASHIER';}};
  let tree;const render=()=>{cursor=0;tree=module.exports.CounterDeliverySettlementBox(props);return tree;};
  return {render,props,flush:async()=>{for(let i=0;i<5;i++){render();for(const f of effects.splice(0))f();await new Promise(r=>setImmediate(r));}},
    showReturnReceipt:()=>{const i=slots.findIndex(v=>v===null);assert.ok(i>=0);slots[i]={tone:'success',text:'Retorno registrado'};},
    reads:()=>reads,writes:()=>writes,rendered:()=>rendered};
}
test('4697-like dispatch opens the ordinary cashier only after reading the actual not-required settlement',async()=>{
  for(const status of ['not_required','settled']) {
    const ui=driver(status);ui.render();assert.equal(ui.rendered(),0);await ui.flush();
    assert.ok(ui.rendered()>0);assert.equal(ui.reads(),1);assert.equal(ui.writes(),0);
    assert.equal(ui.render().props['aria-label'],'Recibir dinero del motorizado');
  }
});
test('known custody, cancellation, a void and read failures never fall through into a duplicate ordinary payment',async()=>{
  for(const [status,orderStatus,fail] of [['open','delivered',false],['partial','delivered',false],['discrepancy','delivered',false],
    ['not_required','cancelled',false],['voided','delivered',false],['not_required','delivered',true]]) {
    const ui=driver(status,orderStatus,fail);await ui.flush();assert.equal(ui.rendered(),0);assert.equal(ui.writes(),0);
  }
});
test('finishing a known return keeps its receipt instead of automatically prompting to receive the same cash again',async()=>{
  const ui=driver('settled');await ui.flush();ui.showReturnReceipt();const before=ui.rendered();
  ui.render();assert.equal(ui.rendered(),before);assert.equal(ui.writes(),0);
});
