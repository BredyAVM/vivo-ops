import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile } from './advisor-play-history-fixture.mjs';

// Exercise the actual client component with synthetic tasks and no connection to a server.
const source = '../../src/app/app/advisor/tasks/Agenda.tsx';
const mocks = { '@/app/app/daily-task-actions': { saveDailyTask: assert.fail } };
const Agenda = compile(source, mocks).default;
const today = '2027-01-06';
const before = '2027-01-05';
const after = '2027-01-07';
const task = (title, day = today, doneDay = null, fields = {}) => ({
  id: title, title, day, originalDay: day, brand: 'vivo', kind: 'quote', advisor: 'fixture',
  version: 1, reason: null, status: doneDay ? 'done' : 'open', doneDay,
  doneAt: doneDay ? doneDay + 'T20:00:00Z' : null, ...fields,
});
const render = (tasks, range = {}, component = Agenda) => renderToStaticMarkup(React.createElement(component, {
  data: { today, from: today, until: today, view: 'today', tasks, advisors: [], ...range },
}));

test('Hoy separa el avance previsto de las tareas realizadas, sin duplicar las de otra fecha', () => {
  const html = render([
    ...Array.from({ length: 5 }, (_, i) => task('Terminada ' + i, today, today)),
    ...Array.from({ length: 3 }, (_, i) => task('Pendiente ' + i)),
    task('Adelanto', after, today), task('Retomada', before, today),
    task('Retirada', today, null, { status: 'withdrawn' }),
  ]);
  assert.match(html, /5 de 8 completadas/);
  assert.match(html, /Realizadas hoy · 7/);
  assert.match(html, /1 adelantada · 1 retomada · 3 por hacer hoy/);
  assert.match(html, /Historial de tareas realizadas · 7/);
  assert.match(html, /Retiradas · 1/);
  assert.equal(html.match(/>Marcar realizada</g)?.length, 3);
});

test('Una tarea prevista para hoy realizada ayer cubre el plan y queda sin segunda acción', () => {
  const html = render([task('Tarea A', today, before, { originalDay: after })]);
  assert.match(html, /1 de 1 completada/);
  assert.match(html, /Realizadas hoy · 0/);
  assert.match(html, /Fecha original/);
  assert.match(html, /Realizada ·/);
  assert.doesNotMatch(html, /Marcar realizada/);
});

test('Más de 100 pendientes y otras fechas siguen disponibles en el mismo recorrido', () => {
  const html = render([
    ...Array.from({ length: 101 }, (_, i) => task('Verificar ' + i)),
    task('Seguimiento', before), task('Revisar', after, null, { brand: 'muerdeme' }),
  ]);
  assert.match(html, /0 de 101 completadas/);
  assert.match(html, /Días anteriores · 1/);
  assert.match(html, /Próximos días · 1/);
  assert.match(html, /Marcar realizada · Revisar · Muérdeme/);
  assert.equal(html.match(/>Marcar realizada</g)?.length, 103);
});

test('Semana prioriza hoy y conserva el rastro de las tareas realizadas fuera del rango', () => {
  const html = render([
    task('Antes', before), task('Ahora'), task('Luego', after),
    task('Ya hecha', after, '2027-01-03'),
  ], { from: '2027-01-04', until: '2027-01-10', view: 'week' });
  assert.ok(html.indexOf('>Ahora<') < html.indexOf('>Antes<'));
  assert.match(html, /1 de 4 completadas/);
  assert.match(html, /Realizadas esta semana · 0/);
  assert.match(html, /Historial de tareas realizadas · 1/);
});

test('Período vacío muestra ambos selectores de fecha, navegación y ningún avance ficticio', () => {
  const html = render([], { view: 'period', from: '2027-01-01', until: '2027-01-31' });
  for (const view of ['today', 'week', 'period']) assert.ok(html.includes('/app/advisor/tasks?view=' + view));
  assert.match(html, /name="from" value="2027-01-01"/);
  assert.match(html, /name="until" value="2027-01-31"/);
  assert.match(html, /Sin tareas activas/);
  assert.doesNotMatch(html, /<progress|Marcar realizada|100 %/);
});
