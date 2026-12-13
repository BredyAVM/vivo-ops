import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

function compile(relativePath, imports={}) {
 const source=readFileSync(new URL(relativePath,import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const compiledModule={exports:{}};
 runInNewContext(code,{module:compiledModule,exports:compiledModule.exports,require:name=>{
  if(!(name in imports))throw Error('Unexpected test import: '+name);
  return imports[name];
 },console,Intl,Date,process:{env:{SUPABASE_URL:'http://local.test',SUPABASE_SERVICE_ROLE_KEY:'local-fixture-only'}}});
 return compiledModule.exports;
}
const prices=compile('../../src/lib/pricing/order-snapshots.ts');
const approvals=compile('../../src/lib/orders/approved-price-preservation.ts');
const advisorApprovals=compile('../../src/lib/orders/advisor-approved-price.ts',{'./approved-price-preservation.ts':approvals});
const operational=compile('../../src/lib/orders/operational-edit-pricing.ts',{'./approved-price-preservation.ts':approvals,'../pricing/order-snapshots.ts':prices});
const wallet=compile('../../src/lib/rewards/wallet-model.ts');
const funding=compile('../../src/lib/rewards/order-funding.ts',{'../pricing/order-snapshots.ts':prices,'./wallet-model.ts':wallet});
const details=compile('../../src/lib/orders/order-change-detail.ts');
const advisor='00000000-0000-0000-0000-000000000002';

function fixture(previousFunding={},rpcError=null,actor=advisor,orderPatch={}) {
 const calls=[],selections=[],invalidations=[];
 const original={id:7,product_id:25,product_name_snapshot:'Aderezo',qty:1,pricing_origin_currency:'USD',pricing_origin_amount:1.5,
  pricing_fx_rate_snapshot:850,unit_price_usd_snapshot:1.5,line_total_usd:1.5,unit_price_bs_snapshot:1275,line_total_bs_snapshot:1275,
  admin_price_override_usd:null,admin_price_override_reason:null,notes:null,crm_play_member_id:null,crm_play_benefit_id:null,crm_play_benefit_upgrade_id:null,...previousFunding};
 const order={id:11,client_id:1,attributed_advisor_id:advisor,status:'queued',last_modified_at:'2026-10-16T12:00:00Z',extra_fields:{pricing:{fx_rate:850}},total_usd:1.5,fulfillment:'pickup',...orderPatch};
 const data={orders:order,order_items:[original],products:[{id:25,name:'Aderezo'}],product_components:[],clients:[{id:1,full_name:'Client'}]};
 const db={from(table){const q={select(columns){selections.push({table,columns});return q;},eq(){return q;},in(){return q;},order(){return q;},maybeSingle:async()=>({data:data[table],error:null}),then(resolve){return Promise.resolve({data:data[table],error:null}).then(resolve);}};return q;},
  async rpc(name,args){calls.push({name,args});return {data:{ok:true,last_modified_at:'2026-10-16T13:00:00Z'},error:rpcError};}};
 const actions=compile('../../src/app/app/advisor/new/actions.ts',{
  'next/cache':{revalidatePath:path=>invalidations.push(path)},
  'next/server':{after:()=>{}},'node:crypto':{randomUUID:()=> 'fixture-request'},
  '@/lib/orders/advisor-created-push':{},
  '@/lib/orders/advisor-logistics':compile('../../src/lib/orders/advisor-logistics.ts'),
  '@/lib/brands/order-menu-save':{verifyMuerdemeOrderItems:async()=>{}},
  '@/lib/brands/order-menu':{hasMenuOrderDetails:()=>false},
  '@/lib/rewards/revalidate-wallet':{revalidateRewardWallet:()=>invalidations.push('wallet')},
  '@/lib/rewards/order-funding':funding,
  '@supabase/supabase-js':{createClient:()=>db},'@/lib/auth':{requireAuthContext:async()=>({user:{id:actor},supabase:db})},
  '@/lib/domain/order-domain':{canAdvisorModifyOrder:status=>['created','queued'].includes(status)},
  '@/lib/crm/advisor-order-context':{},'@/lib/crm/catalog-gift':{},'@/lib/events/event-budget':{},
  '@/lib/orders/order-change-detail':details,'@/lib/orders/order-labels':{},
  '@/lib/orders/order-detail-persistence':{normalizeOrderDetailForSave:(_product,_qty,lines)=>lines},
  '@/lib/orders/approved-price-preservation':approvals,'@/lib/orders/advisor-approved-price':advisorApprovals,
  '@/lib/orders/operational-edit-pricing':operational,'@/lib/push':{},
 });
 const input={orderId:11,expectedLastModifiedAt:order.last_modified_at,payload:{client_id:1,attributed_advisor_id:advisor,source:'advisor',status:'created',fulfillment:'pickup',extra_fields:{pricing:{fx_rate:850}},total_usd:0,total_bs_snapshot:0},
  items:[{orderItemId:7,productId:25,qty:1,sourcePriceCurrency:'USD',sourcePriceAmount:1.5,unitPriceUsdSnapshot:0,lineTotalUsd:0,unitPriceBsSnapshot:0,lineTotalBsSnapshot:0,productNameSnapshot:'Aderezo',editableDetailLines:[],crmPlayMemberId:null,crmPlayBenefitId:null,crmPlayBenefitUpgradeId:null,
   rewardGrantId:1,rewardPurpose:'customer_gift',rewardAmountUsd:1.5}]};
 return {actions,input,calls,selections,invalidations};
}

test('advisor logistics only sends delivery fields and audit details, never prices or item rows',async()=>{
 const f=fixture({admin_price_override_usd:117},null,advisor,{fulfillment:'delivery',extra_fields:{schedule:{time_24:'07:30'}}});
 const payload={...f.input.payload,fulfillment:'delivery',delivery_address:'Colegio puerta 1',receiver_name:null,receiver_phone:null,notes:null,
   extra_fields:{schedule:{date:'2026-12-15',time_12:'8:05 AM',time_24:'08:05',asap:false},delivery:{gps_url:'gps'},pricing:{fx_rate:1}}};
 const edit={...f.input,logisticsOnly:true,payload};
 assert.equal((await f.actions.replaceAdvisorOrderItemsAction(edit)).ok,false);
 assert.equal(f.calls.length,0);
 const result=await f.actions.replaceAdvisorOrderItemsAction({...edit,items:[]});
 assert.equal(result.ok,true,result.message);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].name,'advisor_edit_logistics_v1');
 const {p_patch:patch,p_expected_last_modified_at:version}=f.calls[0].args;
 assert.equal(version,f.input.expectedLastModifiedAt);
 assert.equal(patch.gps_url,'gps');
 assert.equal(patch.schedule.time_24,'08:05');
 assert.ok(patch.changes.some(c=>c.field==='schedule.time_12'));
 assert.ok(patch.changes.some(c=>c.field==='delivery.gps_url'));
 assert.ok(!patch.changes.some(c=>c.section==='precio'));
 assert.ok(!('total_usd' in patch || 'pricing' in patch || 'p_items' in f.calls[0].args));
 assert.ok(!f.selections.some(s=>s.table==='order_items'));
});

