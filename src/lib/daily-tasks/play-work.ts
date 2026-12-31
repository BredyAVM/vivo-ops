import type { Work } from '@/app/app/advisor/plays/AgendaResponse';

// Only the published rules and B4 membership may specify a treatment.
// Never derive it from a greeting, the existence of a gift, a URL or a filter.
export function playTreatment(rules: Record<string, unknown> | null | undefined) {
  if (!rules || !('b6' in rules || 'b6_brand' in rules || 'b6_contact_only' in rules || 'b6_scoped' in rules)) return null;
  const { b6, b6_brand: brand, b6_contact_only: contactOnly } = rules;
  if (b6 !== true || (brand !== 'vivo' && brand !== 'muerdeme') || typeof contactOnly !== 'boolean') return false;
  if ('b6_scoped' in rules && (rules.b6_scoped !== true || contactOnly)) return false;
  return { brand, contactOnly, scoped: rules.b6_scoped === true } as const;
}

export function matchesTreatment(treatment: ReturnType<typeof playTreatment>, work?: Work) {
  if (treatment === null) return !work?.brand && !work?.groupMessage;
  return !!treatment && !!work?.groupMessage && treatment.brand === work.brand && treatment.contactOnly === work.contactOnly
    && treatment.scoped === !!work.offerLabel;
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
    // Only the private, frozen offer may supply a description. Never use the play name or the URL.
    let offerLabel: string | undefined;
    if (row.offer != null) {
      if (contactOnly || !groupMessage) return null;
      if (brand === 'vivo' && ['new_client','reconnect'].includes(row.offer)) {
        offerLabel = 'Cheque de USD 4 desde USD 15 en producto VIVO';
      } else if (brand === 'muerdeme' && ['double','fries_drink'].includes(row.offer)) {
        offerLabel = row.offer === 'double' ? 'Doble al precio de sencilla del mismo sabor' : 'Papas y Coca-Cola bombita de 355 ml';
      } else return null;
    }
    result.set(row.member, {version,contactOnly,initialDone,allowFollow,day,suggested,response,closed,
      ...(offerLabel ? {offerLabel} : {}),
      ...(brand ? {brand,groupMessage} : {})});
  }
  return result;
}
