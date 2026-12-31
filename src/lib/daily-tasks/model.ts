import { addDateKeyDays, buildAdminFinancePeriod, getCaracasDateKey } from '../admin-finance/period.ts';

export type Task = {
  id: string;
  advisor: string;
  brand: 'vivo' | 'muerdeme';
  kind: 'followup' | 'quote' | 'other';
  title: string;
  day: string;
  originalDay: string;
  version: number;
  status: 'open' | 'done' | 'withdrawn';
  doneDay: string | null;
  doneAt: string | null;
  reason: string | null;
  playStep?: 'contact' | 'launched' | 'follow_up';
  outreach?: { play: number; member: number; step: 'contact' | 'launched' | 'follow_up' };
};

export type AgendaData = {
  today: string;
  from: string;
  until: string;
  view: 'today' | 'week' | 'period';
  tasks: Task[];
  advisors: { id: string; name: string }[];
};
export type Scope = 'admin' | 'advisor';
export type Query = Record<string, string | string[] | undefined>;
export type TaskChange = { requestId: string } & (
  | ({ op: 'create' } & Pick<Task, 'advisor' | 'brand' | 'kind' | 'title' | 'day'>)
  | (Pick<Task, 'id' | 'version'> & (
    | { op: 'complete' }
    | { op: 'move'; day: string; reason: string }
    | { op: 'withdraw'; reason: string }
  ))
);

const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const dateKey = (s: unknown): s is string =>
  typeof s === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(s) && addDateKeyDays(s, 0) === s;
const validKind = (v: unknown) => v === 'followup' || v === 'quote' || v === 'other';
const validBrand = (v: unknown) => v === 'vivo' || v === 'muerdeme';
const ordinaryText = (value: string) =>
  !/(@|:\/\/|www\.|wa\.me|([0-9][ .()+-]*){7})/i.test(value) &&
  !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export function dailyRange(scope: Scope, query: Query, now = new Date()) {
  const view = query.view ?? (scope === 'admin' ? 'week' : 'today');
  if (view !== 'today' && view !== 'week' && view !== 'period') return null;
  const period = buildAdminFinancePeriod(view === 'period' ? 'month' : view, now);
  let from = period.startKey;
  let until = addDateKeyDays(period.fullEndExclusiveKey, -1);
  if (view === 'period' && (query.from !== undefined || query.until !== undefined)) {
    if (!dateKey(query.from) || !dateKey(query.until) ||
        query.from > query.until || query.until > addDateKeyDays(query.from, 92)) return null;
    from = query.from;
    until = query.until;
  }
  return { view, from, until, today: getCaracasDateKey(now) } as const;
}

// Reject partial or cross-account responses before rendering. Explicit projection keeps
// internal fields out of the serialized React payload even if the RPC is extended.
export function decodeAgenda(
  raw: unknown, scope: Scope, actor: string, range: NonNullable<ReturnType<typeof dailyRange>>,
): AgendaData | null {
  if (!record(raw) || raw.today !== range.today || !Array.isArray(raw.advisors) || !Array.isArray(raw.tasks)) return null;
  const advisors: AgendaData['advisors'] = [];
  const tasks: Task[] = [];
  const owners = new Set<string>();
  const ids = new Set<string>();
  for (const a of raw.advisors) {
    if (!record(a) || !uuid(a.id) || typeof a.name !== 'string' || owners.has(a.id) ||
        (scope === 'advisor' && a.id !== actor)) return null;
    owners.add(a.id);
    advisors.push({ id: a.id, name: a.name });
  }
  for (const row of raw.tasks) {
    if (!record(row)) return null;
    const { id, advisor, day, originalDay, version, brand, kind, title, status, doneDay, doneAt, reason } = row;
    if (!uuid(id) || ids.has(id) || !uuid(advisor) || (scope === 'advisor' && actor !== advisor) ||
        !dateKey(day) || !dateKey(originalDay) || !validKind(kind) || !validBrand(brand) ||
        typeof title !== 'string' || !title.trim() || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 ||
        !(status === 'open' || status === 'done' || status === 'withdrawn') ||
        !(reason === null || typeof reason === 'string') ||
        !(doneDay === null || dateKey(doneDay)) || !(doneAt === null || typeof doneAt === 'string')) return null;
    if (status === 'done' ? !doneDay || !doneAt || !Number.isFinite(Date.parse(doneAt))
      : doneDay !== null || doneAt !== null) return null;
    const playStep = row.playStep;
    // Legacy play tasks are VIVO only. B6 confirms the source brand separately
    // from the task. Never route a mixed or incomplete link to the advisor.
    if (row.playBrand !== undefined && (row.playBrand !== brand || playStep === undefined)) return null;
    if (playStep !== undefined && ((brand !== 'vivo' && row.playBrand !== brand) || kind !== 'followup' ||
        (playStep !== 'launched' && playStep !== 'contact' && playStep !== 'follow_up'))) return null;
    let outreach: Task['outreach'];
    if (row.outreach != null) {
      if (scope !== 'advisor' || !record(row.outreach) || kind !== 'followup') return null;
      const { play, member, step } = row.outreach;
      if (typeof play !== 'number' || !Number.isSafeInteger(play) || play <= 0 ||
          typeof member !== 'number' || !Number.isSafeInteger(member) || member <= 0 ||
          (step !== 'contact' && step !== 'launched' && step !== 'follow_up')) return null;
      if ((brand !== 'vivo' && row.playBrand !== brand) || status !== 'open' || (playStep && playStep !== step)) return null;
      outreach = { play, member, step };
    }
    ids.add(id);
    tasks.push({ id, advisor, day, originalDay, version, brand, kind, title, status, doneDay, doneAt, reason, ...(playStep ? {playStep} : {}), ...(outreach ? {outreach} : {}) });
  }
  return { ...range, tasks, advisors };
}

export function isTaskChange(input: unknown, now = new Date()): input is TaskChange {
  if (!record(input) || !uuid(input.requestId)) return false;
  const exact = (...keys: string[]) => Object.keys(input).every(k => k === 'requestId' || k === 'op' || keys.includes(k));
  const today = getCaracasDateKey(now);
  const schedulable = dateKey(input.day) && input.day >= today && input.day <= addDateKeyDays(today, 365);
  if (input.op === 'create') {
    return exact('advisor','day','brand','kind','title') && schedulable && uuid(input.advisor) &&
      validBrand(input.brand) && validKind(input.kind) && typeof input.title === 'string' &&
      input.title.trim().length > 0 && input.title.length <= 100 && ordinaryText(input.title);
  }
  if (!uuid(input.id) || typeof input.version !== 'number' || !Number.isSafeInteger(input.version) || input.version <= 0) return false;
  if (input.op === 'complete') return exact('id','version');
  if (typeof input.reason !== 'string' || input.reason.trim().length < 3 || input.reason.length > 160 || !ordinaryText(input.reason)) return false;
  return (input.op === 'move' && exact('id','version','day','reason') && schedulable)
    || (input.op === 'withdraw' && exact('id','version','reason'));
}
