import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as contract from '../../src/lib/first-contact/contract.ts';

const compile = file => ts.transpileModule(
  readFileSync(new URL('../../src/components/first-contact/' + file, import.meta.url), 'utf8'),
  { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } },
).outputText;
const component = compile('FirstContact.tsx');
const server = compile('actions.ts');
const scope = { team: 'advisor', clientId: 27, brand: 'vivo' };
const blank = { version: randomUUID(), revision: 0, canCorrect: false, canLink: false, pending: null, linked: false, answer: null };
const answer = { who: 'client', channel: 'whatsapp', origin: 'referral', kind: 'spontaneous', occurred: '2025-11-01T15:03' };
const saved = { ...blank, canCorrect: true, canLink: true, revision: 1, pending: randomUUID(), answer };

function load(code, mocks, env = {}) {
  const exports = {};
  const modules = { ...mocks, '@/lib/first-contact/contract': contract };
  runInNewContext(code, {
    crypto, exports, process: { env }, URLSearchParams, require: id => modules[id],
    FormData: class { constructor(data) { this.get = key => data[key] ?? null; } },
  });
  return exports;
}

function find(node, condition) {
  if (condition(node)) return node;
  return React.Children.toArray(node?.props?.children).map(child => find(child, condition)).find(Boolean);
}

// React JSX and handlers with synthetic hook storage and a controlled transport.
function profile(firstContact, orderHref = '/app/advisor/new?client=27&playMember=31') {
  const slots = [];
  let index = 0;
  const react = {
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], value => { slots[slot] = value; }];
    },
    useRef(current) { return slots[index++] ??= { current }; },
  };
  const View = load(component, {
    react, 'react/jsx-runtime': jsx, './actions': { firstContact },
    'next/link': { default: ({ href, children }) => React.createElement('a', { href }, children) },
  }).default;
  const render = () => { index = 0; return View({ clientId: 27, orderHref }); };
  return {
    html: () => renderToStaticMarkup(render()),
    click: label => find(render(), n => n?.type === 'button' && n.props.children === label).props.onClick(),
    submit: data => find(render(), n => n?.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: data }),
    href: () => find(render(), n => n?.props?.href)?.props.href,
  };
}

test('Ficha opcional por marca, sin consultas iniciales ni respuestas preseleccionadas', async () => {
  const calls = [];
  const view = profile(async (s, c) => { calls.push([s, c]); return blank; });
  assert.match(view.html(), /Primer contacto sin pedido/);
  assert.equal(calls.length, 0);
  await view.click('Muérdeme');
  assert.deepEqual(structuredClone(calls), [[{ ...scope, brand: 'muerdeme' }, null]]);
  const html = view.html();
  assert.match(html, /¿Quién inició el contacto\?/);
  assert.match(html, /El cliente.*El asesor/);
  assert.equal(html.match(/type="radio"/g).length, 2);
  assert.doesNotMatch(html, / checked=""|grupo de control|jugada|puntos/i);
  assert.match(html, /type="datetime-local"/);
  for (const invalid of [{ who: '' }, { who: 'unknown' }, { channel: 'unknown' }, { occurred: '2099-11-01T15:03' }]) {
    await view.submit({ ...answer, ...invalid });
  }
  assert.equal(calls.length, 1);
});

test('Doble toque, respuesta perdida y reintento conservan una sola referencia', async () => {
  const calls = [];
  const view = profile(async (s, change) => {
    if (!change) return blank;
    calls.push(change);
    if (calls.length === 1) throw new Error('desconexión');
    return saved;
  });
  await view.click('VIVO Fritos');
  await Promise.all([view.submit(answer), view.submit(answer)]);
  assert.equal(calls.length, 1);
  assert.ok(contract.isChange(calls[0]));
  assert.deepEqual(structuredClone(calls[0].answer), answer);
  await view.click('Reintentar registro');
  assert.equal(calls[0], calls[1]);
  assert.match(view.html(), /Contacto guardado/);
  const params = new URL(view.href(), 'https://example.invalid').searchParams;
  assert.deepEqual(Object.fromEntries(params), { client: '27', playMember: '31', contactBrand: 'vivo', contactRef: saved.pending });
});

test('Conversación anterior diferenciada de la nueva y corrección con motivo', async () => {
  const calls = [];
  const view = profile(async (s, c) => { if (c) calls.push(c); return saved; });
  await view.click('VIVO Fritos');
  view.click('Otra conversación');
  assert.match(view.html(), /Conversación anterior/);
  assert.doesNotMatch(view.html(), / checked=""|value="2025-11-01T15:03"/);
  view.click('Cancelar');
  view.click('Corregir registro');
  await view.submit({ ...answer, who: 'advisor', reason: ' ' });
  assert.equal(calls.length, 0);
  await view.submit({ ...answer, who: 'advisor', reason: 'Revisé el saludo' });
  assert.equal(calls[0].action, 'correct');
  assert.equal(calls[0].revision, 1);
  assert.equal(calls[0].answer.who, 'advisor');
  assert.equal(calls[0].reason, 'Revisé el saludo');
});

