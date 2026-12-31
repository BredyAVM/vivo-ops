import { dailyRange, type AgendaData } from './model.ts';

const path = '/app/advisor/tasks';
export const taskBrand = (value: unknown) => value === 'vivo' || value === 'muerdeme' ? value : '';

// Include only calendar filters, never a customer, an assignment or a group.
export function agendaHref(range: Pick<AgendaData, 'view' | 'from' | 'until'>, brand: string) {
  const { view, from, until } = range;
  const dates = view === 'period' ? '&from=' + from + '&until=' + until : '';
  return path + '?view=' + view + dates + (taskBrand(brand) ? '&brand=' + brand : '');
}

export function agendaOrigin(value: unknown, now = new Date()) {
  if (typeof value !== 'string' || !value.startsWith(path + '?') || value.length > 128) return null;
  const params = new URLSearchParams(value.slice(path.length + 1));
  const query = Object.fromEntries(params);
  const range = dailyRange('advisor', query, now);
  if (!range || agendaHref(range, query.brand) !== value) return null;
  return { href: value, from: range.from, until: range.until };
}

export function periodForAgenda<T extends { date_from: string; date_to: string }>(
  periods: T[], origin: ReturnType<typeof agendaOrigin>,
) {
  if (!origin) return periods[0] ?? null;
  const matches = periods.filter(p => p.date_from <= origin.until && p.date_to >= origin.from);
  return matches.length === 1 && matches[0].date_from <= origin.from && matches[0].date_to >= origin.until
    ? matches[0] : null;
}
