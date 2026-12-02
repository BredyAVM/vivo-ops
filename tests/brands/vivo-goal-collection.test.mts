import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as collection from '../../src/lib/commissions/goal-collection.ts';
import * as scope from '../../src/lib/brands/vivo-goal-scope.ts';

const source=readFileSync('src/lib/commissions/goal-data.ts','utf8');
const moduleExports: Record<string, (...args: unknown[])=>Promise<collection.AdvisorGoalCollectionSummary>>={};
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('require','exports',compiled)((path: string)=>path.includes('goal-collection')?collection:path.includes('vivo-goal-scope')?scope:{},moduleExports);

test('goal collection excludes pure Muérdeme but mixed order needs the whole invoice paid', async () => {
  const reads: Array<{table:string;ids:number[]}> = [];
  const supabase={
    from(table:string) {
      const request={table,ids:[] as number[]};reads.push(request);
      const q={select:()=>q,eq:()=>q,not:()=>q,in:(_key:string,ids:number[])=>{request.ids=ids;return q;},
        then(resolve:(value:unknown)=>unknown){
          const data=table==='commercial_order_facts'
            ? [{source_record_id:1,vivo_scope:null},{source_record_id:2,vivo_scope:{net:10}},{source_record_id:3,vivo_scope:{net:0}}]
            : table==='money_movements' ? [
              {id:11,order_id:1,created_at:'2026-11-01T15:00:00Z',direction:'inflow',amount_usd_equivalent:10,amount:10,currency_code:'USD'},
              {id:21,order_id:2,created_at:'2026-11-01T15:00:00Z',direction:'inflow',amount_usd_equivalent:10,amount:10,currency_code:'USD'},
              {id:22,order_id:2,created_at:'2026-11-03T15:00:00Z',direction:'inflow',amount_usd_equivalent:20,amount:20,currency_code:'USD'},
            ] : [];
          return Promise.resolve(resolve({data,error:null}));
        }};
      return q;
    },
    rpc(name:string,args:{p_order_ids:number[]}) {
      assert.equal(name,'get_orders_financial_state');assert.deepEqual(args.p_order_ids,[1,2]);
      return Promise.resolve({error:null,data:[
        {order_id:1,total_usd:10,confirmed_paid_usd:10,pending_usd:0,delivery_reference_date:'2026-11-01'},
        {order_id:2,total_usd:30,confirmed_paid_usd:30,pending_usd:0,delivery_reference_date:'2026-11-01'},
      ]});
    },
  };
  const orders=[1,2,3].map(orderId=>({orderId,deliveryDate:'2026-11-01',totalUsd:10,confirmedPaidUsd:0,pendingUsd:10}));
  const before=JSON.stringify(orders);
  const result=await moduleExports.loadAdvisorGoalCollectionForClosure({supabase,advisorUserId:'a',snapshot:{orders},periodTo:'2026-11-15'});
  assert.equal(result.ordersCount,2);
  assert.deepEqual(result.orders.map(o=>o.orderId),[1,2]);
  assert.equal(result.orders[1].totalUsd,30);
  assert.equal(result.orders[1].completedPaymentRegistrationDate,'2026-11-03');
  assert.equal(result.orders[1].status,'credit_paid');
  assert.equal(before,JSON.stringify(orders));
  assert.deepEqual(reads.find(r=>r.table==='money_movements')?.ids,[1,2]);
});

test('scope is explicit only for VIVO goal callers, not the general collection service', () => {
  assert.equal((source.match(/vivoOnly: true/g)??[]).length,3);
  assert.match(source,/from\('commercial_vivo_order_facts'\)/);
  assert.doesNotMatch(source.slice(source.indexOf('export async function loadCommercialCollectionForOrders')),/vivoOnly: true/);
});

test('both order editors and master server minimum supply the Muérdeme discriminator', () => {
  for(const path of ['src/app/app/advisor/new/AdvisorOrderComposer.tsx','src/app/app/master/ops/MasterOpsOrderEditor.tsx','src/app/app/master/ops/actions.ts']){
    const file=readFileSync(path,'utf8');
    assert.match(file,/countsTowardCrmMinimum\(\{[^\n]*isMuerdeme:/);
  }
  assert.match(readFileSync('src/lib/crm/play-conditions.ts','utf8'),/en productos VIVO/);
});
