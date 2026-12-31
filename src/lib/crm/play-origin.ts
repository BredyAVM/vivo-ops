const keys = ['play','assigned','confirmed','corrected','total','prior','declared','automatic','unknown','outside'] as const;
const amounts = ['uses','creditCents','vivoCents','advisorCents','review'] as const;
type VivoContribution = Record<(typeof amounts)[number], number>;
export type PlayOrigin = Record<(typeof keys)[number], number> & { b6Vivo?: VivoContribution | null };

function decodeContribution(data: unknown, total: number): VivoContribution | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const result = {} as VivoContribution;
  for (const key of amounts) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
    result[key] = value;
  }
  if (result.uses + result.review > total || result.creditCents !== 400 * result.uses ||
      result.vivoCents !== 300 * result.uses || result.advisorCents !== 100 * result.uses) return null;
  return result;
}

// Do not turn a failed check into zeros or pass through any other server fields.
export function decodePlayOrigin(data: unknown, play: number): PlayOrigin | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const result = {} as PlayOrigin;
  for (const key of keys) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
    result[key] = value;
  }
  if (play <= 0 || play !== result.play || result.assigned < result.confirmed + result.corrected ||
      result.total !== result.prior + result.declared + result.automatic + result.unknown + result.outside ||
      (!result.assigned && result.total !== result.outside) || (result.prior && !result.confirmed)) return null;
  if ('b6Vivo' in data) result.b6Vivo = decodeContribution(data.b6Vivo, result.total);
  return result;
}
