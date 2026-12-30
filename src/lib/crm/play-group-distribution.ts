// Pure B5 calculations. Only the server supplies the private, immutable draw seed.
export type Candidate = { clientId: number; advisorId: string; segment: string };
export type GroupSize = { id: string; value: number };
export type Mode = 'count' | 'percent';
export type Assignment = { clientId: number; groupId: string };
export type Swap = { left: number; right: number; reason: string };
export type SwapAudit = Swap & { leftBefore: string; rightBefore: string };

const scale = 10_000;
const validKey = (value: string) => typeof value === 'string' && value !== '' && value.trim() === value;
const validId = (value: number) => Number.isSafeInteger(value) && value > 0;
const compareId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function weights(mode: Mode, groups: GroupSize[]) {
  if (!Array.isArray(groups) || !groups.length) throw new Error('Define al menos un grupo.');
  if (mode !== 'count' && mode !== 'percent') throw new Error('Elige personas o porcentajes.');
  const seen = new Set<string>();
  const units: number[] = [];
  for (const group of groups) {
    if (!group || !validKey(group.id) || seen.has(group.id)) throw new Error('Falta el identificador de un grupo o está repetido.');
    seen.add(group.id);
    const value = group.value;
    if (mode === 'count') {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Indica un número entero de personas por grupo, desde cero.');
      units.push(value);
    } else {
      const points = Math.round(value * 100);
      if (!Number.isFinite(value) || value < 0 || value > 100 || points / 100 !== value) {
        throw new Error('Cada porcentaje debe estar entre 0 y 100 y tener hasta dos decimales.');
      }
      units.push(points);
    }
  }
  return units;
}

// Hamilton rounding. Equal remainders follow the immutable ID, never input order.
function apportion(total: number, groups: GroupSize[], units: number[], divisor: number) {
  const denominator = BigInt(divisor);
  const products = units.map(unit => BigInt(unit) * BigInt(total));
  const sizes = products.map(product => Number(product / denominator));
  const extra = sizes.reduce((left, count) => left - count, total);
  const rank = products.map((product, i) => ({ i, rem: Number(product % denominator) }));
  rank.sort((a, b) => b.rem - a.rem || compareId(groups[a.i], groups[b.i]));
  for (const { i } of rank.slice(0, extra)) sizes[i]++;
  return sizes;
}

export function quotas(total: number, mode: Mode, groups: GroupSize[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('El total de elegibles debe ser un entero desde cero.');
  const units = weights(mode, groups);
  const sum = units.reduce((a, b) => a + b, 0);
  if (mode === 'count') {
    if (sum !== total) throw new Error('Las personas asignadas deben sumar el total de elegibles.');
    return units;
  }
  if (sum !== scale) throw new Error('Los porcentajes deben sumar 100 %.');
  return apportion(total, groups, units, scale);
}

// Display conversion only. Keep counts authoritative if the audience cannot
// round-trip through percentages with two decimal places.
export function asPercentages(groups: GroupSize[]): number[] {
  const counts = weights('count', groups);
  const total = counts.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total) || total === 0) throw new Error('Se necesita una lista con personas para convertir a porcentajes.');
  return apportion(scale, groups, counts, total).map(points => points / 100);
}

// Same deterministic Fisher-Yates streams as the previous three-way allocator.
function shuffle<T>(items: T[], seed: string, scope: string, key = '') {
  const material = JSON.stringify([seed, scope, key]);
  let state = 0x811c9dc5;
  for (let i = 0; i < material.length; i++) state = Math.imul(state ^ material.charCodeAt(i), 0x01000193);
  function draw() {
    state = (state + 0x9e3779b9) | 0;
    let x = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
    return (x ^ (x >>> 15)) >>> 0;
  }
  for (let size = items.length; size > 1; size--) {
    const limit = Math.floor(0x100000000 / size) * size;
    let value = draw();
    while (value >= limit) value = draw();
    const i = value % size;
    [items[i], items[size - 1]] = [items[size - 1], items[i]];
  }
  return items;
}

