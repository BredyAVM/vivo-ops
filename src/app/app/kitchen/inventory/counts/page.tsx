import { getAuthContext } from '@/lib/auth';
import { inventoryCountVisibleNotes, inventoryRecountAttribution } from '@/app/app/inventory/count-presentation';
import { inventoryDisplayText, inventoryUnitLabel } from '@/app/app/inventory/display';
import KitchenInventoryCountClient, {
  type KitchenCountItem,
  type KitchenOpenCount,
  type KitchenRecentCount,
} from './KitchenInventoryCountClient';

type InventoryItemRow = {
  id: number;
  name: string;
  unit_name: string;
  inventory_group: string;
  primary_count_frequency: string | null;
  primary_count_role: string | null;
  primary_count_location_code: string | null;
};

type ReceiptWorkspaceRow = {
  items?: Array<{ id: number; initialized: boolean }>;
  presentations?: Array<{
    id: number;
    inventory_item_id: number;
    name: string;
    base_units_per_presentation: number | string;
    allows_fractional_quantity: boolean;
  }>;
};

type CountHeaderRow = {
  id: number;
  count_kind: string;
  status: string;
  created_by_user_id: string;
  due_at: string | null;
  notes: string | null;
  created_at: string;
  submitted_at?: string | null;
  reviewed_at?: string | null;
  shift_business_date: string | null;
  created_by:
    | { full_name: string | null }[]
    | { full_name: string | null }
    | null;
  submitted_by:
    | { full_name: string | null }[]
    | { full_name: string | null }
    | null;
};

type CountLineRow = {
  id: number;
  inventory_count_id: number;
  inventory_item_id: number;
  note: string | null;
};

type RecentCountLineRow = {
  inventory_item_id: number;
  counted_at: string | null;
};

