import assert from 'node:assert/strict';
import test from 'node:test';
import { currentDeliveryCatalog, parseDeliveryKilometers, validateDeliveryQuantity, deliveryLineLabel, deliveryCatalogLabel } from '../../src/lib/domain/delivery-tariffs.ts';
import { calculateOrderLineSnapshot } from '../../src/lib/pricing/order-snapshots.ts';
import { deliveryServiceTotals } from '../../src/lib/admin-finance/delivery-services.ts';

test('distance accepts comma and decimal kilometers; invalid or fixed-zone distances cannot be charged as extended delivery', () => {
  assert.equal(parseDeliveryKilometers('12,35'),12.35);
  assert.equal(parseDeliveryKilometers('11.1'),11.1);
  for (const value of ['', '11', '0', '-12', '12.123', 'NaN', 'Infinity', '1e2', '12,2.4', '1000000']) assert.throws(() => parseDeliveryKilometers(value));
  assert.throws(() => validateDeliveryQuantity('DEL_V2_1',2));
  assert.equal(validateDeliveryQuantity('DEL_V2_4',1),1);
  assert.equal(validateDeliveryQuantity('DEL_Z5',1),1); // Historical fixed-price service stays valid.
});
test('catalog changes only when all five current options are available, preserving saved legacy objects', () => {
  const legacy={id:70,sku:'DEL_Z1',price:99};
  const current=Array.from({length:5},(_,i)=>({id:100+i,sku:`DEL_V2_${i+1}`}));
  assert.equal(currentDeliveryCatalog([legacy,...current.slice(0,4)]).length,5);
  assert.deepEqual(currentDeliveryCatalog([legacy,...current]),current);
  assert.ok(currentDeliveryCatalog([legacy,...current.map(p => ({...p,isActive:false}))]).includes(legacy));
  assert.deepEqual(legacy,{id:70,sku:'DEL_Z1',price:99});
});
test('distance-priced line calculates the whole route and labels one service rather than multiple deliveries', () => {
  const route=parseDeliveryKilometers('12,35');
  const snapshot=calculateOrderLineSnapshot({sourceCurrency:'USD',sourceAmount:1.25,quantity:route,fxRate:800,fallbackUnitUsd:1.25});
  assert.equal(snapshot.lineUsd,15.44);
  assert.match(deliveryLineLabel('Delivery 5 por km','DEL_V2_5',route)!,/12,35 km/);
  assert.match(deliveryLineLabel('Delivery 5 por km',null,route)!,/km/);
  assert.equal(deliveryLineLabel('Delivery Zona 5','DEL_Z5',1),null);
  assert.match(deliveryCatalogLabel('Delivery 1','DEL_V2_1'),/0–3 km/);
  const totals=deliveryServiceTotals([{id:1,orderNumber:'1',client:'Test',date:'2026-12-01',mode:'internal',responsibleKey:'internal:test',responsible:'Test',legacyPaid:false,payment:null,cost:{stored:9.26,proposed:null,fingerprint:'0'.repeat(32),reason:null}}]);
  assert.equal(totals.deliveries,1);
  assert.equal(totals.amount,9.26);
});
