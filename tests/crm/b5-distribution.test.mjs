import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quotas, asPercentages, distribute, applySwaps, reviewSwaps,
} from '../../src/lib/crm/play-group-distribution.ts';

const sizes = (...values) => values.map((value, i) => ({ id: String.fromCharCode(65 + i), value }));
const fixtures = n => Array.from({ length: n }, (_, i) => ({
  clientId: i + 1, advisorId: 'asesor-' + (i % 7), segment: 'perfil-' + (i % 5),
}));
const totals = (assignments, groups) => groups.map(({ id }) => assignments.filter(row => row.groupId === id).length);

function checkBalance(population, assignments, groups, target, divisor) {
  const lookup = new Map(assignments.map(a => [a.clientId, a.groupId]));
  assert.equal(lookup.size, population.length);
  assert.equal(assignments.length, population.length);
  for (const key of [c => c.advisorId, c => JSON.stringify([c.advisorId, c.segment])]) {
    for (const row of Map.groupBy(population, key).values()) {
      groups.forEach(({ id }, i) => {
        const observed = row.filter(c => lookup.get(c.clientId) === id).length;
        const expected = row.length * target[i] / divisor;
        assert.ok(observed === Math.floor(expected) || observed === Math.ceil(expected),
          'Desbalance de ' + id + ': ' + observed + ' frente a ' + expected);
      });
    }
  }
}

test('B5 · mayor resto sin redondear personas dos veces, empate por ID y 0 explícito', () => {
  assert.deepEqual(quotas(7, 'percent', sizes(33.33, 33.33, 33.34)), [2, 2, 3]);
  assert.deepEqual(quotas(101, 'percent', sizes(50, 0, 50)), [51, 0, 50]);
  assert.deepEqual(quotas(101, 'percent', sizes(50, 0, 50).reverse()), [50, 0, 51]);
  assert.deepEqual(quotas(10000, 'percent', sizes(0.01, 19.99, 80)), [1, 1999, 8000]);
  assert.deepEqual(quotas(0, 'count', sizes(0)), [0]);
  assert.deepEqual(distribute([], 'percent', sizes(100), 'corte'), []);
});

test('B5 · personas a porcentajes concilia 100, incluso si la conversión pierde precisión', () => {
  assert.deepEqual(asPercentages(sizes(1, 1, 1)), [33.34, 33.33, 33.33]);
  const input = sizes(1, 29999);
  const converted = asPercentages(input);
  assert.deepEqual(converted, [0, 100]);
  assert.notDeepEqual(quotas(30000, 'percent', sizes(...converted)), quotas(30000, 'count', input));
  assert.throws(() => asPercentages(sizes(0)), /personas/);
});

test('B5 · de 250 filtrados quedan 220, las exclusiones jamás entran ni completan cuotas', () => {
  const population = fixtures(250).slice(30);
  const groups = sizes(22, 0, 88, 110);
  const drawn = distribute(population, 'count', groups, 'vivo-corte-1');
  assert.deepEqual(drawn.map(row => row.clientId), population.map(c => c.clientId));
  assert.deepEqual(totals(drawn, groups), [22, 0, 88, 110]);
  checkBalance(population, drawn, groups, [22, 0, 88, 110], 220);
  assert.throws(() => distribute(population, 'count', sizes(25, 225), 'vivo-corte-1'), /total/);
});

test('B5 · observación, solo saludo u oferta común usan un único destino, sin imponer control', () => {
  for (const id of ['control', 'saludo', 'beneficio']) {
    const population = fixtures(57);
    const rows = distribute(population, 'percent', [{ id, value: 100 }], 'piloto');
    assert.deepEqual(rows, population.map(({ clientId }) => ({ clientId, groupId: id })));
  }
});

test('B5 · Muérdeme A–D con 800 registros ficticios y segmentación por asesor y perfil', () => {
  const population = fixtures(800);
  const groups = sizes(25, 25, 25, 25);
  const rows = distribute(population, 'percent', groups, 'md-1');
  assert.deepEqual(totals(rows, groups), [200, 200, 200, 200]);
  checkBalance(population, rows, groups, [25, 25, 25, 25], 100);
});

test('B5 · 50/50 en listas impares respeta mitades enteras de asesor y segmento', () => {
  const population = fixtures(221);
  const groups = sizes(50, 50);
  const rows = distribute(population, 'percent', groups, 'vivo-1');
  assert.deepEqual(totals(rows, groups), [111, 110]);
  checkBalance(population, rows, groups, [50, 50], 100);
});

test('B5 · reintentos y orden de carga conservan el sorteo privado original', () => {
  const population = fixtures(173);
  const groups = sizes(10, 20, 25, 25, 10, 10);
  const drawn = distribute(population, 'percent', groups, 'privada');
  const again = distribute(population.toReversed(), 'percent', groups.toReversed(), 'privada');
  assert.deepEqual(again, drawn);
  assert.notDeepEqual(distribute(population, 'percent', groups, 'otro-corte'), drawn);
  assert.deepEqual(population, fixtures(173));
  assert.ok(drawn.every(row => Object.keys(row).sort().join(',') === 'clientId,groupId'));
  assert.deepEqual(totals(drawn, groups), quotas(173, 'percent', groups));
  // A versioned example catches later changes that silently re-draw saved cuts.
  const snapshot = distribute(fixtures(17), 'percent', sizes(15, 15, 20, 50), 'v1');
  assert.equal(snapshot.map(row => row.groupId).join(''), 'DCBAADACDCDDBDBDD');
});

