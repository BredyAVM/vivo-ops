import { preservedApprovedPriceSnapshot, type ApprovedPriceLine } from './approved-price-preservation.ts';

/** Approval comes from the locked/persisted line, never from an advisor's browser. */
export function advisorApprovedPriceEvidence(
  incoming: Omit<ApprovedPriceLine, 'adminPriceOverrideUsd' | 'adminPriceOverrideReason'>,
  persisted: ApprovedPriceLine | undefined,
) {
  if (!persisted || persisted.adminPriceOverrideUsd == null) return null;
  const snapshot = preservedApprovedPriceSnapshot({
    ...incoming,
    adminPriceOverrideUsd: persisted.adminPriceOverrideUsd,
    adminPriceOverrideReason: persisted.adminPriceOverrideReason,
  }, persisted);
  if (!snapshot) return null;
  return {
    admin_price_override_usd: persisted.adminPriceOverrideUsd,
    admin_price_override_reason: persisted.adminPriceOverrideReason,
    unit_price_usd_snapshot: snapshot.unitUsd,
    line_total_usd: snapshot.lineUsd,
    unit_price_bs_snapshot: snapshot.unitBs,
    line_total_bs_snapshot: snapshot.lineBs,
  };
}
