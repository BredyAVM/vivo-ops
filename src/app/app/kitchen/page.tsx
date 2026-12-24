import { redirect } from 'next/navigation';
import { createClient } from '@supabase/supabase-js';
import { formatOrderDisplayNumber } from '@/lib/orders/order-labels';
import { getAuthContext, isMasterOrAdminRole, resolveHomePath } from '@/lib/auth';
import { getPublicVapidKey } from '@/lib/push';
import { kitchenIncidentStatusFromLifecycle } from '@/lib/kitchen/operations';
import { getKitchenItemPresentation } from '@/lib/kitchen/order-presentation';
import KitchenClient, {
  type KitchenOrder,
  type KitchenOrderChangeAlert,
  type KitchenIncidentAlert,
  type KitchenOrderItem,
} from './KitchenClient';

type RawKitchenOrder = {
  id: number;
  order_number: string | null;
  status: 'confirmed' | 'in_kitchen' | 'ready';
  fulfillment: 'pickup' | 'delivery';
  delivery_address: string | null;
  notes: string | null;
  created_at: string;
  sent_to_kitchen_at: string | null;
  kitchen_started_at: string | null;
  ready_at: string | null;
  eta_minutes: number | string | null;
  extra_fields: {
    schedule?: {
      date?: string | null;
      time_12?: string | null;
      time_24?: string | null;
      asap?: boolean | null;
    } | null;
  } | null;
  client:
    | { full_name: string | null; phone: string | null }[]
    | { full_name: string | null; phone: string | null }
    | null;
};

type RawKitchenProduct = {
  units_per_service: number | string | null;
  inventory_policy: string | null;
  is_detail_editable: boolean | null;
  detail_units_limit: number | string | null;
  components: {
    component_product_id: number;
    component_mode: 'fixed' | 'selectable';
    quantity: number | string;
    is_required: boolean;
    counts_toward_detail_limit: boolean;
    sort_order: number;
    component: { name: string; inventory_policy: string | null } | { name: string; inventory_policy: string | null }[] | null;
  }[];
};

type RawKitchenItem = {
  id: number;
  order_id: number;
  qty: number | string;
  product_name_snapshot: string | null;
  notes: string | null;
  product: RawKitchenProduct | RawKitchenProduct[] | null;
  snapshots: { component_product_id: number; qty: number | string; component_name_snapshot: string | null }[];
};

type RawKitchenCrmRedemption = {
  order_item_id: number | string | null;
  play_name_snapshot: string | null;
};

type RawKitchenChangeEvent = {
  id: number | string;
  order_id: number | string;
  title: string | null;
  message: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
};

type RawKitchenChangeRecipient = {
  id: number | string;
  event_id: number | string;
};

type RawKitchenIncidentEvent = {
  id: number | string;
  order_id: number | string;
  event_type: string;
  message: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
};

function normalizeClient(order: RawKitchenOrder) {
  return Array.isArray(order.client) ? order.client[0] ?? null : order.client;
}

function toSafeNumber(value: unknown, fallback = 0) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : fallback;
}

function getScheduleTime(order: RawKitchenOrder) {
  const schedule = order.extra_fields?.schedule;
  if (schedule?.asap) return 'Lo antes posible';
  return schedule?.time_12 || schedule?.time_24 || null;
}

