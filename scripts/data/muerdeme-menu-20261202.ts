import type { MenuDocument, MenuBurger } from '../../src/lib/brands/menu-model.ts';
type MenuIngredient = MenuBurger['ingredients'][number];

// Approved menu, not demo data. Reference IDs are local placeholders; the loader
// replaces them with IDs returned by the canonical save command, in this order.
export const approvedMenuIds = {
  bacon: 'a6120200-0000-4000-8000-000000000001',
  cheese: 'a6120200-0000-4000-8000-000000000002',
  fries: 'a6120200-0000-4000-8000-000000000003',
  muerdeme: 'a6120200-0000-4000-8000-000000000004',
  cheeseburger: 'a6120200-0000-4000-8000-000000000005',
  oklahoma: 'a6120200-0000-4000-8000-000000000006',
  bigTasty: 'a6120200-0000-4000-8000-000000000007',
  porkStyle: 'a6120200-0000-4000-8000-000000000008',
} as const;
const ingredient = (key: string, label: string, removable = true): MenuIngredient => ({ key, label, removable });
const base = (kind: MenuDocument['kind'], name: string): MenuDocument => ({
  schemaVersion: 1, kind, name, archived: false, variants: [], comboGroups: [], friesUpgrades: [],
});
const side = (kind: 'extra' | 'fries', name: string, label: string, priceUsd: number): MenuDocument => ({
  ...base(kind, name), variants: [{ key: 'standard', label, priceUsd, burger: null }],
});
const tasty = ingredient('sauce', 'Salsa American Tasty');
const onion = ingredient('onion', 'Cebolla picadita');
const pickles = ingredient('pickles', 'Pepinillos');
function burger(name: string, single: number, double: number, toppings: MenuIngredient[]): MenuDocument {
  return { ...base('burger', name), variants: ([false, true] as const).flatMap(withFries =>
    ([1, 2] as const).map(pattyCount => ({
      key: `${pattyCount === 1 ? 'single' : 'double'}${withFries ? '_fries' : ''}`,
      label: `${pattyCount === 1 ? 'Simple · 100 g' : 'Doble · 2 × 100 g'}${withFries ? ' + papas 120 g' : ''}`,
      priceUsd: Math.round(((pattyCount === 1 ? single : double) + (withFries ? 1 : 0)) * 100) / 100,
      burger: {
        pattyCount,
        ingredients: [ingredient('bread', 'Pan de papa', false),
          ingredient('beef', pattyCount === 1 ? 'Carne de res · 100 g' : 'Carne de res · 2 × 100 g', false),
          ingredient('cheese', `Queso americano · ${pattyCount === 1 ? '1 lonja' : '2 lonjas'}`), ...structuredClone(toppings)],
        extras: [approvedMenuIds.bacon, approvedMenuIds.cheese].map(entryId => ({ entryId, variantKey: 'standard', maxQty: 1 })),
        includedFries: withFries ? { entryId: approvedMenuIds.fries, variantKey: 'standard', quantity: 1 } : null,
      },
    }))),
  };
}
export const approvedMenu = [
  { entryId: approvedMenuIds.bacon, document: side('extra', 'Extra de tocineta', 'Extra', 1) },
  { entryId: approvedMenuIds.cheese, document: side('extra', 'Extra de queso americano', 'Extra', 1) },
  { entryId: approvedMenuIds.fries, document: side('fries', 'Papas fritas', '120 g', 2) },
  { entryId: approvedMenuIds.muerdeme, document: burger('Muérdeme', 5.99, 7.99, [ingredient('bacon', 'Tocineta'), pickles, onion, tasty]) },
  { entryId: approvedMenuIds.cheeseburger, document: burger('Cheeseburger', 5.49, 7.49, [pickles, onion, tasty]) },
  { entryId: approvedMenuIds.oklahoma, document: burger('Oklahoma', 5.49, 7.49, [ingredient('onion', 'Cebolla dorada con la carne a la plancha'), tasty]) },
  { entryId: approvedMenuIds.bigTasty, document: burger('Big Tasty', 5.49, 7.49, [ingredient('lettuce', 'Lechuga'), pickles, onion, tasty]) },
  { entryId: approvedMenuIds.porkStyle, document: burger('Pork Style', 6.99, 8.99, [ingredient('pork', 'Lomo de cerdo deshilachado'), ingredient('onion', 'Cebolla crujiente'), ingredient('sauce', 'Salsa de tocineta ahumada Pig Warrior')]) },
];
export const approvedUntrackedRecipe = {
  schemaVersion: 1 as const, mode: 'untracked' as const,
  note: 'Autorizado por Administración: inicio de Muérdeme sin control ni descuento de inventario; se configurará después de evaluar la operación.',
  lines: [],
};
