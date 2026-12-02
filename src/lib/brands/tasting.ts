export type TastingBalance = { advisorId: string; name: string; limit: number; reserved: number; used: number; available: number;
  history: { orderNumber: string; client: string; status: 'reserved' | 'used' | 'released'; product: string }[] };

export function readTastingBalances(value: unknown): TastingBalance[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('No se pudieron consultar los cupos.');
  for (const row of value) {
    if (!row || typeof row.advisorId !== 'string' || typeof row.name !== 'string' || row.limit !== 5
      || ![row.reserved, row.used, row.available].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 5)
      || row.reserved + row.used + row.available !== 5 || !Array.isArray(row.history) || row.history.length > 10
      || row.history.some((h: TastingBalance['history'][number]) => !h || typeof h.orderNumber !== 'string'
        || typeof h.client !== 'string' || typeof h.product !== 'string' || !['reserved', 'used', 'released'].includes(h.status))) {
      throw new Error('El resumen de degustaciones está incompleto.');
    }
  }
  return value as TastingBalance[];
}
