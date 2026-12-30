import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeWork} from '../../src/lib/daily-tasks/play-work.ts';

const entry = {member:11,version:1,contactOnly:false,allowFollow:true,day:null,
 suggested:null,closed:false,initialDone:false,response:null};
test('El enlace solo acepta participaciones conocidas y una versión por cliente de la Jugada',()=>{
  assert.equal(decodeWork([entry], [12]), null);
  assert.equal(decodeWork([entry,entry], [11]), null);
  assert.equal(decodeWork([{...entry,version:0}], [11]), null);
  assert.equal(decodeWork([{...entry,metadata:'extra'}], [11]).get(11).metadata, undefined);
});
test('Una fecha exige una gestión terminada y seguimiento permitido y abierto',()=>{
  for(const patch of [{},{initialDone:true,closed:true},{initialDone:true,allowFollow:false},
      {initialDone:true,contactOnly:true}]) {
    assert.equal(decodeWork([{...entry,day:'2027-01-03',...patch}], [11]),null);
  }
  assert.equal(decodeWork([{...entry,initialDone:true,day:'2027-01-03',response:'date'}],[11]).get(11).day,'2027-01-03');
});
test('Solo contacto y oferta sin seguimiento admiten cierre sin respuesta',()=>{
  for(const contactOnly of [true,false]){
    assert.equal(decodeWork([{...entry,contactOnly,allowFollow:false,initialDone:true}],[11]).get(11).initialDone,true);
  }
});
