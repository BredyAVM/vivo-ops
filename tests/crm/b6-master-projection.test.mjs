import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectMasterOrder} from './b6-master-projection.mjs';

function sample(brand,ordinary=0,credit=4){
 const gross=30,base=gross-ordinary,total=base-credit;
 const b6_credit=brand?{brand,memberId:4242,revision:2,baseCents:base*100,totalCents:total*100,
    creditCents:credit*100,creditBsCents:credit*1000}:undefined;
 return {id:9,status:'cancelled',total_usd:total,total_bs_snapshot:total*10,
   extra_fields:{pricing:{fx_rate:10,subtotal_usd:gross,subtotal_bs:gross*10,
     discount_enabled:ordinary>0,discount_pct:ordinary/gross*100,
     discount_amount_usd:ordinary,discount_amount_bs:ordinary*10,
     subtotal_after_discount_usd:total,subtotal_after_discount_bs:total*10,
     total_usd:total,total_bs:total*10,b6_credit}}};
}
test('Máster · el beneficio se desglosa una vez, separado del descuento ordinario',()=>{
 for(const [brand,ordinary,credit] of [['vivo',0,4],['vivo',3,4],['muerdeme',0,2.25]]){
   const o=projectMasterOrder(sample(brand,ordinary,credit));
   assert.deepEqual([o.discountAmountUsd,o.discountAmountBs],[ordinary,ordinary*10]);
   assert.equal(o.receiptBenefit.brand,brand);
   assert.equal(o.receiptBenefit.usd,credit);
   assert.equal(o.receiptBenefit.bs,credit*10);
   assert.equal(o.subtotalUsd-o.discountAmountUsd-o.receiptBenefit.usd,o.totalUsd);
   assert.equal(o.subtotalBs-o.discountAmountBs-o.receiptBenefit.bs,o.totalBs);
   assert.doesNotMatch(JSON.stringify(o),/memberId|4242|revision/);
 }
});
test('Máster · sin marcador válido, las diferencias y los descuentos históricos no se atribuyen a Jugadas',()=>{
 const ordinary=projectMasterOrder(sample(null,3,0));
 assert.deepEqual([ordinary.receiptBenefit,ordinary.discountAmountUsd,ordinary.discountAmountBs,ordinary.totalUsd],[null,3,30,27]);
 const noMarker=projectMasterOrder(sample(null));
 assert.deepEqual([noMarker.receiptBenefit,noMarker.discountAmountUsd,noMarker.totalUsd],[null,0,26]);
 const forged=sample('vivo');
 forged.extra_fields.pricing.b6_credit.creditBsCents=3999;
 const invalid=projectMasterOrder(forged);
 assert.deepEqual([invalid.receiptBenefit,invalid.totalUsd,invalid.totalBs],[null,26,260]);
});
