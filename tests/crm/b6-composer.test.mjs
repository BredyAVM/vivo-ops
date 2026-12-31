import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { refreshAdvisorAsapSchedule } from '../../src/lib/orders/advisor-creation-schedule.ts';

const src = path => readFileSync(new URL('../../src/' + path, import.meta.url), 'utf8');
const compiled = ts.transpileModule(src('components/crm/B6OrderPreview.tsx'), {
  fileName: 'preview.tsx', compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const input = { clientId: 9, advisorId: 'advisor', totalUsd: 27, totalBs: 270,
  items: [{ productId: 41, qty: 1, lineTotalUsd: 27 }], extraFields: { schedule: { date: '2027-01-21' } } };
const offer = { memberId: 48, brand: 'vivo', title: 'Recuperación', condition: 'Desde USD 15',
  creditCents: 400, creditBsCents: 4000, reason: null };
function nodes(node, tag) {
  if (Array.isArray(node)) return node.flatMap(child => nodes(child, tag));
  if (!node?.props) return [];
  return [...(node.type === tag ? [node.props] : []), ...nodes(node.props.children, tag)];
}

// Isolate the real hook and JSX, substituting only browser clocks, the server
// action and the React scheduler. This does not stand in for a browser test.
function fixture({ enabled = true, delegated = false } = {}) {
  let state, cleanup, deps, timer, respond, reads = 0, focused = 0;
  const react = {
    useId: () => 'preview',
    useState(init) { state ??= init(); return [state, next => { state = next; }]; },
    useEffect(effect, next) {
      if (!deps || next.some((v, i) => v !== deps[i])) { cleanup?.(); deps = next; cleanup = effect(); }
    },
  };
  const api = { previewB6OrderAction: async data => respond(data) };
  const exports = {};
  runInNewContext(compiled, {
    exports, process: { env: { NEXT_PUBLIC_VIVO_B6_ORDER: enabled ? '1' : '0' } },
    require: name => ({ react, 'react/jsx-runtime': jsx, '@/lib/crm/b6-order-actions': api })[name],
    crypto: { randomUUID }, document: { getElementById: () => ({ scrollIntoView() {}, focus() { focused++; } }) },
    window: { setTimeout: fn => { timer = fn; }, clearTimeout: () => { timer = undefined; } },
  });
  return {
    render(data = input, saving = false) {
      return exports.useB6OrderPreview(() => { reads++; return data; }, saving, delegated);
    },
    async reply(value) { respond = typeof value === 'function' ? value : () => value; await timer(); },
    get reads() { return reads; }, get focused() { return focused; },
  };
}

test('Apagado, sin cliente y sin oferta mantienen el pedido normal y ocultan todo grupo', async () => {
  const off = fixture({ enabled: false });
  assert.equal(off.render().panel, null);
  assert.equal(off.reads, 0);
  const f = fixture();
  assert.equal(f.render(null).panel, null);
  assert.equal(f.render().validate(), false);
  assert.equal(f.focused, 1);
  await f.reply(null);
  const clear = f.render();
  assert.equal(clear.panel, null);
  assert.equal(clear.validate(), true);
  assert.equal(clear.netUsd(27), 27);
  assert.equal(clear.decision, undefined);
});

test('Asesor elige explícitamente, puede declinar y se invalida aunque vuelva al cliente anterior', async () => {
  const f = fixture();
  f.render();
  await f.reply(offer);
  const card = f.render();
  const html = renderToStaticMarkup(card.panel);
  assert.match(html, /Desde USD 15/);
  assert.match(html, /4\.00 \/ Bs 40\.00/);
  assert.doesNotMatch(html, /<input[^>]*\schecked\b|memberId|control|grupo/i);
  assert.equal(card.validate(), false);
  nodes(card.panel, 'input')[0].onChange();
  const applied = f.render();
  assert.deepEqual({ ...applied.decision }, { memberId: 48, creditCents: 400, creditBsCents: 4000, apply: true });
  assert.deepEqual([applied.netUsd(27), applied.netBs(270)], [23, 230]);
  nodes(applied.panel, 'input')[1].onChange();
  const declined = f.render();
  assert.equal(declined.decision.apply, false);
  assert.equal(declined.netUsd(27), 27);
  assert.equal(f.render({ ...input, clientId: 10 }).decision, undefined);
  assert.equal(f.render().decision, undefined);
  await f.reply(offer);
  assert.equal(f.render().decision, undefined);
});

test('Máster delegado conserva identificador al reintentar y revalida líneas, fecha y asesor', async () => {
  for (const change of [{ items: [{ productId: 42, qty: 1, lineTotalUsd: 27 }] }, { advisorId: 'different' },
    { extraFields: { schedule: { date: '2027-01-22' } } }]) {
    const f = fixture({ delegated: true });
    f.render();
    const entryId = randomUUID();
    await f.reply({ ...offer, brand: 'muerdeme', entryId, variantKey: 'double', creditCents: 200, creditBsCents: 2000 });
    nodes(f.render().panel, 'input')[0].onChange();
    const { decision } = f.render();
    assert.equal(decision.entryId, entryId);
    assert.equal(decision.variantKey, 'double');
    assert.match(decision.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(f.render(input, true).decision.requestId, decision.requestId);
    assert.equal(f.render().decision.requestId, decision.requestId);
    assert.equal(f.render({ ...input, ...change }).decision, undefined);
  }
});

test('Respuesta tardía, importe inválido y fallo de lectura nunca aplican un beneficio', async () => {
  const f = fixture();
  f.render();
  let resolve;
  const first = f.reply(() => new Promise(ok => { resolve = ok; }));
  const second = { ...input, clientId: 111 };
  f.render(second);
  await f.reply(null);
  resolve(offer);
  await first;
  assert.equal(f.render(second).panel, null);
  f.render(input);
  await f.reply({ ...offer, creditCents: 5000 });
  assert.equal(f.render().validate(), false);
  nodes(f.render().panel, 'button')[0].onClick();
  f.render();
  await f.reply(() => { throw new Error('internal'); });
  const failure = f.render();
  assert.doesNotMatch(renderToStaticMarkup(failure.panel), /internal/);
  nodes(failure.panel, 'button')[1].onClick();
  assert.equal(f.render().validate(), true);
  assert.equal(f.render().decision, undefined);
});

test('Reserva anterior sin sustitución y causa de inelegibilidad sin selección', async () => {
  for (const existing of [true, false]) {
    const f = fixture();
    const order = { ...input, orderId: 54 };
    f.render(order);
    await f.reply({ ...offer, existing, reason: 'Falta completar el mínimo' });
    const unavailable = f.render(order);
    assert.equal(unavailable.validate(), !existing);
    assert.equal(unavailable.decision, undefined);
    assert.match(renderToStaticMarkup(unavailable.panel), /Falta completar el mínimo/);
    assert.equal(nodes(unavailable.panel, 'input').length, 0);
  }
  const f = fixture({ delegated: true });
  const order = { ...input, orderId: 54 };
  f.render(order);
  await f.reply({ ...offer, existing: true });
  const applied = f.render(order);
  assert.equal(applied.decision.apply, true);
  assert.equal(applied.decision.requestId, undefined);
  assert.equal(nodes(applied.panel, 'input').length, 0);
});

test('Los compositores conservan HH:MM en ASAP y Máster exige titular explícito', () => {
  const advisor = src('app/app/advisor/new/AdvisorOrderComposer.tsx');
  const master = src('app/app/master/ops/MasterOpsOrderEditor.tsx');
  const loadPreview = (file, start, vars) => {
    const segment = file.slice(file.indexOf(start), file.indexOf('const displayedUsd = b6.netUsd'));
    const js = ts.transpileModule(segment + '\nb6;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return runInNewContext(js, { useB6OrderPreview: read => read(), loading: false, saving: false, ...vars });
  };
  const advisorInput = {
    selectedClient: {id: 9}, authUserId: 'a', availabilityTargetAt: 'fixture', draftItems: [{product_id: 4}],
    fxRateNumber: 10, isEditingOrder: false, existingOrderId: null, finalTotalUsd: 15, finalTotalBs: 150,
    fulfillment: 'pickup', isAsap: true, deliveryDate: '2027-01-07', deliveryHour12: '05',
    deliveryMinute: '09', deliveryAmPm: 'PM', from12hTo24h: () => '17:09', invoiceTaxPctNumber: 0,
    discountEnabled: false, draftItemSnapshots: [{}], effectiveDraftPricing: [{}], activeDraftId: null,
    persistableOrderDetailLines: () => [], refreshAdvisorAsapSchedule: schedule =>
      refreshAdvisorAsapSchedule(schedule, new Date('2027-01-08T00:35:22Z')),
  };
  const readAdvisor = args => loadPreview(advisor, 'function draftSchedule()', { ...advisorInput, ...args });
  assert.equal(readAdvisor().extraFields.schedule.time_24, '20:35');
  assert.equal(readAdvisor({isEditingOrder:true}).extraFields.schedule.time_24, '17:09');
  assert.equal(readAdvisor({isAsap:false}).extraFields.schedule.time_24, '17:09');
  const readMaster = args => loadPreview(master, 'const b6 = useB6OrderPreview', {
    isOpen: true, isCreateMode: true, fxRate: 10, totals: { totalUsd: 15, totalBs: 150 }, orderedItems: [{}],
    form: { source: 'advisor', attributedAdvisorUserId: 'a', selectedClientId: 9, deliveryHour12: '06',
      deliveryMinute: '07', deliveryAmPm: 'PM', deliveryDate: '2027-01-07', isAsap: true, ...args },
  });
  assert.equal(readMaster().extraFields.schedule.time_24, '18:07');
  assert.equal(readMaster({source: 'walk_in'}), null);
  assert.equal(readMaster({source: 'master'}), null);
  assert.equal(readMaster({attributedAdvisorUserId: ''}), null);
});
