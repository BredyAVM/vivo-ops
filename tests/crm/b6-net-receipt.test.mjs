import test from 'node:test';
import assert from 'node:assert/strict';
import {getOrderReceiptBenefit,getOrderMoneySnapshot} from '../../src/lib/orders/order-money.ts';
import {buildWhatsAppOrderSummaryText} from '../../src/lib/orders/whatsapp-summary.ts';

for(const [brand,net,credit,promo] of [['vivo',23,4,0],['vivo',14,4,2],['muerdeme',21.99,2,0],['muerdeme',22.74,2.25,0]]){
 test('B6 · recibo '+brand+' con neto '+net+' y descuento general '+promo,()=>{
  const total=Math.round(net*100);
  const subtotal=(total+100*credit+100*promo)/100;
  const receipt={memberId:42,brand,revision:1,creditCents:100*credit,creditBsCents:1000*credit,
    baseCents:total+100*credit,totalCents:total};
  const pricing={fx_rate:10,subtotal_usd:subtotal,subtotal_bs:subtotal*10,discount_enabled:!!promo,discount_pct:promo?10:0,
    discount_amount_usd:promo,discount_amount_bs:10*promo,subtotal_after_discount_usd:net,
    subtotal_after_discount_bs:10*net,total_usd:net,total_bs:10*net};
  const order={total_usd:net,total_bs_snapshot:10*net,extra_fields:{pricing}};
  const before=getOrderMoneySnapshot(order);
  assert.equal(getOrderReceiptBenefit(order),null);
  pricing.b6_credit=receipt;
  const benefit=getOrderReceiptBenefit(order);
  assert.deepEqual(benefit,{brand,usd:credit,bs:10*credit});
  assert.deepEqual(getOrderMoneySnapshot(order),before);
  const message=buildWhatsAppOrderSummaryText({clientName:'Ejemplo',fulfillment:'pickup',deliveryText:'Retiro',lines:[],
    price:{...before,benefitAmountUsd:benefit.usd,benefitAmountBs:benefit.bs}});
  assert.equal(message.match(/BENEFICIO/g)?.length,1);
  assert.equal(message.includes('DESCUENTO'),!!promo);
  assert.ok(!message.includes('memberId'));
  assert.equal(getOrderReceiptBenefit({...order,total_usd:net+0.01}),null);
  pricing.b6_credit={...receipt,creditCents:receipt.creditCents+1};
  assert.equal(getOrderReceiptBenefit(order),null);
 });
}