type Edge = { to: number; free: number; back: number };

// Route only the residual people left after rounding down. Reverse edges let
// a later, constrained row claim a slot without changing any frozen totals.
class Remainders {
  private edges: Edge[][] = [];
  node() { return this.edges.push([]) - 1; }

  link(from: number, to: number, free: number) {
    const edge = { to, free, back: this.edges[to].length };
    this.edges[to].push({ to: from, free: 0, back: this.edges[from].length });
    this.edges[from].push(edge);
    return edge;
  }

  fill(source: number, sink: number, required: number) {
    while (required > 0) {
      const level = this.edges.map(() => -1);
      level[source] = 0;
      const queue = [source];
      for (const v of queue) {
        for (const e of this.edges[v]) {
          if (e.free && level[e.to] < 0) {
            level[e.to] = level[v] + 1;
            queue.push(e.to);
          }
        }
      }
      if (level[sink] < 0) return false;
      const cursor = this.edges.map(() => 0);
      const send = (v: number, amount: number): number => {
        if (v === sink) return amount;
        const row = this.edges[v];
        for (; cursor[v] < row.length; cursor[v]++) {
          const e = row[cursor[v]];
          if (!e.free || level[e.to] !== level[v] + 1) continue;
          const used = send(e.to, Math.min(amount, e.free));
          if (used) {
            e.free -= used;
            this.edges[e.to][e.back].free += used;
            return used;
          }
        }
        return 0;
      };
      let used;
      while ((used = send(source, required)) > 0) required -= used;
    }
    return true;
  }
}

type Stratum = { advisorId: string; key: string; clients: number[] };
type Target = { id: string; count: number; weight: number };

// Each segment and each advisor can round each target up by at most one.
// The flow from segment -> advisor/group -> group respects both margins.
function balancedCounts(rows: Stratum[], targets: Target[], divisor: number, seed: string) {
  const flow = new Remainders();
  const source = flow.node(), sink = flow.node();
  const columns = targets.map(({ count }) => ({ node: flow.node(), remaining: count }));
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.advisorId, (totals.get(row.advisorId) ?? 0) + row.clients.length);
  const advisors = new Map<string, typeof columns>();
  for (const [advisor, size] of totals) {
    advisors.set(advisor, targets.map(({ weight }, i) => {
      const node = flow.node();
      const remaining = Math.floor(size * weight / divisor);
      columns[i].remaining -= remaining;
      if (size * weight % divisor) flow.link(node, columns[i].node, 1);
      return { node, remaining };
    }));
  }
  if (columns.some(column => column.remaining < 0)) return null;
  for (const column of columns) flow.link(column.node, sink, column.remaining);

  let required = 0;
  const matrix = rows.map(({ clients, key, advisorId }) => {
    const node = flow.node();
    const advisor = advisors.get(advisorId)!;
    let extra = clients.length;
    const cells = targets.map(({ weight }, i) => {
      const numerator = clients.length * weight;
      const floor = Math.floor(numerator / divisor);
      extra -= floor;
      advisor[i].remaining -= floor;
      return { i, floor, remainder: numerator % divisor, edge: null as Edge | null };
    });
    required += extra;
    flow.link(source, node, extra);
    const options = shuffle(cells.filter(cell => cell.remainder), seed, 'local', key);
    options.sort((a, b) => b.remainder - a.remainder);
    for (const cell of options) cell.edge = flow.link(node, advisor[cell.i].node, 1);
    return cells;
  });
  for (const advisor of advisors.values()) {
    for (const cell of advisor) flow.link(cell.node, sink, cell.remaining);
  }
  if (!flow.fill(source, sink, required)) return null;
  return matrix.map(row => row.map(cell => cell.floor + Number(cell.edge?.free === 0)));
}

