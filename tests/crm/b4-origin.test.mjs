import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePlayOrigin } from '../../src/lib/crm/play-origin.ts';
const base={play:1,assigned:6,confirmed:2,corrected:1,total:10,prior:1,declared:1,automatic:1,unknown:6,outside:1};
test('B4 solo emite los conteos de esta Jugada y acepta pedidos recurrentes',()=>{
  assert.deepEqual(decodePlayOrigin({...base,personal:'omit'},1),base);
  assert.equal(decodePlayOrigin(base,2),null);
});
test('B4 origen incompleto nunca se convierte en cero',()=>{
  for(const patch of [{total:11},{assigned:1},{confirmed:0},{declared:-1},{unknown:'6'},{declared:undefined},{automatic:0.5},{prior:Infinity}])
    assert.equal(decodePlayOrigin({...base,...patch},1),null);
  for(const invalid of [null,{},undefined,[],2])assert.equal(decodePlayOrigin(invalid,1),null);
});
test('B4 reconoce cobertura histórica insuficiente sin inferir espontaneidad',()=>{
  const history={...base,assigned:0,confirmed:0,corrected:0,prior:0,automatic:0,declared:0,unknown:0,outside:10};
  assert.deepEqual(decodePlayOrigin(history,1),history);
  assert.equal(decodePlayOrigin({...history,declared:1,outside:9},1),null);
});