test('B5 · porcentajes con decimales y grupos pequeños conservan el total y cada cupo', () => {
  let state = 101;
  const draw = limit => ((state = Math.imul(state, 48271) >>> 0) % limit);
  for (let t = 0; t < 120; t++) {
    const n = 1 + draw(350);
    const population = fixtures(n).map(c => ({ ...c, advisorId: 'a' + draw(15), segment: 's' + draw(4) }));
    const cuts = [0, ...Array.from({ length: draw(9) }, () => draw(10001)), 10000].sort((a, b) => a - b);
    const groups = sizes(...cuts.slice(1).map((point, i) => (point - cuts[i]) / 100));
    const rows = distribute(population, 'percent', groups, 'seed' + t);
    assert.deepEqual(rows.map(row => row.clientId), population.map(c => c.clientId));
    assert.deepEqual(totals(rows, groups), quotas(n, 'percent', groups));
  }
});

test('B5 · carteras dispares, estratos unitarios y muchos grupos concilian márgenes simultáneamente', () => {
  for (let n = 1; n <= 250; n++) {
    const k = 1 + n % 11;
    const population = fixtures(n).map(c => c.clientId % 3 === 0 ? { ...c, advisorId: 'cartera-grande' } : c);
    const counts = Array(k).fill(0);
    for (let i = 0; i < n; i++) counts[(i * i + 3 * i + n) % k]++;
    const groups = sizes(...counts);
    const rows = distribute(population, 'count', groups, 'ficticia-' + n);
    assert.deepEqual(totals(rows, groups), counts);
    checkBalance(population, rows, groups, counts, n);
  }
});

test('B5 · formulario incompleto, tamaños inválidos, duplicados, estrato o semilla ausente se rechazan', () => {
  for (const [mode, groups] of [
    ['count', []], ['count', sizes(1.5, 0.5)], ['count', sizes(-1, 3)], ['count', sizes(2, null)],
    ['percent', sizes(50, 49.99)], ['percent', sizes(50, 50.01)], ['percent', sizes(99.999, 0.001)],
    ['percent', sizes(100, NaN)], ['percent', sizes('100')], ['percent', sizes(100, undefined)],
    ['other', sizes(2)], ['count', [...sizes(1), ...sizes(1)]], ['count', [{ id: ' ', value: 2 }]],
  ]) assert.throws(() => quotas(2, mode, groups));
  const first = fixtures(1)[0];
  assert.throws(() => distribute([first, first], 'count', sizes(2), 'seed'), /repetidos/);
  for (const changed of [{ clientId: 0 }, { clientId: 1.1 }, { advisorId: '' }, { segment: ' ' }]) {
    assert.throws(() => distribute([{ ...first, ...changed }], 'percent', sizes(100), 'seed'), /elegible/);
  }
  assert.throws(() => distribute([first], 'percent', sizes(100), ' '), /semilla/);
});

test('B5 · intercambios encadenados, motivo, trazabilidad original y repetición determinista', () => {
  const original = ['A', 'B', 'C'].map((groupId, index) => ({ groupId, clientId: index + 1 }));
  const swaps = [{ left: 1, right: 2, reason: '  Solicitud revisada  ' }, { left: 1, right: 3, reason: 'Ajuste final' }];
  const { assignments, audit } = reviewSwaps(original, swaps);
  assert.deepEqual(assignments.map(a => a.groupId), ['C', 'A', 'B']);
  assert.deepEqual(audit, [
    { left: 1, right: 2, reason: 'Solicitud revisada', leftBefore: 'A', rightBefore: 'B' },
    { ...swaps[1], leftBefore: 'B', rightBefore: 'C' },
  ]);
  assert.deepEqual(applySwaps(original, swaps), assignments);
  assert.deepEqual(applySwaps(original, [...swaps, ...swaps.toReversed()]), original);
  assert.deepEqual(original.map(a => a.groupId), ['A', 'B', 'C']);
});

test('B5 · un intercambio inválido rechaza el conjunto y deja el original intacto', () => {
  const original = ['A', 'A', 'B'].map((groupId, index) => ({ groupId, clientId: index + 1 }));
  const change = { left: 1, right: 3, reason: 'Ajuste' };
  assert.throws(() => applySwaps(original, [change, { ...change, reason: '  ' }]), /Justifica/);
  assert.throws(() => applySwaps(original, [{ ...change, right: 2 }]), /distintos/);
  assert.throws(() => applySwaps(original, [{ ...change, right: 4 }]), /pertenecer/);
  assert.throws(() => applySwaps([...original, original[0]], []), /repetidos/);
  assert.deepEqual(original.map(a => a.groupId), ['A', 'A', 'B']);
});
