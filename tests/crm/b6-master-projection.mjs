// Isolate the production projection in a local VM without importing the full
// App Router. Unrelated line descriptions are supplied by the calling test.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {getOrderMoneySnapshot,getOrderReceiptBenefit} from '../../src/lib/orders/order-money.ts';

const read=name=>readFileSync(new URL('../../src/app/app/master/dashboard/'+name,import.meta.url),'utf8').replaceAll('\r','');
const page=read('page.tsx'),client=read('MasterDashboardClient.tsx');
function part(s,from,to){
 const i=s.indexOf(from),j=s.indexOf(to,i);
 assert.ok(i>=0&&j>i,from);
 return s.slice(i,j);
}
const source=`
 ${part(page,'function toNumber(','function roundMoney(')}
 ${part(client,'function toMasterOrderDetailOrder(','function isCommittedStatus(')}
 function project(row,order){
   ${part(page,'const moneySnapshot = getOrderMoneySnapshot(row);','const financialState =')}
   const data={${part(page,'editMeta: {','draftItems,')}};
   return toMasterOrderDetailOrder({...order,editMeta:data.editMeta});
 }
`;
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const run=runInNewContext(code+'\nproject',{getOrderMoneySnapshot,getOrderReceiptBenefit,getVisibleEditableDetailLines:lines=>lines});
export function projectMasterOrder(row,order={}){
 const snapshot=getOrderMoneySnapshot(row);
 return JSON.parse(JSON.stringify(run(row,{id:row.id,orderNumber:String(row.id),status:row.status,
   lines:[],events:[],paymentReports:[],adminAdjustments:[],totalUsd:snapshot.totalUsd,totalBs:snapshot.totalBs,...order})));
}
