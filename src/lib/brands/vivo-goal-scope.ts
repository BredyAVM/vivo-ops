/** The invoice is shared. Only membership in a VIVO goal is filtered here;
 * payment amounts and dates must still cover the complete invoice. */
export function hasVivoGoalPurchase(scope: unknown): boolean {
  if (scope == null) return true; // unchanged legacy / VIVO-only evidence
  if (typeof scope !== 'object' || Array.isArray(scope)) {
    throw new Error('No se pudo verificar el alcance VIVO de una orden.');
  }
  const value = (scope as { net?: unknown }).net;
  if (value === null) return false; // no paid merchandise in this mixed order
  const net = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(net) || net < 0) {
    throw new Error('No se pudo verificar el importe VIVO de una orden.');
  }
  return net > 0;
}
