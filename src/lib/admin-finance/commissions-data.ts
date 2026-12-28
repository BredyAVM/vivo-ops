import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCommissionLiveCollectionResults } from '../commissions/live-collections.ts';
import { parseCommissionsOverview, selectCommissionPeriod, type CommissionsOverview } from './commissions-model';
export type CommissionsRpcClient = {
  rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
};
export async function loadCommissionsOverview(input: {
  supabase: CommissionsRpcClient;
  asOf?: Date;
  // Omit for all-period tasks. Null uses the same Caracas period as the page.
  viewPeriodId?: number | null;
}): Promise<
  { status: 'ready'; data: CommissionsOverview; verification: { checkedAt?: string; incomplete: boolean } } | { status: 'error'; message: string }
> {
  const requestedAt = input.asOf ?? new Date();
  try {
    const result = await input.supabase.rpc('admin_finance_commissions_read_v2', {});
    if (result.error) throw new Error(result.error.message || 'Commission read failed');
    const overview = parseCommissionsOverview(result.data, requestedAt);
    // Reconcile every payment before narrowing rows. Keep the full list of
    // periods and unmatched payments, and never expose stale rows as live.
    if (input.viewPeriodId !== undefined) {
      const period = selectCommissionPeriod(overview, input.viewPeriodId);
      overview.rows = overview.rows.filter(row => row.periodId === period?.id);
    }
    const verification: { checkedAt?: string; incomplete: boolean } = { incomplete: false };
    const version = result.data && typeof result.data === 'object' && 'definitionVersion' in result.data ? result.data.definitionVersion : null;
    if (version === 'admin-finance-commissions-v2') {
      const candidates = overview.rows.filter((row) => row.retainedBasis === 'snapshot' && ((row.retainedUsd ?? 0) > 0 || row.referencedPaidUsd > row.payableUsd));
      for (let offset = 0; offset < candidates.length; offset += 100) {
        const batch = candidates.slice(offset,offset+100);
        const result = await loadCommissionLiveCollectionResults(input.supabase as unknown as SupabaseClient, batch.map((row) => row.id), {
          preliminaryClosureIds: batch.filter((row) => row.status === 'preliminary').map((row) => row.id),
        });
        for (const row of batch) {
          const state = result.collections.get(row.id);
          // Compare the stored agreement, not the amount released by later collections.
          const changed = state?.supported && Math.abs(row.payableUsd - state.agreedPayableUsd) >= 0.005;
          if (result.errors.has(row.id) || !state?.supported || changed) {
            verification.incomplete = true;
            row.retainedUsd = null;
            row.pendingUsd = null;
            row.issues.push(changed ? 'La liquidación cambió entre consultas. Actualiza antes de revisar el saldo.' : 'Cobranza actual no verificada; revisar este asesor');
            continue;
          }
          if (!verification.checkedAt || Date.parse(state.checkedAt) < Date.parse(verification.checkedAt)) {
            verification.checkedAt = state.checkedAt;
          }
          row.retainedUsd = state.retainedUsd;
          if (row.conformed && row.paymentBasis !== 'legacy') {
            if (Math.abs(row.referencedPaidUsd - state.paidUsd) >= 0.005) {
              verification.incomplete = true;
              row.pendingUsd = null;
              row.issues.push('Los abonos no coinciden entre consultas. Actualiza antes de revisar el pendiente.');
              continue;
            }
            row.pendingUsd = state.pendingUsd;
            if (state.overpaidUsd === 0) row.issues = row.issues.filter((issue) => issue !== 'Abonos identificados superiores a liquidación');
            else row.issues.push('Pagos superiores al disponible actual: revisar cobranza');
          }
        }
      }
    }
    if (verification.incomplete) delete verification.checkedAt;
    return { status: 'ready', data: overview, verification };
  } catch (error) {
    console.warn('admin commissions unavailable', error instanceof Error ? error.message : 'unknown');
    return { status: 'error', message: 'No pudimos cargar las comisiones. Ninguna liquidación ni pago fue modificado.' };
  }
}
