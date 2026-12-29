import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyRange, decodeAgenda, isTaskChange } from '../../src/lib/daily-tasks/model.ts';
const now = new Date('2027-01-04T03:59:59Z');
const today = '2027-01-03';
const id = '00000000-0000-4000-8000-000000000001';
const advisor = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000003';
const task = { id, advisor, brand:'vivo', kind:'followup', title:'Revisar pendientes',
  day:today, originalDay:today, status:'open', version:1, reason:null, doneDay:null, doneAt:null };

test('Maracaibo cambia de domingo a lunes a las 04 UTC, incluida semana entre años', () => {
  assert.deepEqual(dailyRange('advisor', {}, now), {today, from:today, until:today, view:'today'});
  assert.deepEqual(dailyRange('admin', {}, now), {today, from:'2026-12-28', until:today, view:'week'});
  assert.equal(dailyRange('admin', {}, new Date(+now + 1000)).from, '2027-01-04');
});
test('Período inclusivo de 93 días como máximo, sin desbordar febrero', () => {
  const period = (from,until) => dailyRange('advisor',{view:'period',from,until},now);
  assert.equal(period('2027-01-01','2027-04-03').until,'2027-04-03');
  for(const dates of [['2027-01-01','2027-04-04'],['2027-02-29','2027-03-01'],[today,'2026-12-31'],[today],[today,[today]]])
    assert.equal(period(...dates),null);
  assert.equal(dailyRange('advisor',{view:'turno'},now),null);
});
test('No acepta inyección de atributos de clientes, actor, grupos, horas, estado ni marcas ajenas', () => {
  const create={op:'create',requestId,advisor,title:task.title,brand:'muerdeme',kind:'quote',day:today};
  assert.ok(isTaskChange(create,now));
  for(const extra of [{actor:id},{client:1},{group:1},{time:'10'},{status:'done'},{day:'2027-01-02'},
    {day:'2028-01-04'},{title:'  '},{title:'https://example.invalid'},{title:'000 000 0000'},{brand:'otra'},{requestId:''}])
    assert.equal(isTaskChange({...create,...extra},now),false);
});
test('Reprogramar y retirar exigen motivo. Completar solo admite identidad y versión de tarea', () => {
  const base={requestId,id,version:1};
  assert.ok(isTaskChange({...base,op:'complete'},now));
  assert.ok(isTaskChange({...base,op:'withdraw',reason:'Duplicada'},now));
  assert.ok(isTaskChange({...base,op:'move',reason:'Nueva fecha',day:'2027-01-04'},now));
  for (const fields of [{op:'withdraw'},{op:'withdraw',reason:'xx'},{op:'move',day:today},
    {op:'complete',day:today},{op:'complete',advisor},{op:'complete',version:0}])
    assert.equal(isTaskChange({...base,...fields},now),false);
});
test('Una respuesta parcial, ajena, duplicada o de otro día no se transforma en progreso', () => {
  const decode=(tasks,extra={})=>decodeAgenda({today,tasks,advisors:[],...extra},'advisor',advisor,dailyRange('advisor',{},now));
  assert.deepEqual(decode([{...task,hidden:'test'}]).tasks,[task]);
  for(const rows of [[task,task],[{...task,advisor:id}],[{...task,status:'done'}],[{...task,doneDay:today}],null])
    assert.equal(decode(rows),null);
  assert.equal(decode([],{today:'2027-01-02'}),null);
  assert.equal(decode([],{advisors:[{id,name:'Otra cuenta'}]}),null);
  assert.deepEqual(decode([]).tasks,[]);
});
