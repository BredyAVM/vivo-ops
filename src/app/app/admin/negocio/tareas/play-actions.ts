'use server';

import { getAuthContext } from '@/lib/auth';
import { getCaracasDateKey } from '@/lib/admin-finance/period';
import { dailyTasksEnabled } from '@/lib/daily-tasks/server';

export type PlayOption = { id: number; name: string; ends: string | null; available: number; planned: number };
export type PlayPlan = { play: number; day: string; perDay: number; follow: boolean; delay: number | null };
type Request = PlayPlan & ({ op: 'preview' } | { op: 'apply'; token: string });
export type PlayPreview = { count: number; days: {day: string; people: number}[]; token: string };

const integer = (n: unknown, min: number, max = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}
const validToken = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096 && !!value.trim();

async function requestPlan(request: Request | { op: 'list' }) {
  if (!dailyTasksEnabled() || process.env.VIVO_B4_TASKS !== '1' || process.env.VIVO_CRM_PREFERENCES !== '1') return null;
  try {
    const ctx = await getAuthContext();
    if (!ctx?.roles.includes('admin')) return null;
    const { data, error } = await ctx.supabase.rpc('crm_b4_plan_v1', { p_request: request });
    return !error && data?.ok === true ? data : null;
  } catch {
    // The HTML and action response must never expose database errors or raw rows.
    return null;
  }
}

export async function loadPlayOptions(): Promise<PlayOption[] | null> {
  const data = await requestPlan({ op: 'list' });
  if (!Array.isArray(data?.plays)) return null;
  const seen = new Set<number>();
  const plays: PlayOption[] = [];
  for (const row of data.plays) {
    if (!row || !integer(row.id, 1) || seen.has(row.id) || typeof row.name !== 'string' ||
        !row.name.trim() || (row.ends !== null && !date(row.ends)) ||
        !integer(row.available, 0) || !integer(row.planned, 0)) return null;
    const { id, name, ends, available, planned } = row;
    seen.add(id);
    plays.push({ id, name, ends, available, planned });
  }
  return plays;
}

export async function schedulePlay(input: Request): Promise<PlayPreview | null> {
  if (!input || (input.op !== 'preview' && input.op !== 'apply')) return null;
  const { play, day, perDay, follow, delay } = input;
  if (!integer(play, 1) || !date(day) || day < getCaracasDateKey(new Date()) ||
      !integer(perDay, 1, 500) || typeof follow !== 'boolean' ||
      (delay !== null && (!follow || !integer(delay, 1, 365))) ||
      (input.op === 'apply' && !validToken(input.token))) return null;

  // Only send the approved fields. Membership, author and assignment come from the server.
  const plan = { play, day, perDay, follow, delay };
  const data = await requestPlan(input.op === 'preview' ? { ...plan, op: 'preview' }
    : { ...plan, op: 'apply', token: input.token });
  if (!integer(data?.count, 1) || !Array.isArray(data.days) || !validToken(data.token)) return null;
  const seen = new Set<string>();
  const days: PlayPreview['days'] = [];
  let count = 0;
  for (const row of data.days) {
    if (!date(row?.day) || row.day < day || seen.has(row.day) || !integer(row.people, 1)) return null;
    seen.add(row.day);
    count += row.people;
    days.push({ day: row.day, people: row.people });
  }
  if (count !== data.count) return null;
  days.sort((a,b) => a.day.localeCompare(b.day));
  return { count, days, token: data.token };
}