export function distribute(candidates: Candidate[], mode: Mode, groups: GroupSize[], seed: string): Assignment[] {
  if (!validKey(seed)) throw new Error('Falta la semilla privada del reparto.');
  if (!Array.isArray(candidates)) throw new Error('Lista de elegibles inválida.');
  const counts = quotas(candidates.length, mode, groups);
  const targets = groups.map(({ id, value }, i) => ({
    id, count: counts[i], weight: mode === 'percent' ? Math.round(value * 100) : value,
  })).filter(target => target.count > 0).sort(compareId);
  const seen = new Set<number>();
  const strata = new Map<string, Stratum>();
  for (const c of candidates) {
    if (!c || !validId(c.clientId) || !validKey(c.advisorId) || !validKey(c.segment)) {
      throw new Error('Comprueba el identificador, asesor y segmento de cada elegible.');
    }
    if (seen.has(c.clientId)) throw new Error('La lista contiene clientes repetidos.');
    seen.add(c.clientId);
    const key = JSON.stringify([c.advisorId, c.segment]);
    const row = strata.get(key) ?? { key, advisorId: c.advisorId, clients: [] };
    row.clients.push(c.clientId);
    strata.set(key, row);
  }
  if (!candidates.length) return [];
  const rows = shuffle([...strata.keys()].sort(), seed, 'strata').map(key => strata.get(key)!);
  // Prefer requested proportions. If the rounded global margins are incompatible
  // with local rounding, balance against the exact integer quotas instead.
  const matrix = mode === 'percent' && targets.reduce((sum, t) => sum + t.weight, 0) === scale
    ? balancedCounts(rows, targets, scale, seed) : null;
  const sizes = matrix ?? balancedCounts(rows, targets.map(t => ({ ...t, weight: t.count })), candidates.length, seed);
  if (!sizes) throw new Error('No se pudieron conciliar las cuotas por cartera y segmento.');
  const result: Assignment[] = [];
  rows.forEach(({ clients, key }, row) => {
    shuffle(clients.sort((a, b) => a - b), seed, 'members', key);
    let index = 0;
    sizes[row].forEach((size, i) => {
      for (let n = 0; n < size; n++) result.push({ clientId: clients[index++], groupId: targets[i].id });
    });
  });
  return result.sort((a, b) => a.clientId - b.clientId);
}

// Replay against the immutable original. The server checks the draft version,
// lock and actor and records each exchange with its timestamp in one transaction.
export function reviewSwaps(original: Assignment[], swaps: Swap[]) {
  if (!Array.isArray(original) || !Array.isArray(swaps)) throw new Error('Reparto o ajustes inválidos.');
  const members = new Map<number, string>();
  for (const row of original) {
    if (!row || !validId(row.clientId) || !validKey(row.groupId) || members.has(row.clientId)) {
      throw new Error('El reparto original contiene datos inválidos o repetidos.');
    }
    members.set(row.clientId, row.groupId);
  }
  const audit: SwapAudit[] = [];
  for (const swap of swaps) {
    if (!swap || typeof swap.reason !== 'string' || !swap.reason.trim()) throw new Error('Justifica cada intercambio.');
    const { left, right } = swap;
    const leftBefore = members.get(left), rightBefore = members.get(right);
    if (!leftBefore || !rightBefore) throw new Error('Ambos clientes deben pertenecer al reparto.');
    if (leftBefore === rightBefore) throw new Error('Elige dos clientes de grupos distintos.');
    audit.push({ left, right, leftBefore, rightBefore, reason: swap.reason.trim() });
    members.set(left, rightBefore);
    members.set(right, leftBefore);
  }
  return { assignments: Array.from(members, ([clientId, groupId]) => ({ clientId, groupId })), audit };
}

export function applySwaps(original: Assignment[], swaps: Swap[]): Assignment[] {
  return reviewSwaps(original, swaps).assignments;
}