test('actual advisor edit action keeps selected credit/net price instead of restoring the original charge',async()=>{
 const f=fixture();const result=await f.actions.replaceAdvisorOrderItemsAction(f.input);
 assert.equal(result.ok,true,result.message);assert.equal(f.calls[0].name,'update_order_core_atomic_v1');
 const item=f.calls[0].args.p_items[0];assert.equal(item.order_item_id,7);assert.equal(item.line_total_usd,0);assert.equal(item.line_total_bs_snapshot,0);
 assert.equal(item.reward_grant_id,1);assert.equal(item.reward_amount_usd,1.5);
 assert.ok(f.selections.some(s=>s.table==='order_items'&&s.columns.includes('reward_grant_id')));assert.ok(f.invalidations.includes('wallet'));
});
test('actual action does not reinstate a former discount when removing or changing its funding',async()=>{
 const previous={reward_grant_id:1,reward_purpose:'customer_gift',reward_amount_usd:1.5,unit_price_usd_snapshot:0,line_total_usd:0,unit_price_bs_snapshot:0,line_total_bs_snapshot:0};
 for(const remove of [false,true]){
  const f=fixture(previous);const item=f.input.items[0];
  Object.assign(item,remove?{rewardGrantId:null,rewardPurpose:null,rewardAmountUsd:null,unitPriceUsdSnapshot:1.5,lineTotalUsd:1.5,unitPriceBsSnapshot:1275,lineTotalBsSnapshot:1275}
   :{rewardAmountUsd:0.5,unitPriceUsdSnapshot:1,lineTotalUsd:1,unitPriceBsSnapshot:850,lineTotalBsSnapshot:850});
  const r=await f.actions.replaceAdvisorOrderItemsAction(f.input);assert.equal(r.ok,true,r.message);
  assert.equal(f.calls[0].args.p_items[0].line_total_usd,remove?1.5:1);
 }
});
test('ordinary historical prices are still protected; failed or unauthorized edits never report success',async()=>{
 const ordinary=fixture();Object.assign(ordinary.input.items[0],{rewardGrantId:null,rewardPurpose:null,rewardAmountUsd:null});
 assert.equal((await ordinary.actions.replaceAdvisorOrderItemsAction(ordinary.input)).ok,true);
 assert.equal(ordinary.calls[0].args.p_items[0].line_total_usd,1.5);
 const failed=fixture({}, {message:'No se pudo conservar el premio y su reserva.'});
 assert.equal((await failed.actions.replaceAdvisorOrderItemsAction(failed.input)).ok,false);assert.equal(failed.invalidations.length,0);
 const denied=fixture({},null,'00000000-0000-0000-0000-000000000003');
 assert.equal((await denied.actions.replaceAdvisorOrderItemsAction(denied.input)).ok,false);assert.equal(denied.calls.length,0);
});

test('actual invoice action hydrates the stored approval and retains the event 5% without trusting browser metadata',async()=>{
 const f=fixture({admin_price_override_usd:137.25,admin_price_override_reason:'Evento aprobado',
  pricing_origin_amount:137.25,unit_price_usd_snapshot:137.25,line_total_usd:137.25,
  unit_price_bs_snapshot:128597.76,line_total_bs_snapshot:128597.76},null,advisor,
  {extra_fields:{pricing:{fx_rate:936.96},event_budget:{commission_mode:'fixed_item',commission_value:5}}});
 Object.assign(f.input.items[0],{sourcePriceAmount:137.25,rewardGrantId:null,rewardPurpose:null,rewardAmountUsd:null});
 f.input.payload.extra_fields.documents={has_invoice:true,invoice_snapshot:{company_name:'Salma'}};
 f.input.payload.extra_fields.event_budget={commission_value:99};
 const result=await f.actions.replaceAdvisorOrderItemsAction(f.input);assert.equal(result.ok,true,result.message);
 const submitted=f.calls[0].args;
 assert.equal(submitted.p_items[0].admin_price_override_usd,137.25);
 assert.equal(submitted.p_items[0].admin_price_override_reason,'Evento aprobado');
 assert.equal(submitted.p_items[0].line_total_bs_snapshot,128597.76);
 assert.equal(submitted.p_order_patch.extra_fields.event_budget.commission_value,5);
 assert.equal(submitted.p_order_patch.extra_fields.documents.has_invoice,true);
});
