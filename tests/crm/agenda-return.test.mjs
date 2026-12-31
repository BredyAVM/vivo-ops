import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile, historyFixture } from './advisor-play-history-fixture.mjs';
import { agendaHref, agendaOrigin, periodForAgenda } from '../../src/lib/daily-tasks/navigation.ts';
import { renderAdvisorPage } from '../commissions/helpers/advisor-page-fixture.cjs';

const range = {view:'period', from:'2026-10-17', until:'2026-10-22'};
const origin = agendaHref(range,'muerdeme');
const now = new Date('2026-10-16T01:15:00Z');

test('Hoy y semana usan fechas de Maracaibo; solo regresan filtros reconocidos', () => {
  assert.equal(agendaOrigin('/app/advisor/tasks?view=today',now).from,'2026-10-15');
  assert.equal(agendaOrigin('/app/advisor/tasks?view=week&brand=vivo',now).from,'2026-10-12');
  for (const bad of [origin+'&client=3',origin+'&brand=vivo',origin+'#x',origin.replace('22','45'),
    origin.replace('2026-10-22','2027-04-01'),'/app/advisor/plays','https://example.com/',[origin]])
    assert.equal(agendaOrigin(bad),null);
});

test('Tareas conserva marca y fechas al abrir una Jugada sin incluir la identidad en el regreso', () => {
  const Agenda = compile('../../src/app/app/advisor/tasks/Agenda.tsx',{'@/app/app/daily-task-actions':{saveDailyTask:assert.fail}}).default;
  const task = {id:'1',day:range.from,originalDay:range.from,status:'open',brand:'muerdeme',
    kind:'followup',playStep:'contact',outreach:{play:3,member:12,step:'contact'},title:'Saludar'};
  const html=renderToStaticMarkup(React.createElement(Agenda,{initialBrand:'muerdeme',data:{
    ...range,today:range.from,advisors:[],tasks:[task,{...task,id:'2',brand:'vivo',title:'Otra marca'}]}}));
  assert.ok(html.includes('plays?play=3&amp;focusMember=12&amp;returnTo='+encodeURIComponent(origin)));
  assert.ok(html.includes('view=week&amp;brand=muerdeme'));
  assert.doesNotMatch(html,/Otra marca/);
});

test('El filtro, selector de mes y detalle de Jugadas conservan la vuelta a Tareas',async()=>{
  const html=await historyFixture().renderList({month:'2026-10',returnTo:origin});
  assert.ok(html.includes('name="returnTo"'));
  assert.ok(html.includes('returnTo='+encodeURIComponent(origin)));
  assert.ok(html.includes(encodeURIComponent('returnTo='+encodeURIComponent(origin))));
  assert.doesNotMatch(html,/Cliente ajeno|Plan secreto/);
});

test('Metas solo selecciona automáticamente una quincena que cubra todo el rango',()=>{
  const a={date_from:'2026-10-16',date_to:'2026-10-31'},b={date_from:'2026-10-01',date_to:'2026-10-15'};
  assert.equal(periodForAgenda([a,b],null),a);
  assert.equal(periodForAgenda([a,b],agendaOrigin('/app/advisor/tasks?view=today',now)),b);
  assert.equal(periodForAgenda([a,b],agendaOrigin('/app/advisor/tasks?view=week',now)),null);
  assert.equal(periodForAgenda([a,a],agendaOrigin(origin)),null);
  assert.equal(periodForAgenda([b],agendaOrigin(origin)),null);
});

test('El visor conserva el regreso en el detalle, y no consulta un cierre equivocado',async()=>{
  const {html}=await renderAdvisorPage('payable','released',{query:{returnTo:origin}});
  assert.ok(html.includes('returnTo='+encodeURIComponent(origin)+'#commission-detail'));
  const split=origin.replace('10-17','10-12');
  const other=await renderAdvisorPage('payable','released',{query:{returnTo:split}});
  assert.match(other.html,/Elige un período/);
  assert.doesNotMatch(other.html,/Ver acuerdo original/);
  const explicit=await renderAdvisorPage('payable','released',{query:{returnTo:split,period:'10',detail:'payable'}});
  assert.match(explicit.html,/Ver acuerdo original/);
});