test('Muérdeme conserva el cliente sin arrastrar la Jugada VIVO ni la respuesta', async () => {
  const view = profile(async () => saved);
  await view.click('Muérdeme');
  const params = new URL(view.href(), 'https://example.invalid').searchParams;
  assert.deepEqual(Object.fromEntries(params), { client: '27', contactBrand: 'muerdeme', contactRef: saved.pending });
});

test('La ficha no ofrece otro pedido con reserva o con conversación ya vinculada', async () => {
  for (const view of [
    profile(async () => saved, null),
    profile(async () => ({ ...saved, linked: true, pending: null, canLink: false })),
  ]) {
    await view.click('VIVO Fritos');
    assert.equal(view.href(), undefined);
    assert.match(view.html(), /Otra conversación/);
  }
});

test('Página de cartera sin Jugada conserva Crear pedido y solo muestra la opción al asesor con la función encendida', async () => {
  const playWork = await import('../../src/lib/daily-tasks/play-work.ts');
  const data = { client: {}, metrics: {}, classification: {}, recent_activity: [], pending_orders: [] };
  const roles = ['advisor'];
  const env = {};
  const supabase = {
    rpc: async name => {
      if (name === 'advisor_contact_enabled_v1') return { data: true };
      assert.equal(name, 'crm_advisor_client_profile_v1');
      return { data };
    },
    from: () => ({
      select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return { data: [] }; },
    }),
  };
  const common = { 'react/jsx-runtime': jsx, react: React, 'next/link': { default: 'a' } };
  const View = load(component, { ...common, './actions': {} }).default;
  const Page = load(compile('../../app/app/advisor/clients/[id]/page.tsx'), {
    '@/lib/daily-tasks/play-work': playWork,
    ...common, '@/lib/auth': { getAuthContext: async () => ({ roles, user: { id: 'a' }, supabase }) },
    '@/lib/phone/normalize-phone': { normalizePhoneDetailed: () => ({}) },
    '@/components/first-contact/FirstContact': { default: View },
    '../../advisor-ui': { PageIntro: () => null, MetricCard: () => null, SectionCard: () => null, EmptyBlock: () => null },
  }, env).default;
  const html = async () => renderToStaticMarkup(await Page({ params: { id: '27' } }));
  const disabled = await html();
  assert.match(disabled, /href="\/app\/advisor\/new\?client=27"/);
  assert.doesNotMatch(disabled, /Primer contacto/);
  env.VIVO_FIRST_CONTACT = '1';
  assert.match(await html(), /Primer contacto sin pedido/);
  roles[0] = 'master';
  assert.equal(await html(), disabled);
});

test('Acción directa solo con interruptor y rol Asesor. Rechaza campos extra y respuestas de RPC no autorizadas', async () => {
  let actor = null;
  const calls = [];
  let reply = { data: blank, error: null };
  const supabase = { rpc: async (...args) => { calls.push(args); return reply; } };
  const env = {};
  const { firstContact } = load(server, { '@/lib/auth': { getAuthContext: async () => actor } }, env);
  actor = { roles: ['advisor'], supabase };
  assert.equal(await firstContact(scope, null), null);
  env.VIVO_FIRST_CONTACT = '1';
  for (const session of [null, ...['master', 'admin', 'counter'].map(role => ({ roles: [role], supabase }))]) {
    actor = session;
    assert.equal(await firstContact(scope, null), null);
  }
  actor = { roles: ['advisor'], supabase };
  for (const invalid of [{ team: 'counter' }, { orderId: 2 }, { clientId: -1 }, { actor: 'other' }]) {
    assert.equal(await firstContact({ ...scope, ...invalid }, null), null);
  }
  const change = { action: 'create', reason: '', reference: randomUUID(), version: blank.version, revision: 0, answer };
  assert.equal(await firstContact(scope, { ...change, answer: { ...answer, channel: 'unknown' } }), null);
  assert.equal(calls.length, 0);
  assert.equal(await firstContact(scope, null), blank);
  assert.deepEqual(structuredClone(calls), [['crm_first_contact_v1', { p_scope: scope, p_change: null }]]);
  reply = { data: { ...blank, group: 'secret' }, error: null };
  assert.equal(await firstContact(scope, null), null);
  reply = { data: saved, error: { message: 'otra cartera' } };
  assert.equal(await firstContact(scope, change), null);
  reply = { data: saved, error: null };
  assert.equal(await firstContact(scope, change), saved);
});