export default async function KitchenInventoryCountsPage() {
  const ctx = await getAuthContext();
  if (!ctx) return null;

  const [itemsResult, receiptResult, openCountsResult, recentCountsResult] = await Promise.all([
    ctx.supabase
      .from('inventory_items')
      .select('id,name,unit_name,inventory_group,primary_count_frequency,primary_count_role,primary_count_location_code')
      .eq('is_active', true)
      .is('merged_into_item_id', null)
      .in('tracking_mode', ['transactional', 'periodic_count'])
      .order('inventory_group')
      .order('name'),
    ctx.supabase.rpc('inventory_receipt_workspace_v1'),
    ctx.supabase
      .from('inventory_counts')
      .select('id,count_kind,status,created_by_user_id,due_at,notes,created_at,submitted_at,shift_business_date,created_by:profiles!inventory_counts_created_by_user_id_fkey(full_name),submitted_by:profiles!inventory_counts_submitted_by_user_id_fkey(full_name)')
      .eq('status', 'open')
      .eq('responsible_role', 'kitchen')
      .in('count_kind', ['requested', 'recount', 'periodic', 'shift_change'])
      .order('created_at', { ascending: true }),
    ctx.supabase
      .from('inventory_counts')
      .select('id,count_kind,status,created_by_user_id,due_at,notes,created_at,submitted_at,reviewed_at,shift_business_date,created_by:profiles!inventory_counts_created_by_user_id_fkey(full_name),submitted_by:profiles!inventory_counts_submitted_by_user_id_fkey(full_name)')
      .eq('responsible_role', 'kitchen')
      .neq('status', 'open')
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  const firstError = itemsResult.error
    ?? receiptResult.error
    ?? openCountsResult.error
    ?? recentCountsResult.error;
  if (firstError) throw new Error(`No se pudieron cargar los conteos de Cocina: ${firstError.message}`);

  const rawItems = (itemsResult.data ?? []) as InventoryItemRow[];
  const periodicItemIds = rawItems
    .filter((item) => item.primary_count_role === 'kitchen' && ['daily', 'weekly', 'biweekly', 'monthly'].includes(item.primary_count_frequency ?? ''))
    .map((item) => Number(item.id));
  const recentCountLinesResult = periodicItemIds.length
    ? await ctx.supabase
        .from('inventory_count_lines')
        .select('inventory_item_id,counted_at')
        .in('inventory_item_id', periodicItemIds)
        .not('counted_at', 'is', null)
        .order('counted_at', { ascending: false })
        .limit(1000)
    : { data: [], error: null };

  if (recentCountLinesResult.error) {
    throw new Error(`No se pudo determinar el vencimiento de los conteos: ${recentCountLinesResult.error.message}`);
  }

  const receiptWorkspace = (receiptResult.data ?? {}) as ReceiptWorkspaceRow;
  const initializedIds = new Set(
    (receiptWorkspace.items ?? []).filter((item) => item.initialized).map((item) => Number(item.id)),
  );
  const presentationsByItem = new Map<number, KitchenCountItem['presentations']>();
  for (const presentation of receiptWorkspace.presentations ?? []) {
    const itemPresentations = presentationsByItem.get(Number(presentation.inventory_item_id)) ?? [];
    itemPresentations.push({
      id: Number(presentation.id),
      name: inventoryDisplayText(presentation.name),
      baseUnitsPerPresentation: Number(presentation.base_units_per_presentation),
    });
    presentationsByItem.set(Number(presentation.inventory_item_id), itemPresentations);
  }
  const lastCountedAtByItem = new Map<number, string>();
  for (const line of (recentCountLinesResult.data ?? []) as RecentCountLineRow[]) {
    const itemId = Number(line.inventory_item_id);
    if (line.counted_at && !lastCountedAtByItem.has(itemId)) {
      lastCountedAtByItem.set(itemId, line.counted_at);
    }
  }

  const allItems: KitchenCountItem[] = rawItems
    .filter((item) => initializedIds.has(Number(item.id)))
    .map((item) => ({
      id: Number(item.id),
      name: inventoryDisplayText(item.name),
      unitName: inventoryUnitLabel(item.unit_name),
      inventoryGroup: item.inventory_group,
      countFrequency: item.primary_count_frequency,
      countRole: item.primary_count_role,
      countLocationCode: item.primary_count_location_code,
      lastCountedAt: lastCountedAtByItem.get(Number(item.id)) ?? null,
      presentations: presentationsByItem.get(Number(item.id)) ?? [],
    }));
  const itemById = new Map(allItems.map((item) => [item.id, item]));

  const rawOpenCounts = (openCountsResult.data ?? []) as CountHeaderRow[];
  const rawRecentCounts = (recentCountsResult.data ?? []) as CountHeaderRow[];
  const recountIds = [...new Set([...rawOpenCounts, ...rawRecentCounts]
    .filter((count) => count.count_kind === 'recount').map((count) => Number(count.id)))];
  const openCountIds = rawOpenCounts.map((count) => Number(count.id));
  // One scoped read: kitchen-only users cannot join other staff profiles.
  const [recountNamesResult, linesResult] = await Promise.all([
    recountIds.length
      ? ctx.supabase.rpc('inventory_recount_actor_names_v1', { p_count_ids: recountIds })
      : { data: [], error: null },
    openCountIds.length
      ? ctx.supabase.from('inventory_count_lines')
          .select('id,inventory_count_id,inventory_item_id,note')
          .in('inventory_count_id', openCountIds)
          .eq('line_status', 'pending').order('id')
      : { data: [], error: null },
  ]);
  if (recountNamesResult.error) throw new Error(`No se pudieron cargar los responsables de reconteos: ${recountNamesResult.error.message}`);
  const recountNames = new Map<number, { requested_by_name: string | null; submitted_by_name: string | null }>(
    (recountNamesResult.data ?? []).map((row: { inventory_count_id: number; requested_by_name: string | null; submitted_by_name: string | null }) => [Number(row.inventory_count_id), row]),
  );
  const recountAttribution = (count: CountHeaderRow) => {
    const names = recountNames.get(Number(count.id));
    return inventoryRecountAttribution({
      ...count,
      requested_by: { full_name: names?.requested_by_name },
      submitted_by: { full_name: names?.submitted_by_name },
    });
  };
  if (linesResult.error) throw new Error(`No se pudieron cargar las líneas solicitadas: ${linesResult.error.message}`);

  const linesByCount = new Map<number, CountLineRow[]>();
  for (const line of (linesResult.data ?? []) as CountLineRow[]) {
    const lines = linesByCount.get(Number(line.inventory_count_id)) ?? [];
    lines.push(line);
    linesByCount.set(Number(line.inventory_count_id), lines);
  }

  const openCounts: KitchenOpenCount[] = rawOpenCounts.map((count) => ({
    recountAttribution: recountAttribution(count),
    id: Number(count.id),
    countKind: count.count_kind as KitchenOpenCount['countKind'],
    dueAt: count.due_at,
    notes: inventoryCountVisibleNotes(count),
    createdAt: count.created_at,
    shiftBusinessDate: count.shift_business_date,
    openedByName: inventoryDisplayText(
      (Array.isArray(count.created_by) ? count.created_by[0] : count.created_by)?.full_name || 'Cocina',
    ),
    canCancel: ctx.roles.includes('admin') || (
      count.created_by_user_id === ctx.user.id
      && ['shift_change', 'periodic'].includes(count.count_kind)
    ),
    items: (linesByCount.get(Number(count.id)) ?? []).flatMap((line) => {
      const item = itemById.get(Number(line.inventory_item_id));
      return item ? [{ ...item, requestLineId: Number(line.id) }] : [];
    }),
  }));

  const recentCounts: KitchenRecentCount[] = rawRecentCounts.map((count) => ({
    recountAttribution: recountAttribution(count),
    id: Number(count.id),
    countKind: count.count_kind,
    status: count.status,
    createdAt: count.created_at,
    submittedAt: count.submitted_at ?? null,
    reviewedAt: count.reviewed_at ?? null,
    shiftBusinessDate: count.shift_business_date,
    openedByName: inventoryDisplayText(
      (Array.isArray(count.created_by) ? count.created_by[0] : count.created_by)?.full_name || 'Cocina',
    ),
    submittedByName: inventoryDisplayText(
      (Array.isArray(count.submitted_by) ? count.submitted_by[0] : count.submitted_by)?.full_name || 'Cocina',
    ),
  }));

  return <KitchenInventoryCountClient items={allItems} openCounts={openCounts} recentCounts={recentCounts} />;
}
