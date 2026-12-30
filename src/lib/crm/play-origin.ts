const keys = ['play','assigned','confirmed','corrected','total','prior','declared','automatic','unknown','outside'] as const;
export type PlayOrigin = Record<(typeof keys)[number], number>;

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
  return result;
}
