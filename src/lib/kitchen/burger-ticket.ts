import type { MenuStockSnapshot } from '../brands/inventory-menu.ts';
import type { MenuOrderQuote } from '../brands/order-menu.ts';
import type { KitchenItemPresentation } from './order-presentation.ts';

export type KitchenBurgerTicket = {
  identity: string;
  name: string;
  variant: string;
  accompaniment: string;
  fries: number;
  removed: string[];
  extras: { label: string; quantity: number | null }[];
  notes: string[];
};

// Keys only describe saved preparation. Never consult today's catalog or derive
// inventory consumption from these display groups.
function stable(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(stable));
  if (value && typeof value === 'object') {
    return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)]));
  }
  return JSON.stringify(value) ?? 'null';
}

export function burgerExtra(raw: string): KitchenBurgerTicket['extras'][number] {
  const match = raw.match(/^(\d+) (.+)$/);
  if (!match || Number(match[1]) < 1) return { label: raw, quantity: null };
  return { quantity: Number(match[1]), label: match[2].replace(/^Extra de\s+/i, '').replace(/ · Extra$/i, '') };
}

export function burgerRemoval(label: string) {
  return label.replace(/ · \d+ lonjas?$/i, '');
}

export function withoutIncludedFries(label: string) {
  return label.replace(/\s*\+ papas\s+[^+]+$/i, '').trim();
}

export function savedBurgerTicket(quote: MenuOrderQuote, snapshot: MenuStockSnapshot, notes: string | null): KitchenBurgerTicket | undefined {
  // Single configured burgers only. Combos and uncertain receipts keep their
  // existing per-slot presentation; do not flatten their assembly relationships.
  const [burger, ...sides] = snapshot.kitchen;
  if (quote.selection.slots.length || !burger || burger.kind !== 'burger' || burger.quantity !== 1 || burger.slot
    || sides.some(s => s.kind !== 'fries' || s.slot !== 'Papas incluidas' || !Number.isSafeInteger(s.quantity))) return;
  const separator = burger.label.indexOf(' · ');
  if (separator < 1) return;
  const name = burger.label.slice(0, separator);
  const savedVariant = burger.label.slice(separator + 3);
  if (/\+ papas\b/i.test(savedVariant) && !sides.length) return;
  const variant = withoutIncludedFries(savedVariant)
    .replace(/^Doble · 2 × (\d+(?:[.,]\d+)?) g$/, 'Doble · 2 carnes de $1 g cada una');
  if (!variant) return;
  const generated = new Set(quote.detailLines.map(line => line.trim()));
  const freeNotes = String(notes ?? '').split('\n').map(line => line.trim()).filter(line => line
    && !/^@(sel|prep|event|crm|muerdeme(?:-stock)?)\|/i.test(line) && !generated.has(line));
  const notices = [...quote.detailLines.filter(line => /^Obsequio de campaña:/i.test(line)), ...freeNotes];
  return {
    identity: stable({ productId: quote.productId, selection: { ...quote.selection,
      removed: [...quote.selection.removed].sort(),
      extras: [...quote.selection.extras].sort((a, b) => stable(a).localeCompare(stable(b))),
    }, revisions: quote.revisions,
      recipeRevisions: snapshot.recipeRevisions,
      kitchen: snapshot.kitchen.map(unit => ({ ...unit, removed: [...unit.removed].sort(), extras: [...unit.extras].sort() })), notices }),
    name, variant,
    accompaniment: sides.length ? sides.map(s => {
      const label = s.label.replace(/^Papas fritas · /, '');
      return `Con papas · ${s.quantity === 1 ? '' : `${s.quantity} porciones de `}${label} por hamburguesa`;
    }).join(' · ') : 'Sin papas',
    fries: sides.reduce((sum, s) => sum + s.quantity, 0),
    removed: burger.removed.map(burgerRemoval), extras: burger.extras.map(burgerExtra), notes: notices,
  };
}

type TicketItem = { id: number; qty: number; name: string; crmPlayName: string | null; presentation: KitchenItemPresentation };
export type KitchenTicketRow<T extends TicketItem = TicketItem> = { item: T; quantity: number; sourceIds: number[] };

/** Order-local, read-only grouping. A saved unit is counted once, never multiplied. */
export function groupKitchenTicketItems<T extends TicketItem>(items: readonly T[]): KitchenTicketRow<T>[] {
  const rows: KitchenTicketRow<T>[] = [];
  const groups = new Map<string, KitchenTicketRow<T>>();
  for (const item of items) {
    const ticket = item.presentation.burgerTicket;
    const key = ticket && !item.presentation.quantityWarning && item.qty === 1
      ? JSON.stringify([ticket.identity, item.name, item.crmPlayName]) : null;
    const existing = key ? groups.get(key) : undefined;
    if (existing) { existing.quantity += 1; existing.sourceIds.push(item.id); }
    else {
      const row = { item, quantity: item.qty, sourceIds: [item.id] };
      rows.push(row);
      if (key) groups.set(key, row);
    }
  }
  return rows;
}

export function burgerExtraScope(quantity: number | null, burgers: number): string {
  if (quantity === null) return burgers === 1 ? 'En esta hamburguesa' : `En las ${burgers} hamburguesas`;
  const each = `${quantity} extra${quantity === 1 ? '' : 's'} por hamburguesa`;
  return burgers === 1 ? each : `${each} · ${quantity * burgers} extras en total`;
}

export function kitchenBurgerOrderSummary(items: readonly TicketItem[]): string | null {
  // Delivery is a service, not a preparation. Ignore it only for this summary
  // when Kitchen already resolved it to zero units; keep the original ticket,
  // quantities, mixed-food fallback and review warnings untouched.
  const foodItems = items.filter(({ name, presentation: p }) => !(
    /\b(delivery|entrega|envio|envío)\b/i.test(name)
    && p.totalUnits === 0 && p.preparedUnits === 0
    && !p.brand && !p.burgerTicket && !p.quantityWarning
  ));
  if (!foodItems.length || foodItems.some(i => !i.presentation.burgerTicket || i.presentation.quantityWarning || i.qty !== 1)) return null;
  const fries = foodItems.reduce((sum, i) => sum + i.presentation.burgerTicket!.fries, 0);
  return `${foodItems.length} hamburguesa${foodItems.length === 1 ? '' : 's'}`
    + (fries ? ` · ${fries} ${fries === 1 ? 'porción' : 'porciones'} de papas` : ' · sin papas');
}
