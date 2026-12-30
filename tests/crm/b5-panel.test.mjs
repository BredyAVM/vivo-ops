import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as distribution from '../../src/lib/crm/play-group-distribution.ts';
import * as plan from '../../src/lib/crm/play-group-plan.ts';
import * as messages from '../../src/lib/crm/play-message.ts';
import * as coupon from '../../src/lib/crm/coupon.ts';

const source = new URL('../../src/app/app/master/plays/PlayGroupPanel.tsx', import.meta.url);
const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: 'PlayGroupPanel.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function load(react) {
  const exports = {};
  const modules = {
    react, 'react/jsx-runtime': jsx, '@/lib/crm/play-group-distribution': distribution,
    '@/lib/crm/play-group-plan': plan, '@/lib/crm/play-message': messages, '@/lib/crm/coupon': coupon,
  };
  runInNewContext(compiled, { exports, Error, require: id => modules[id] });
  return exports.default;
}

const audience = Array.from({ length: 220 }, (_, i) => ({
  clientId: i + 1, clientName: 'Ficha ' + (i + 1), advisorName: 'Equipo ' + (i % 5),
  advisorId: 'a' + (i % 5), segment: 'Segmento ' + (i % 3),
}));
const products = ['Doble', 'Papas', 'Coca-Cola bombita de 355 ml'].map((name, i) => ({
  id: i + 1, name, referenceValueUsd: 4, referenceAdvisorCostUsd: 1, referenceCompanyCostUsd: 3,
}));
const defaults = { seed: 'sintetica', audience, initialPlan: null, brand: 'vivo', busy: false, products };

// Run the panel and its handlers using isolated hook storage. No network, real customers or database.
function panel(extra = {}) {
  const saved = [];
  const props = { ...defaults, onSave: async input => saved.push(input), ...extra };
  const slots = [];
  let i;
  const View = load({
    useState(initial) {
      const slot = i++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], next => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
    },
    useRef(current) { return slots[i++] ??= { current }; },
  });
  const render = () => { i = 0; return View(props); };
  function walk(node) {
    if (!React.isValidElement(node)) return [];
    if (typeof node.type === 'function') return walk(node.type(node.props));
    return [node, ...React.Children.toArray(node.props.children).flatMap(walk)];
  }
  const all = type => walk(render()).filter(n => n.type === type);
  const label = (name, index) => all('label').filter(n => React.Children.toArray(n.props.children)
    .filter(x => !React.isValidElement(x)).join('').trim() === name)[index];
  const field = (name, index = 0) => {
    const input = walk(label(name, index)).find(n => ['input', 'textarea', 'select'].includes(n.type));
    assert.ok(input, name + ' ' + index);
    return input.props;
  };
  const button = (name, index = 0) => all('button').filter(n => n.props.children === name || n.props['aria-label'] === name)[index]?.props;
  return {
    saved, field, button, props,
    click(name, index) {
      const action = button(name, index);
      assert.ok(action, name);
      assert.ok(!action.disabled, name + ' deshabilitado');
      return action.onClick();
    },
    change(name, value, index) {
      const input = field(name, index);
      assert.ok(!input.disabled);
      input.onChange({ target: { value: String(value), valueAsNumber: Number(value), checked: !!value } });
    },
    html: () => renderToStaticMarkup(render()),
  };
}

test('Render de React · lista vacía, estado ocupado y edición inicial privada', () => {
  const Panel = load(React);
  const render = extra => renderToStaticMarkup(React.createElement(Panel, { ...defaults, ...extra }));
  assert.match(render({ audience: [] }), /No quedan personas/);
  assert.match(render({ busy: true }), /<fieldset disabled/);
  assert.match(render(), /Borrador privado/);
  assert.doesNotMatch(render(), /Compartir|Enviar|whatsapp:|wa\.me/);
});

test('Solo observación al 100 % limpia mensaje y productos, admite reintento sin duplicar envío', async () => {
  const calls = [];
  const v = panel({ onSave: async input => { calls.push(input); if (calls.length === 1) throw Error('Reintenta'); } });
  v.change('Modalidad', 'benefit');
  v.click('Agregar producto');
  v.change('Producto 1', 1);
  v.change('Mensaje del grupo', 'Texto');
  v.change('Modalidad', 'control');
  assert.match(v.html(), /Solo observación/);
  v.click('Revisar reparto');
  assert.doesNotMatch(v.html(), /Texto|Agregar producto/);
  const click = v.button('Guardar distribución').onClick;
  await Promise.all([click(), click()]);
  assert.equal(calls.length, 1);
  assert.match(v.html(), /Reintenta/);
  await v.click('Guardar distribución');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].groups[0].benefits.length, 0);
  assert.equal(calls[1].groups[0].message, '');
  assert.ok(v.button('Guardar distribución').disabled);
});

