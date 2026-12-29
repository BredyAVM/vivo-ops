import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const read = name => readFileSync(new URL('../../src/app/app/advisor/new/'+name+'.tsx', import.meta.url),'utf8');
const source = read('AdvisorOrderComposer');
function load(code, context = {}) {
  const exports = {};
  const compiled = ts.transpileModule(code, {fileName:'test.tsx', compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,
  }});
  runInNewContext(compiled.outputText, {exports,require:name=>name==='react/jsx-runtime'?jsx:{}, ...context});
  return exports;
}
const reference='00000000-0000-4000-8000-000000000012';
const link={reference,brand:'muerdeme'};
const Question=load(read('FirstContactQuestion')).default;
const render=props=>renderToStaticMarkup(jsx.jsx(Question,{value:null,onChoose(){},...props}));

test('only two neutral, unselected choices. A linked conversation does not imply an answer',()=>{
  const html=render({link,missing:true});
  assert.match(html,/¿Quién inició el contacto\?/);
  assert.match(html,/Conversación de la ficha · Muérdeme/);
  assert.match(html,/Desvincular conversación/);
  assert.match(html,/role="alert"/);
  assert.equal(html.match(/type="radio"/g).length,2);
  assert.match(html,/El cliente/);
  assert.match(html,/El asesor/);
  assert.doesNotMatch(html,/checked|[Jj]ugada|control|[Pp]untos|[Cc]omisi[oó]n|00000000/);
  for(const value of ['client','advisor']){
    const chosen=render({value});
    assert.equal(chosen.match(/checked=""/g).length,1);
    assert.match(chosen.split('<input').find(input=>input.includes('checked=')),new RegExp('value="'+value+'"'));
    assert.doesNotMatch(chosen,/role="alert"|Desvincular/);
  }
});

async function page(roles, params, flag='1', enabled=true){
  const mocks={
    getAuthContext:async()=>({roles,user:{id:'fiction'},supabase:{rpc:async name=>{
      assert.equal(name,'advisor_contact_enabled_v1');
      return {data:enabled};
    }}}),
    loadAdvisorCrmOrderContext:async()=>({client:{id:5}}),
  };
  const Page=load(read('page'),{
    process:{env:{VIVO_FIRST_CONTACT:flag}},
    require:name=>name==='react/jsx-runtime'?jsx:mocks,
  }).default;
  return (await Page({searchParams:Promise.resolve(params)})).props;
}

test('role and server flag govern new, duplicate, edit and linked client entry',async()=>{
  const params={client:'5',contactBrand:'muerdeme',contactRef:reference};
  assert.equal((await page(['advisor'],params,'1',false)).firstContactRequired,false);
  for(const roles of [['master'],['counter'],['admin']]){
    const entry=await page(roles,params);
    assert.equal(entry.firstContactRequired,false);
    assert.equal(entry.initialFirstContactLink,null);
  }
  assert.equal((await page(['advisor'],params,'0')).firstContactRequired,false);
  const both=await page(['master','advisor'],params);
  assert.equal(both.firstContactRequired,true);
  assert.deepEqual({...both.initialFirstContactLink},link);
  for(const change of [{contactRef:'bad'},{contactRef:reference.replace('4000','1000')},{contactBrand:'x'},{client:'9'},{duplicateFrom:'2'},{fromOrder:'-1'},{fromOrder:'Infinity'}]){
    const entry=await page(['advisor'],{...params,...change});
    assert.equal(entry.firstContactRequired,true);
    assert.equal(entry.initialFirstContactLink,null);
  }
  const edit=await page(['advisor'],{...params,fromOrder:'12'});
  assert.equal(edit.firstContactRequired,false);
  assert.equal(edit.initialFirstContactLink,null);
});

