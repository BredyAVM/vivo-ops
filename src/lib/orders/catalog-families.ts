// Display groups only: never change product identity, pricing, permissions or stock.
export const catalogFamilies = [
  ['all', 'Todos'], ['burgers', 'Hamburguesas'], ['fried', 'Fritos'], ['packs', 'Packs y combos'],
  ['prefried', 'Prefritos'],
  ['beverages', 'Bebidas'], ['sauces', 'Salsas'], ['delivery', 'Delivery'],
  ['other', 'Otros'],
] as const;
export type CatalogFamily = typeof catalogFamilies[number][0];
export function catalogSearchText(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
export function productCatalogFamily(product: { name: string; sku?: string | null; type?: string | null; inventoryGroup?: string | null }): CatalogFamily {
  const text = catalogSearchText(`${product.name} ${product.sku ?? ''}`);
  if (/delivery|envio|domicilio/.test(text)) return 'delivery';
  if (product.type === 'gambit' || /obsequio|regalo|cumpleanos/.test(text)) return 'other';
  const group = product.inventoryGroup;
  if (group === 'prefried' || /pre[ -]?frit/.test(text)) return 'prefried';
  if (group === 'raw' || /crud[oa]/.test(text)) return 'other';
  if (product.type === 'combo' || /\bcombo\b|\bpack\b|\bsingle\b|vivo box|chiqui/.test(text)) return 'packs';
  if (group === 'sauces' || /salsa|aderezo/.test(text)) return 'sauces';
  if (group === 'beverages' || /pepsi|coca[ -]?cola|malta|lipton|yuk|yup|jugo|chinotto|chinoto|frescolita|fanta|hit\b|refresco|bebida|agua\b/.test(text)) return 'beverages';
  if (/papa/.test(text)) return 'other';
  if (/hamburguesa|burger/.test(text)) return 'burgers';
  if (group === 'fried' || /tequen|empanad|cachita|mandoca|bombi|bomby|dond|dolly|frit/.test(text)) return 'fried';
  return 'other';
}