test('220 elegibles · 10/30/60 con dos mensajes distintos, equivalencia, paginación y revisión por asesor', async () => {
  const v = panel();
  v.change('Modalidad', 'control');
  v.change('Porcentaje del grupo', '10,00');
  assert.ok(v.button('Revisar reparto').disabled);
  assert.match(v.html(), /198 personas/);
  v.click('+ Agregar grupo');
  v.change('Porcentaje del grupo', '30', 1);
  v.change('Mensaje del grupo', 'Hola {nombre}');
  v.click('+ Agregar grupo');
  v.change('Mensaje del grupo', 'Buen día [Nombre]', 1);
  assert.match(v.html(), /Hola Ana/);
  v.change('Número de personas', true);
  assert.deepEqual([0, 1, 2].map(i => v.field('Personas', i).value), ['22', '66', '132']);
  v.click('Revisar reparto');
  assert.match(v.html(), /Equipo 1 · Segmento 2/);
  v.click('Siguiente');
  assert.match(v.html(), /21–40 de 220/);
  v.change('Buscar cliente o asesor', 'Ficha 220');
  assert.match(v.html(), /Ficha 220/);
  await v.click('Guardar distribución');
  assert.equal(v.saved[0].groups.filter(g => g.kind === 'contact').length, 2);
  assert.equal(v.saved[0].mode, 'count');
});

test('Muérdeme · dos ofertas, una de dos productos, contacto y control. No se ofrece cupón VIVO', async () => {
  const v = panel({ brand: 'muerdeme' });
  for (let i = 0; i < 4; i++) {
    if (i) v.click('+ Agregar grupo');
    v.change('Porcentaje del grupo', '25', i);
    v.change('Modalidad', ['benefit', 'benefit', 'contact', 'control'][i], i);
    if (i < 3) v.change('Mensaje del grupo', 'Texto ' + i, i);
    if (i < 2) {
      v.click('Agregar producto', i);
      v.change('Producto 1', 1 + i, i);
    }
  }
  v.click('Agregar producto', 1);
  v.change('Producto 2', 3);
  assert.doesNotMatch(v.html(), /Cupón VIVO/);
  v.click('Revisar reparto');
  assert.match(v.html(), /Papas .*Coca-Cola bombita de 355 ml/);
  await v.click('Guardar distribución');
  assert.deepEqual(Array.from(v.saved[0].groups, g => g.benefits.length), [1, 2, 0, 0]);
});

test('Cambiar dos personas exige motivo y preserva cuotas, semilla y revisión al reabrir', async () => {
  const members = audience.slice(0, 2);
  const v = panel({ audience: members });
  v.change('Porcentaje del grupo', '50');
  v.change('Mensaje del grupo', 'Hola');
  v.click('+ Agregar grupo');
  v.change('Modalidad', 'control', 1);
  v.click('Revisar reparto');
  v.click('Intercambiar Ficha 1 · #1');
  assert.ok(v.button('Guardar distribución').disabled);
  v.click('Intercambiar Ficha 2 · #2');
  assert.ok(v.button('Aplicar intercambio').disabled);
  v.change('Motivo del intercambio', '  Ajuste ficticio  ');
  v.click('Aplicar intercambio');
  await v.click('Guardar distribución');
  const initialPlan = v.saved[0];
  assert.equal(initialPlan.swaps[0].reason, 'Ajuste ficticio');
  const reopened = panel({ audience: members, initialPlan });
  assert.ok(reopened.field('Porcentaje del grupo').disabled);
  reopened.click('Revisar reparto');
  assert.match(reopened.html(), /Ajuste ficticio/);
  assert.match(reopened.html(), /Original/);
});

test('Saludo y oferta sin control · exige textos y controla variables, exceso y productos ausentes', async () => {
  const v = panel();
  v.change('Número de personas', true);
  v.change('Personas', '221');
  assert.match(v.html(), /Exceso/);
  v.change('Personas', '210');
  v.click('+ Agregar grupo');
  v.click('Revisar reparto');
  assert.match(v.html(), /Completa el mensaje/);
  v.change('Mensaje del grupo', 'Hola {beneficio}');
  v.change('Modalidad', 'benefit', 1);
  v.change('Mensaje del grupo', 'Oferta {beneficio}', 1);
  v.click('Agregar producto');
  v.change('Producto 1', 1);
  v.click('Revisar reparto');
  assert.match(v.html(), /Quita la variable/);
  v.change('Mensaje del grupo', 'Hola');
  v.props.products = [];
  v.click('Revisar reparto');
  assert.match(v.html(), /productos disponibles/);
  assert.equal(v.saved.length, 0);
});

test('Cupón VIVO conserva el aporte pendiente y rechaza un aporte superior al límite', async () => {
  const v = panel();
  v.change('Modalidad', 'benefit');
  v.change('Tipo de beneficio', 'coupon');
  v.change('Mensaje del grupo', 'Oferta {beneficio}');
  v.change('Límite compartido USD', 4);
  v.change('Aporte máximo del asesor USD', 5);
  v.click('Revisar reparto');
  assert.match(v.html(), /Revisa el cupón/);
  v.change('Aporte máximo del asesor USD', '');
  v.click('Revisar reparto');
  await v.click('Guardar distribución');
  assert.equal(v.saved[0].groups[0].coupon.advisorContributionUsd, null);
  assert.equal(v.saved[0].groups[0].coupon.costsReviewed, false);
});
