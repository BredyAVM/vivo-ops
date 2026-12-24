export type AutomaticPrefriedUse = {
  rawItemId: number;
  prefriedItemId: number;
  prefriedName: string;
  units: number;
  services: number;
  kitchenAssigned?: boolean;
};

export function mapAutomaticPrefriedUses(value: unknown): AutomaticPrefriedUse[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const row = entry as Record<string, unknown>;
    const rawItemId = Number(row.raw_inventory_item_id);
    const prefriedItemId = Number(row.prefried_inventory_item_id);
    const units = Number(row.raw_quantity_units);
    const services = Number(row.prefried_quantity_units);
    if (![rawItemId, prefriedItemId, units, services].every((n) => Number.isFinite(n) && n > 0)) return [];
    return [{ rawItemId, prefriedItemId, units, services, kitchenAssigned: row.kitchen_assigned === true,
      prefriedName: String(row.prefried_name || 'Prefrito') }];
  });
}
