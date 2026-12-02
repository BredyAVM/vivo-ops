import type { EventBudgetComponent } from './event-budget.ts';

export type EventPackSelection = { productId: number; qty: number; productName?: string };
export type EventPackConfiguration = {
  productId: number; name: string; pieces: number;
  options: {
    productId: number; name: string; quantity: number; mode: 'fixed' | 'selectable';
    required: boolean; countsAsPiece: boolean;
  }[];
};

/** Quantities describe ONE pack. Only the validated leaves enter the event's stock snapshot. */
export function resolveEventPackSelections(value: EventPackSelection[], config: EventPackConfiguration) {
  if (!Array.isArray(value) || value.length > 50) throw new Error('Revisa la composición por paquete.');
  const selections = new Map<number, number>();
  for (const part of value) {
    if (!part || !Number.isSafeInteger(part.productId) || !Number.isSafeInteger(part.qty)
      || part.qty < 0 || part.qty > 1000000 || selections.has(part.productId)
      || !config.options.some(option => option.productId === part.productId)) {
      throw new Error('La composición contiene productos o cantidades inválidos.');
    }
    selections.set(part.productId, part.qty);
  }
  const result: EventPackSelection[] = [];
  let pieces = 0;
  for (const option of config.options) {
    const qty = selections.get(option.productId) ?? (option.mode === 'fixed' && option.required ? option.quantity : 0);
    if (!Number.isSafeInteger(qty) || qty < 0
      || (option.mode === 'fixed' && option.required && qty !== option.quantity)
      || (option.mode === 'fixed' && !option.required && qty > option.quantity)) {
      throw new Error(`Revisa la cantidad de ${option.name} por paquete.`);
    }
    if (option.countsAsPiece) pieces += qty;
    if (qty) result.push({ productId: option.productId, productName: option.name, qty });
  }
  if (!result.length || (config.pieces > 0 ? pieces !== config.pieces : pieces <= 0)) {
    throw new Error(config.pieces > 0 ? `Selecciona exactamente ${config.pieces} piezas por paquete. La salsa va aparte.` : 'Selecciona las piezas del paquete.');
  }
  return result;
}

export function expandEventPack(component: EventBudgetComponent, config: EventPackConfiguration): EventBudgetComponent[] {
  if (component.productId !== config.productId || !Number.isSafeInteger(component.qty) || component.qty < 1 || component.qty > 1000000) {
    throw new Error('Indica una cantidad entera válida de paquetes.');
  }
  return resolveEventPackSelections(component.selections ?? [], config).map(part => {
    const qty = part.qty * component.qty;
    if (qty > 1000000) throw new Error('La cantidad total de piezas supera el límite del evento.');
    return { productId: part.productId, productName: part.productName!, qty, preparationMode: component.preparationMode };
  });
}

/** The stock snapshot holds one total per physical product. Never silently merge different preparation modes. */
export function mergeEventPhysicalComponents(components: EventBudgetComponent[]) {
  const result = new Map<number, EventBudgetComponent>();
  for (const component of components) {
    const prior = result.get(component.productId);
    if (prior && prior.preparationMode !== component.preparationMode) throw new Error(`Usa una sola preparación para ${component.productName} en este evento.`);
    const qty = (prior?.qty ?? 0) + component.qty;
    if (qty > 1000000) throw new Error('La cantidad total de un producto supera el límite del evento.');
    result.set(component.productId, { ...component, qty });
  }
  if (result.size > 50) throw new Error('El evento admite hasta 50 productos físicos.');
  return [...result.values()];
}
