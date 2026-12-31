import type { Work } from '@/app/app/advisor/plays/AgendaResponse';

// Only the published rules and B4 membership may specify a treatment.
// Never derive it from a greeting, the existence of a gift, a URL or a filter.
export function playTreatment(rules: Record<string, unknown> | null | undefined) {
  if (!rules || !('b6' in rules || 'b6_brand' in rules || 'b6_contact_only' in rules)) return null;
  const { b6, b6_brand: brand, b6_contact_only: contactOnly } = rules;
  if (b6 !== true || (brand !== 'vivo' && brand !== 'muerdeme') || typeof contactOnly !== 'boolean') return false;
  return { brand, contactOnly } as const;
}

export function matchesTreatment(treatment: ReturnType<typeof playTreatment>, work?: Work) {
  if (treatment === null) return !work?.brand && !work?.groupMessage;
  return !!treatment && !!work?.groupMessage && treatment.brand === work.brand && treatment.contactOnly === work.contactOnly;
}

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
    const {version,contactOnly,initialDone,allowFollow,day,suggested,response,closed,brand,groupMessage} = row;
    if ((brand != null || groupMessage != null) &&
      ((brand !== 'vivo' && brand !== 'muerdeme') || typeof groupMessage !== 'string' ||
       groupMessage.length > 6000 || !groupMessage.trim() || (contactOnly && /\{beneficio\}|\[beneficio\]/i.test(groupMessage)))) return null;
    result.set(row.member, {version,contactOnly,initialDone,allowFollow,day,suggested,response,closed,
      ...(brand ? {brand,groupMessage} : {})});
  }
  return result;
}
