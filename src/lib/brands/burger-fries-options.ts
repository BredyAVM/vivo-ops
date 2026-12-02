import type { MenuDocument, MenuVariant } from './menu-model.ts';
import type { MenuUnitChoice } from './order-menu.ts';

export type BurgerFriesOption = { plain: MenuVariant; withFries: MenuVariant; supplementUsd: number };

function burgerSignature(variant: MenuVariant): string {
  const burger = variant.burger!;
  return JSON.stringify({
    pattyCount: burger.pattyCount,
    ingredients: [...burger.ingredients].sort((a, b) => a.key.localeCompare(b.key))
      .map(({ key, label, removable }) => [key, label, removable]),
    extras: [...burger.extras].sort((a, b) => `${a.entryId}:${a.variantKey}`.localeCompare(`${b.entryId}:${b.variantKey}`))
      .map(({ entryId, variantKey, maxQty }) => [entryId, variantKey, maxQty]),
  });
}

/** A compact view of existing certified variants; never invents a price or a new selection field. */
export function burgerFriesOptions(document: MenuDocument): BurgerFriesOption[] | null {
  if (document.kind !== 'burger') return null;
  const plain = document.variants.filter(v => v.burger && !v.burger.includedFries);
  const sides = document.variants.filter(v => v.burger?.includedFries);
  if (!plain.length || sides.length !== plain.length) return null;
  const used = new Set<string>();
  const result: BurgerFriesOption[] = [];
  for (const base of plain) {
    const matches = sides.filter(v => v.burger!.includedFries!.quantity === 1 && burgerSignature(v) === burgerSignature(base));
    if (matches.length !== 1 || used.has(matches[0].key) || base.priceUsd === null || matches[0].priceUsd === null) return null;
    const side = matches[0];
    const cents = Math.round(side.priceUsd! * 100) - Math.round(base.priceUsd * 100);
    if (cents < 0) return null;
    used.add(side.key);
    result.push({ plain: base, withFries: side, supplementUsd: cents / 100 });
  }
  return result;
}

/** Keep the same burger's changes when adding/removing its fries; incompatible variants are never paired. */
export function selectBurgerFries<T extends MenuUnitChoice>(unit: T, option: BurgerFriesOption, enabled: boolean): T {
  const variant = enabled ? option.withFries : option.plain;
  return { ...unit, variantKey: variant.key, friesUpgrade: null,
    removed: unit.removed.filter(key => variant.burger!.ingredients.some(i => i.key === key && i.removable)),
    extras: unit.extras.filter(extra => variant.burger!.extras.some(e => e.entryId === extra.entryId
      && e.variantKey === extra.variantKey && extra.quantity <= e.maxQty)),
  };
}
