import test from 'node:test';
import assert from 'node:assert/strict';
import {appendReviewedPreference, playEligibility} from '../../src/lib/crm/contact-preference.ts';

const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const a={actor:id(1),client:5,active:true,assigned:true,destination:null};
const b={...a,actor:id(2)};
const va={client:5,owner:a.actor,assignmentUpdatedAt:'2026-12-30T10:00:00.000001Z',lastChoice:0};
const vb={...va,owner:b.actor,assignmentUpdatedAt:'2026-12-30T10:00:00.000002Z'};
const back={...va,assignmentUpdatedAt:'2026-12-30T10:00:00.000003Z'};
const withdraw={request:id(3),client:5,command:'withdraw',brand:'vivo',channel:'whatsapp',purpose:'campaign',reference:null};
const exclude={...withdraw,brand:'all',channel:'all',command:'exclude',request:id(4)};
const resume={...exclude,request:id(5),command:'resume'};
const save=(ev,input,who,current,view=current)=>appendReviewedPreference(ev,input,who,current,view,null,100);
const status=(ev,who,brand='vivo',channel='whatsapp')=>playEligibility(ev,who,brand,channel,110);

test('B3 · Predeterminado elegible sin crear prueba de autorización',()=>{
  assert.equal(status([],a).canPlay,true);
  assert.equal(status([],a).permission,null);
});
test('B3 · Cambio A→B→A, incluso dentro del mismo milisegundo, invalida una pestaña vieja',()=>{
  assert.equal(save([],exclude,a,vb,va),null);
  assert.equal(save([],exclude,a,back,va),null);
  assert.equal(save([],exclude,a,{...back,assignmentUpdatedAt:null}),null);
  assert.equal(save([],exclude,a,back).created,true);
});
test('B3 · Rechazo conserva marca y canal al cambiar asesor. Reanudar no borra el rechazo',()=>{
  const ev=[save([],withdraw,a,va).event];
  assert.equal(status(ev,b).canPlay,false);
  assert.equal(status(ev,b,'muerdeme').canPlay,true);
  assert.equal(status(ev,b,'vivo','instagram').canPlay,true);
  ev.push(save(ev,exclude,b,{...vb,lastChoice:1}).event);
  for(const brand of ['vivo','muerdeme'])assert.equal(status(ev,b,brand,'instagram').canPlay,false);
  ev.push(save(ev,resume,a,{...back,lastChoice:2}).event);
  assert.equal(status(ev,a).canPlay,false);
  assert.equal(status(ev,a,'muerdeme').canPlay,true);
  assert.deepEqual(ev.map(x=>x.actor),[a.actor,b.actor,a.actor]);
});
test('B3 · Reintento devuelve recibo único y la segunda pestaña no sobrescribe',()=>{
  const ev=[save([],exclude,a,va).event], current={...va,lastChoice:1};
  assert.equal(save(ev,exclude,a,current,va).created,false);
  assert.equal(save(ev,resume,a,current,va),null);
  assert.equal(save(ev,{...withdraw,request:exclude.request},a,current,va),null);
  assert.equal(save(ev,resume,{...a,active:false},current),null);
  assert.equal(save(ev,resume,b,current),null);
  assert.equal(save(ev,resume,a,current).created,true);
});
