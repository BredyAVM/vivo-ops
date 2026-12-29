import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const file = new URL('../../src/app/app/admin/negocio/tareas/Planner.tsx', import.meta.url);
const source = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: 'Planner.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const date = '2027-01-04';
const agenda = {
  today: date, from: date, until: '2027-01-10', view: 'week',
  advisors: [{ id: 'a', name: 'Asesor de prueba' }], tasks: [],
};
const task = {
  advisor: 'a', brand: 'vivo', kind: 'followup', day: date, originalDay: date,
  title: 'Revisar pendientes', status: 'open', version: 1, reason: null, doneDay: null, doneAt: null,
};

function component({ react = React, saveDailyTask, router = {} } = {}) {
  const modules = {
    'react/jsx-runtime': jsx, react, 'next/navigation': { useRouter: () => router },
    '@/app/app/daily-task-actions': { saveDailyTask },
  };
  const exports = {};
  runInNewContext(source, {
    exports, require: key => modules[key], crypto,
    FormData: class { constructor(fields) { this.get = key => fields[key]; } },
  });
  return exports.default;
}
const render = data => renderToStaticMarkup(React.createElement(component(), { data }));

test('Carga conjunta completa, sin retirar pendientes de la otra marca ni incluir completadas', () => {
  const tasks = Array.from({ length: 101 }, (_, i) => ({ ...task, id: String(i), brand: i % 2 ? 'vivo' : 'muerdeme' }));
  tasks.push({ ...task, id: 'fuera', day: '2027-01-11' },
    { ...task, id: 'retirada', status: 'withdrawn', reason: 'Cambio de prioridad' },
    { ...task, id: 'hecha', status: 'done', originalDay: '2027-01-08', doneDay: '2027-01-03', doneAt: '2027-01-03T19:00:00Z' });
  const html = render({ ...agenda, tasks });
  assert.match(html, /101 pendientes"/);
  assert.match(html, /fuera del período \(1\)/);
  assert.match(html, /VIVO Fritos/);
  assert.match(html, /Muérdeme/);
  assert.match(html, /Original [^<]*8/);
  assert.match(html, /Realizada [^<]*3/);
  assert.match(html, /Cambio de prioridad/);
  assert.equal(html.match(/>Reprogramar</g).length, 101);
  assert.equal(html.match(/>Retirar</g).length, 101);
  assert.doesNotMatch(html, />Completar<|type="time"/);
});

test('Sin asesores activos se deshabilita el alta y se conserva el historial con texto escapado', () => {
  const html = render({ ...agenda, advisors: [], tasks: [{ ...task, id: 'a1', title: '<script>prueba</script>' }] });
  assert.match(html, /No hay asesores activos/);
  assert.match(html, /<fieldset disabled/);
  assert.match(html, /Asesor inactivo/);
  assert.match(html, /&lt;script&gt;/);
});

test('Un doble clic genera una solicitud. Reintentar conserva su ID y un alta posterior usa otro', async () => {
  // Simulamos el transporte interrumpido, sin ejecutar una acción del servidor.
  let pending;
  let firstState = true;
  const sent = [];
  const Planner = component({
    react: {
      useState: value => {
        const current = firstState ? agenda.advisors[0].id : value;
        firstState = false;
        return [current, () => {}];
      },
      useTransition: () => [false, fn => { pending = fn(); }],
      useRef: current => ({ current }),
    },
    saveDailyTask: async input => {
      sent.push(input);
      if (sent.length === 1) throw new Error('Respuesta perdida');
      return { ok: true, message: 'OK' };
    },
    router: { refresh() {} },
  });
  function findForm(node) {
    if (node?.type === 'form' && node.props.method === 'post') return node;
    return React.Children.toArray(node?.props?.children).map(findForm).find(Boolean);
  }
  const form = findForm(Planner({ data: agenda }));
  const submit = () => form.props.onSubmit({ preventDefault() {}, currentTarget: { title: 'Revisar pendientes', brand: 'vivo', kind: 'other' } });
  submit();
  submit();
  await pending;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].advisor, agenda.advisors[0].id);
  assert.equal(sent[0].op, 'create');
  assert.equal(sent[0].day, date);
  submit();
  await pending;
  assert.equal(sent[0].requestId, sent[1].requestId);
  submit();
  await pending;
  assert.notEqual(sent[1].requestId, sent[2].requestId);
});