const start=source.indexOf('async function handleSubmit(e: FormEvent)');
const handler=source.slice(start,source.indexOf('\n  if (loading)',start));
function fixture(overrides={}){
  const events=[], submitted=[], errors=[], routes=[];
  const vars={
    freeShipping:false, catalogGiftBusyRef:{current:false}, catalogGiftChoices:[],
    savingOrderRef:{current:false}, createdOrderIdRef:{current:null}, isEditingOrder:false,
    firstContactRequired:true, firstContactInitiator:null, firstContactLink:null,
    setFirstContactMissing:()=>events.push('missing'),
    firstContactOption:{current:{scrollIntoView:()=>events.push('scroll'),focus:()=>events.push('focus')}},
    router:{push:path=>routes.push(path)}, setSaving:v=>events.push(v), clearMessages(){}, setInfo(){}, setError:e=>errors.push(e),
    activeDraftId:33, draftItems:[{product_id:12,qty:1,editable_detail_lines:[]}],
    availabilityByProductId:new Map(),protectedDraftViolation:()=>null,availabilityTargetAt:null,
    createReady:true,scheduleReady:true,crmContext:null,isAsap:true,deliveryHour12:'',deliveryMinute:'',
    deliveryAmPm:'AM',rounded:{hour12:'09',minute:'30',ampm:'AM'},from12hTo24h:()=>'09:30',
    advisorRecalculationMode:false,fxRateLockedForAdvisorEdit:false,fxRateNumber:1,advisorEditHasCatalogPriceDrift:false,
    hasMenuOrderDetails:()=>false, ensureClientId:async()=>5, selectedClient:{id:5},rememberClient(){},
    fulfillment:'pickup',mergeRecentAddresses:()=>[],clientDocumentProfilePatch:()=>({}),
    hasInvoice:false,invoiceCompanyName:'',invoiceTaxId:'',invoiceAddress:'',invoicePhone:'',
    hasDeliveryNote:false,deliveryNoteName:'',deliveryNoteDocumentId:'',deliveryNoteAddress:'',deliveryNotePhone:'',
    supabase:{from:()=>({update:()=>({eq:async()=>({error:null})})})},
    orderCreationTimeRef:{current:null},authUserId:'fiction',finalTotalUsd:1,finalTotalBs:1,receiverName:'',receiverPhone:'',
    orderNote:'', buildExtraFields:()=>({}),existingOrderId:null,draftItemSnapshots:[{}],effectiveDraftPricing:[{}],
    persistableOrderDetailLines:()=>[],orderCreationRequestRef:{current:null},crypto,
    createAdvisorOrderAction:async input=>{submitted.push(input);return submitted.length===1?{ok:false,message:'retry'}:{ok:true,orderId:8};},
    ...overrides,
  };
  const {handleSubmit}=load('export '+handler,vars);
  return {submit:()=>handleSubmit({preventDefault(){}}),events,submitted,errors,routes};
}

test('missing answer focuses the field before any write. A completed request redirects instead',async()=>{
  const f=fixture();
  await f.submit();
  assert.deepEqual(f.events,['missing','scroll','focus']);
  assert.deepEqual(f.submitted,[]);
  const noClient=fixture({selectedClient:null,createReady:false});
  await noClient.submit();
  assert.deepEqual(noClient.errors,['Completa cliente, items y entrega para continuar.']);
  assert.deepEqual(noClient.submitted,[]);
  const done=fixture({createdOrderIdRef:{current:8}});
  await done.submit();
  assert.deepEqual(done.routes,['/app/advisor/orders/8']);
  assert.deepEqual(done.events,[]);
});

test('duplicate taps and retry retain request, input and draft. No contact field in order payload',async()=>{
  for(const opts of [{firstContactInitiator:'client'},{firstContactInitiator:'advisor',firstContactLink:link},{firstContactRequired:false}]){
    const f=fixture(opts);
    await Promise.all([f.submit(),f.submit()]);
    assert.deepEqual(f.errors,['retry']);
    assert.equal(f.submitted.length,1);
    await f.submit();
    await f.submit();
    assert.deepEqual(f.errors,['retry']);
    assert.equal(f.submitted.length,2);
    assert.equal(f.submitted[0].requestId,f.submitted[1].requestId);
    for(const request of f.submitted){
      assert.equal(request.firstContactInitiator,opts.firstContactInitiator);
      assert.equal(request.firstContactLink,opts.firstContactLink);
      assert.equal(request.draftId,33);
      assert.doesNotMatch(JSON.stringify(request.payload),/firstContact/);
    }
    assert.deepEqual(f.routes,['/app/advisor/orders/8','/app/advisor/orders/8']);
  }
});
