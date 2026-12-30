import type { Work } from '@/app/app/advisor/plays/AgendaResponse';

// Scoped to the local exercise. Never derive a member's modality from greetings,
// benefit presence, tasks, query params or the advisor's current filter.
export function decodeWork(value: unknown, members: number[]): Map<number, Work> | null {
  if (!Array.isArray(value)) return null;
  const valid = new Set(members);
  const result = new Map<number, Work>();
  for (const row of value) {
    if (!row || !valid.has(row.member) || result.has(row.member) ||
      !Number.isSafeInteger(row.version) || row.version < 1 ||
      [row.initialDone, row.contactOnly, row.allowFollow, row.closed].some(v => typeof v !== 'boolean') ||
      [row.day, row.suggested].some(v => v !== null && (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v))) ||
      (row.response !== null && !['silent','interested','later','date','declined','unavailable'].includes(row.response)) ||
      (row.contactOnly && row.allowFollow) ||
      (row.day && (!row.initialDone || row.closed || !row.allowFollow))) return null;
    const {version,contactOnly,initialDone,allowFollow,day,suggested,response,closed} = row;
    result.set(row.member, {version,contactOnly,initialDone,allowFollow,day,suggested,response,closed});
  }
  return result;
}
