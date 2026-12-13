const deliveryFields = new Set([
  'deliveryDate', 'deliveryTime12', 'isAsap', 'deliveryAddress', 'deliveryGpsUrl',
  'receiverName', 'receiverPhone', 'orderNote',
]);

// Compare the actual draft, including identity, composition, rewards and CRM. Display
// totals can drift when an old quote is rendered. The RPC accepts no prices or items.
export function isAdvisorLogisticsEdit(
  before: Record<string, unknown> | null, after: Record<string, unknown> | null,
  originalDraft: string | null, draft: unknown[], recalculating: boolean,
) {
  if (!before || !after || recalculating || !before.clientId || !draft.length ||
      !originalDraft || originalDraft !== JSON.stringify(draft)) return false;
  let changed = false;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'items' || key === 'totalUsd' || key === 'totalBs' || before[key] === after[key]) continue;
    if (!deliveryFields.has(key)) return false;
    changed = true;
  }
  return changed;
}

export function scheduleTime12(time24?: string | null) {
  const match = time24?.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? 'PM' : 'AM'}`;
}
