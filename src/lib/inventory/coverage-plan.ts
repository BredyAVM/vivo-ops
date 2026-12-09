export type InventoryCoverageGap = {
  neededAt: string;
  additionalUnits: number;
  demandThroughDate: number;
  incomingThroughDate: number;
  prefriedThroughDate: number;
};

export type InventoryCoveragePlan = {
  status: 'needs_coverage' | 'needs_review' | 'covered_with_incoming' | 'covered';
  requiredUnits: number;
  onHandUnits: number | null;
  firstNeedAt: string | null;
  gaps: InventoryCoverageGap[];
  overdueIncomingCount: number;
  unconfirmedIncomingCount: number;
  undatedDemandUnits: number;
  prefriedSupport: {
    name: string;
    ratio: number;
    onHandServices: number;
    committedServices: number;
    freeServices: number;
    availableUnits: number;
    allocatedUnits: number;
  } | null;
};

const object = (value: unknown): Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const nonnegative = (value: unknown) => {
  const number = typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
};

export function mapInventoryCoveragePlan(value: unknown): InventoryCoveragePlan | null {
  const row = object(value);
  const status = row.status;
  if (status !== 'needs_coverage' && status !== 'needs_review' && status !== 'covered_with_incoming' && status !== 'covered') return null;
  const requiredUnits = nonnegative(row.required_units);
  if (requiredUnits == null || !Array.isArray(row.gaps)) return null;
  const gaps: InventoryCoverageGap[] = [];
  for (const value of row.gaps) {
    const gap = object(value);
    const additionalUnits = nonnegative(gap.additional_units);
    const demandThroughDate = nonnegative(gap.demand_through_date);
    const incomingThroughDate = nonnegative(gap.incoming_through_date);
    if (typeof gap.needed_at !== 'string' || !Number.isFinite(Date.parse(gap.needed_at))
      || additionalUnits == null || additionalUnits <= 0 || demandThroughDate == null || incomingThroughDate == null) return null;
    gaps.push({ neededAt: gap.needed_at, additionalUnits, demandThroughDate, incomingThroughDate,
      prefriedThroughDate: nonnegative(gap.prefried_through_date) ?? 0 });
  }
  gaps.sort((a, b) => Date.parse(a.neededAt) - Date.parse(b.neededAt));
  if (status === 'needs_coverage' && (!gaps.length || requiredUnits <= 0)) return null;
  if (status !== 'needs_coverage' && (gaps.length || requiredUnits > 0)) return null;
  const prefried = object(row.prefried_support);
  const ratio = nonnegative(prefried.ratio);
  const available = nonnegative(prefried.available_units);
  const allocated = nonnegative(prefried.allocated_units);
  const free = nonnegative(prefried.free_services);
  const committed = nonnegative(prefried.committed_services);
  const onHand = Number(prefried.on_hand_services);
  const prefriedSupport = typeof prefried.name === 'string' && ratio != null && ratio > 0
    && available != null && allocated != null && allocated <= available && free != null && committed != null && Number.isFinite(onHand)
    ? { name: prefried.name, ratio, onHandServices: onHand, committedServices: committed,
      freeServices: free, availableUnits: available, allocatedUnits: allocated } : null;
  return {
    status, requiredUnits, firstNeedAt: gaps[0]?.neededAt ?? null, gaps,
    onHandUnits: (typeof row.on_hand_units === 'number' || typeof row.on_hand_units === 'string') && Number.isFinite(Number(row.on_hand_units)) ? Number(row.on_hand_units) : null,
    overdueIncomingCount: nonnegative(row.overdue_incoming_count) ?? 0,
    unconfirmedIncomingCount: nonnegative(row.unconfirmed_incoming_count) ?? 0,
    undatedDemandUnits: nonnegative(row.undated_demand_units) ?? 0,
    prefriedSupport,
  };
}

export function inventoryCoveragePriority(plan: InventoryCoveragePlan | null | undefined, lowStock: boolean) {
  if (plan?.status === 'needs_coverage') return 4;
  if (plan?.status === 'needs_review' || plan?.overdueIncomingCount || plan?.unconfirmedIncomingCount) return 3;
  if (plan?.status === 'covered_with_incoming') return 2;
  return lowStock ? 1 : 0;
}
