import { notFound } from 'next/navigation';
import InventoryCountDetailClient, {
  type InventoryCountChild,
  type InventoryCountDetail,
  type InventoryCountDetailLine,
} from './InventoryCountDetailClient';
import { getAuthContext } from '@/lib/auth';
import { inventoryDisplayText, inventoryUnitLabel } from '../../display';
import { inventoryCountProfileName, inventoryCountVisibleNotes, inventoryRecountAttribution } from '../../count-presentation';

type PageProps = {
  params: Promise<{ countId: string }>;
};

function toNullableNumber(value: unknown) {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toInventoryItem(value: unknown) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || typeof raw !== 'object') return null;
  return raw as {
    name?: unknown;
    unit_name?: unknown;
    current_stock_units?: unknown;
    inventory_group?: unknown;
    primary_count_location_code?: unknown;
  };
}

export default async function InventoryCountDetailPage({ params }: PageProps) {
  const ctx = await getAuthContext();
  if (!ctx) return null;

  const { countId: countIdParam } = await params;
  const countId = Number(countIdParam);
  if (!Number.isSafeInteger(countId) || countId <= 0) notFound();

  const [countResult, linesResult, childrenResult, referencesResult] = await Promise.all([
    ctx.supabase
      .from('inventory_counts')
      .select('id,count_kind,status,responsible_role,parent_count_id,notes,created_at,submitted_at,reviewed_at,shift_business_date,requested_by:profiles!inventory_counts_requested_by_user_id_fkey(full_name),submitted_by:profiles!inventory_counts_submitted_by_user_id_fkey(full_name)')
      .eq('id', countId)
      .maybeSingle(),
    ctx.supabase
      .from('inventory_count_lines')
      .select(`
        id,
        inventory_item_id,
        expected_quantity_units,
        counted_quantity_units,
        difference_quantity_units,
        line_status,
        note,
        counted_by:profiles!inventory_count_lines_counted_by_user_id_fkey(full_name),
        inventory_items!inventory_count_lines_inventory_item_id_fkey(name,unit_name,current_stock_units,inventory_group,primary_count_location_code)
      `)
      .eq('inventory_count_id', countId)
      .order('id', { ascending: true }),
    ctx.supabase
      .from('inventory_counts')
      .select('id,status,count_kind,notes,submitted_at,requested_by:profiles!inventory_counts_requested_by_user_id_fkey(full_name),submitted_by:profiles!inventory_counts_submitted_by_user_id_fkey(full_name)')
      .eq('parent_count_id', countId)
      .order('id', { ascending: true }),
    ctx.supabase.rpc('inventory_count_reference_context_v1', { p_count_id: countId }),
  ]);

  const firstError = countResult.error ?? linesResult.error ?? childrenResult.error ?? referencesResult.error;
  if (firstError) {
    throw new Error(`No se pudo cargar el conteo #${countId}: ${firstError.message}`);
  }
  if (!countResult.data) notFound();

  const rawCount = countResult.data;
  const count: InventoryCountDetail = {
    id: Number(rawCount.id),
    recountAttribution: inventoryRecountAttribution(rawCount),
    countKind: String(rawCount.count_kind),
    status: String(rawCount.status),
    responsibleRole: String(rawCount.responsible_role),
    parentCountId: rawCount.parent_count_id == null ? null : Number(rawCount.parent_count_id),
    notes: inventoryCountVisibleNotes(rawCount),
    createdAt: String(rawCount.created_at),
    submittedAt: rawCount.submitted_at == null ? null : String(rawCount.submitted_at),
    reviewedAt: rawCount.reviewed_at == null ? null : String(rawCount.reviewed_at),
    shiftBusinessDate: rawCount.shift_business_date == null ? null : String(rawCount.shift_business_date),
  };

  const references = new Map<number, { original: number | null; first: number | null }>();
  for (const value of Array.isArray(referencesResult.data) ? referencesResult.data : []) {
    if (value && typeof value === 'object') {
      const reference = value as Record<string, unknown>;
      references.set(Number(reference.line_id), {
        original: toNullableNumber(reference.original_expected_units),
        first: toNullableNumber(reference.first_counted_units),
      });
    }
  }
  const lines: InventoryCountDetailLine[] = (linesResult.data ?? []).map((rawLine) => {
    const inventoryItem = toInventoryItem(rawLine.inventory_items);
    const inventoryItemId = Number(rawLine.inventory_item_id);
    return {
      id: Number(rawLine.id),
      countedByName: inventoryCountProfileName(rawLine.counted_by),
      inventoryItemId,
      itemName: inventoryDisplayText(String(inventoryItem?.name ?? `Ítem #${inventoryItemId}`)),
      unitName: inventoryUnitLabel(String(inventoryItem?.unit_name ?? 'unidad')),
      inventoryGroup: String(inventoryItem?.inventory_group ?? 'other'),
      countLocationCode: inventoryItem?.primary_count_location_code == null
        ? null
        : String(inventoryItem.primary_count_location_code),
      expectedQuantityUnits: toNullableNumber(rawLine.expected_quantity_units) ?? 0,
      originalExpectedQuantityUnits: references.get(Number(rawLine.id))?.original
        ?? toNullableNumber(rawLine.expected_quantity_units) ?? 0,
      firstCountedQuantityUnits: references.get(Number(rawLine.id))?.first ?? null,
      currentStockUnits: toNullableNumber(inventoryItem?.current_stock_units) ?? 0,
      countedQuantityUnits: toNullableNumber(rawLine.counted_quantity_units),
      differenceQuantityUnits: toNullableNumber(rawLine.difference_quantity_units),
      lineStatus: String(rawLine.line_status),
      note: rawLine.note == null ? null : inventoryDisplayText(String(rawLine.note)),
    };
  });

  const childrenCounts: InventoryCountChild[] = (childrenResult.data ?? []).map((child) => ({
    id: Number(child.id),
    recountAttribution: inventoryRecountAttribution(child),
    status: String(child.status),
  }));

  return (
    <InventoryCountDetailClient
      count={count}
      lines={lines}
      childrenCounts={childrenCounts}
      isAdmin={ctx.roles.includes('admin')}
      canReview={ctx.roles.includes('admin') || ctx.roles.includes('master')}
      returnHref={ctx.roles.includes('master') ? '/app/master/ops/inventory?view=counts' : '/app/inventory/counts'}
    />
  );
}