function createKitchenCanonicalReadClient() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export default async function KitchenPage() {
  const ctx = await getAuthContext();

  if (!ctx) {
    redirect('/login');
  }

  const canAccessKitchen = isMasterOrAdminRole(ctx.roles) || ctx.roles.includes('kitchen');
  if (!canAccessKitchen) {
    redirect(resolveHomePath(ctx.roles));
  }

  const [profileResult, ordersResult, openInventoryCountsResult, expectedReceiptsResult] = await Promise.all([
    ctx.supabase
      .from('profiles')
      .select('full_name')
      .eq('id', ctx.user.id)
      .maybeSingle(),
    ctx.supabase
      .from('orders')
      .select(
        [
          'id',
          'order_number',
          'status',
          'fulfillment',
          'delivery_address',
          'notes',
          'created_at',
          'sent_to_kitchen_at',
          'kitchen_started_at',
          'ready_at',
          'eta_minutes',
          'extra_fields',
          'client:clients(full_name, phone)',
        ].join(', ')
      )
      .in('status', ['confirmed', 'in_kitchen', 'ready'])
      .order('sent_to_kitchen_at', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .limit(120),
    ctx.supabase
      .from('inventory_counts')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'open')
      .eq('responsible_role', 'kitchen'),
    ctx.supabase
      .from('inventory_planned_flows')
      .select('id', { count: 'exact', head: true })
      .eq('flow_type', 'expected_receipt')
      .eq('status', 'active'),
  ]);
  const { data: profile } = profileResult;
  const { data: ordersData, error: ordersError } = ordersResult;

  if (ordersError) {
    throw new Error(ordersError.message);
  }

  if (openInventoryCountsResult.error) {
    console.warn('Kitchen inventory count badge unavailable', openInventoryCountsResult.error.message);
  }
  if (expectedReceiptsResult.error) {
    console.warn('Kitchen expected receipt badge unavailable', expectedReceiptsResult.error.message);
  }

  const rawOrders = (ordersData ?? []) as unknown as RawKitchenOrder[];
  const orderIds = rawOrders.map((order) => order.id);
  const canonicalReadClient = createKitchenCanonicalReadClient() ?? ctx.supabase;

  const preparingIds = rawOrders.filter(order => order.status === 'in_kitchen').map(order => order.id);
  const [itemsResult, changeEventsResult, incidentEventsResult, crmRedemptionsResult, splits] = await Promise.all([
    orderIds.length
      ? ctx.supabase
          .from('order_items')
          .select(`id, order_id, qty, product_name_snapshot, notes,
            snapshots:order_item_components(component_product_id, qty, component_name_snapshot),
            product:products!order_items_product_id_fkey(
              units_per_service, inventory_policy, is_detail_editable, detail_units_limit,
              components:product_components!product_components_parent_product_id_fkey(
                component_product_id, component_mode, quantity, is_required, counts_toward_detail_limit, sort_order,
                component:products!product_components_component_product_id_fkey(name, inventory_policy)
              )
            )`)
          .in('order_id', orderIds)
          .order('id', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    orderIds.length
      ? ctx.supabase
          .from('order_timeline_events')
          .select('id, order_id, title, message, payload, created_at')
          .in('order_id', orderIds)
          .eq('event_type', 'order_modified')
          .order('created_at', { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [], error: null }),
    orderIds.length
      ? ctx.supabase
          .from('order_timeline_events')
          .select('id, order_id, event_type, message, payload, created_at')
          .in('order_id', orderIds)
          .in('event_type', [
            'kitchen_incident',
            'kitchen_incident_reviewed',
            'kitchen_incident_resolved',
            'kitchen_incident_reopened',
          ])
          .order('created_at', { ascending: false })
          .limit(200)
      : Promise.resolve({ data: [], error: null }),
    orderIds.length
      ? canonicalReadClient
          .from('crm_play_redemptions')
          .select('order_item_id, play_name_snapshot')
          .in('order_id', orderIds)
          .in('status', ['reserved', 'redeemed'])
      : Promise.resolve({ data: [], error: null }),
    preparingIds.length
      ? canonicalReadClient.from('inventory_planned_flows').select('order_id,capture_details')
          .in('order_id', preparingIds).eq('flow_type', 'order_commitment').eq('status', 'active')
      : Promise.resolve({ data: [] }),
  ]);
  // A split may have two commitments. Only pass a single summary per product.
  const prefried = new Map<number, Map<number, string>>();
  for (const flow of splits.data ?? []) {
    const split = flow.capture_details?.kitchen_split;
    if (!split || !(split.units > 0)) continue;
    const items = prefried.get(flow.order_id) ?? new Map<number, string>();
    items.set(split.raw_id, `${split.name}: ${split.units} UND · ${split.mode === 'reported' ? 'indicado' : 'previsto'}`);
    prefried.set(flow.order_id, items);
  }
  const { data: itemsData, error: itemsError } = itemsResult;
  const { data: changeEventsData, error: changeEventsError } = changeEventsResult;
  const { data: incidentEventsData, error: incidentEventsError } = incidentEventsResult;

  if (itemsError) {
    throw new Error(itemsError.message);
  }
  if (changeEventsError) {
    throw new Error(changeEventsError.message);
  }
  if (incidentEventsError) {
    throw new Error(incidentEventsError.message);
  }
  if (crmRedemptionsResult.error) {
    console.warn('Kitchen CRM play labels unavailable', crmRedemptionsResult.error.message);
  }

  const rawChangeEvents = (changeEventsData ?? []) as unknown as RawKitchenChangeEvent[];
  const changeEventIds = rawChangeEvents
    .map((event) => Number(event.id))
    .filter((eventId) => Number.isFinite(eventId) && eventId > 0);
  const { data: changeRecipientsData, error: changeRecipientsError } = changeEventIds.length
    ? await ctx.supabase
        .from('order_timeline_event_recipients')
        .select('id, event_id')
        .in('event_id', changeEventIds)
        .eq('target_role', 'kitchen')
        .eq('requires_action', true)
        .is('read_at', null)
    : { data: [], error: null };

  if (changeRecipientsError) {
    throw new Error(changeRecipientsError.message);
  }

  const crmPlayNameByOrderItemId = new Map<number, string>();
  for (const redemption of (crmRedemptionsResult.data ?? []) as unknown as RawKitchenCrmRedemption[]) {
    const orderItemId = Number(redemption.order_item_id);
    const playName = redemption.play_name_snapshot?.trim();
    if (Number.isFinite(orderItemId) && orderItemId > 0 && playName) {
      crmPlayNameByOrderItemId.set(orderItemId, playName);
    }
  }

  const itemsByOrder = new Map<number, KitchenOrderItem[]>();
  for (const item of (itemsData ?? []) as unknown as RawKitchenItem[]) {
    const orderItems = itemsByOrder.get(item.order_id) ?? [];
    const product = Array.isArray(item.product) ? item.product[0] ?? null : item.product;
    const presentationInput = {
      qty: toSafeNumber(item.qty, 0),
      name: item.product_name_snapshot || 'Producto',
      notes: item.notes,
      unitsPerService: toSafeNumber(product?.units_per_service, 0),
      composition: product?.inventory_policy === 'components' ? {
        editable: Boolean(product.is_detail_editable),
        detailLimit: toSafeNumber(product.detail_units_limit),
        components: [...(product.components ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order || a.component_product_id - b.component_product_id)
          .map(component => {
            const child = Array.isArray(component.component) ? component.component[0] : component.component;
            return {
              productId: component.component_product_id,
              name: child?.name || `Componente #${component.component_product_id}`,
              mode: component.component_mode,
              quantity: toSafeNumber(component.quantity),
              required: component.is_required,
              countsTowardLimit: component.counts_toward_detail_limit,
              isNested: child?.inventory_policy === 'components',
            };
          }),
        snapshots: (item.snapshots ?? []).map(snapshot => ({
          productId: snapshot.component_product_id,
          name: snapshot.component_name_snapshot || '',
          qty: toSafeNumber(snapshot.qty),
        })),
      } : product ? null : undefined,
    };
    orderItems.push({
      id: item.id,
      qty: presentationInput.qty,
      name: presentationInput.name,
      // Calculate once on the server; screen, total and ticket share this result.
      presentation: getKitchenItemPresentation(presentationInput),
      crmPlayName: crmPlayNameByOrderItemId.get(item.id) ?? null,
    });
    itemsByOrder.set(item.order_id, orderItems);
  }

  const statusOrder: Record<RawKitchenOrder['status'], number> = {
    confirmed: 0,
    in_kitchen: 1,
    ready: 2,
  };

  const orders: KitchenOrder[] = rawOrders
    .map((order) => {
      const client = normalizeClient(order);

      return {
        id: order.id,
        orderNumber: order.order_number || String(order.id),
        displayNumber: formatOrderDisplayNumber(order.id),
        prefriedSummary: Array.from(prefried.get(order.id)?.values() ?? []),
        status: order.status,
        clientName: client?.full_name || 'Cliente',
        clientPhone: client?.phone || null,
        fulfillment: order.fulfillment,
        deliveryAddress: order.delivery_address,
        notes: order.notes,
        createdAt: order.created_at,
        scheduledDate: order.extra_fields?.schedule?.date || null,
        scheduledTime: getScheduleTime(order),
        sentToKitchenAt: order.sent_to_kitchen_at,
        kitchenStartedAt: order.kitchen_started_at,
        readyAt: order.ready_at,
        etaMinutes: order.eta_minutes == null ? null : toSafeNumber(order.eta_minutes, 0),
        items: itemsByOrder.get(order.id) ?? [],
      };
    })
    .sort((a, b) => {
      const statusDiff = statusOrder[a.status] - statusOrder[b.status];
      if (statusDiff !== 0) return statusDiff;
      return `${a.scheduledDate || ''}|${a.scheduledTime || ''}|${a.createdAt}`.localeCompare(
        `${b.scheduledDate || ''}|${b.scheduledTime || ''}|${b.createdAt}`
      );
    });

  const changeEventById = new Map(
    rawChangeEvents.map((event) => [Number(event.id), event]),
  );
  const changeAlerts: KitchenOrderChangeAlert[] = (
    (changeRecipientsData ?? []) as unknown as RawKitchenChangeRecipient[]
  )
    .flatMap((recipient) => {
      const recipientId = Number(recipient.id);
      const eventId = Number(recipient.event_id);
      const event = changeEventById.get(eventId);
      const orderId = Number(event?.order_id);
      if (
        !event ||
        !Number.isFinite(recipientId) ||
        recipientId <= 0 ||
        !Number.isFinite(eventId) ||
        eventId <= 0 ||
        !Number.isFinite(orderId) ||
        orderId <= 0
      ) {
        return [];
      }

      const payload =
        event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
          ? event.payload
          : {};
      const changedSections = Array.isArray(payload.changed_sections)
        ? payload.changed_sections
            .map((value) => String(value ?? '').trim())
            .filter(Boolean)
        : [];

      return [{
        recipientId,
        eventId,
        orderId,
        title: event.title?.trim() || 'Orden modificada durante preparación',
        message: event.message?.trim() || 'Se realizaron cambios en la orden.',
        reason: String(payload.reason ?? '').trim() || null,
        changedSections,
        createdAt: event.created_at,
      }];
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const rawIncidentEvents = (incidentEventsData ?? []) as unknown as RawKitchenIncidentEvent[];
  const latestLifecycleByIncidentId = new Map<number, RawKitchenIncidentEvent>();
  for (const event of rawIncidentEvents) {
    if (event.event_type === 'kitchen_incident') continue;
    const sourceIncidentEventId = Number(event.payload?.source_incident_event_id);
    if (!Number.isFinite(sourceIncidentEventId) || sourceIncidentEventId <= 0) continue;
    const current = latestLifecycleByIncidentId.get(sourceIncidentEventId);
    if (!current || event.created_at > current.created_at) {
      latestLifecycleByIncidentId.set(sourceIncidentEventId, event);
    }
  }

  const incidentAlerts: KitchenIncidentAlert[] = rawIncidentEvents
    .filter((event) => event.event_type === 'kitchen_incident')
    .flatMap((event) => {
      const eventId = Number(event.id);
      const orderId = Number(event.order_id);
      if (!Number.isFinite(eventId) || eventId <= 0 || !Number.isFinite(orderId) || orderId <= 0) {
        return [];
      }

      const lifecycle = latestLifecycleByIncidentId.get(eventId);
      const status: KitchenIncidentAlert['status'] = kitchenIncidentStatusFromLifecycle(
        lifecycle?.event_type,
      );

      return [{
        eventId,
        orderId,
        message: event.message?.trim() || 'Cocina reporto una incidencia.',
        status,
        reportedAt: event.created_at,
        updatedAt: lifecycle?.created_at || event.created_at,
      }];
    })
    .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));

  return (
    <KitchenClient
      publicVapidKey={getPublicVapidKey()}
      fullName={
        profile?.full_name?.trim() ||
        ctx.user.user_metadata?.full_name ||
        ctx.user.user_metadata?.name ||
        'Cocina'
      }
      orders={orders}
      changeAlerts={changeAlerts}
      incidentAlerts={incidentAlerts}
      inventoryTaskCount={
        Number(openInventoryCountsResult.count || 0)
        + Number(expectedReceiptsResult.count || 0)
      }
    />
  );
}
