/** Versioned SKUs keep historical catalog prices and rider rates intact. */
export const DELIVERY_TARIFF_PREFIX = 'DEL_V2_';
export const DELIVERY_KM_SKU = 'DEL_V2_5';
type CatalogEntry = { sku?: string | null; name?: string | null; isActive?: boolean; is_active?: boolean | null };
export function isKilometerDelivery(product: CatalogEntry | null | undefined) {
  return product?.sku === DELIVERY_KM_SKU || (!product?.sku && /^Delivery 5 por km$/i.test(product?.name ?? ''));
}
export function isNewDelivery(product: CatalogEntry | null | undefined) {
  return /^DEL_V2_[1-5]$/.test(product?.sku ?? '');
}
/** Hide old options only after the complete replacement catalog is available. Never filter saved lines. */
export function currentDeliveryCatalog<T extends CatalogEntry>(products: T[]): T[] {
  const complete = [1, 2, 3, 4, 5].every(n => products.some(p => p.sku === `${DELIVERY_TARIFF_PREFIX}${n}` && p.isActive !== false && p.is_active !== false));
  return complete ? products.filter(p => !/^DEL_Z[1-7]$/.test(p.sku ?? '')) : products;
}
export function parseDeliveryKilometers(value: string | number): number {
  const text = String(value).trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Indica la distancia en km, con hasta dos decimales.');
  const km = Number(text);
  if (!Number.isFinite(km) || km <= 11 || km > 999999) throw new Error('Delivery 5 requiere una distancia mayor de 11 km.');
  return km;
}
export function validateDeliveryQuantity(sku: string | null | undefined, quantity: number) {
  if (isKilometerDelivery({ sku })) return parseDeliveryKilometers(quantity);
  if (isNewDelivery({ sku }) && quantity !== 1) throw new Error('Selecciona un solo delivery por pedido.');
  return quantity;
}
export function deliveryDistanceLabel(km: number) {
  return `${km.toLocaleString('es-VE', { maximumFractionDigits: 2 })} km`;
}
export function deliveryLineLabel(name: string, sku: string | null | undefined, qty: number) {
  return isKilometerDelivery({ sku, name }) ? `${name} · ${deliveryDistanceLabel(qty)}` : null;
}
export function deliveryCatalogLabel(name: string, sku: string | null | undefined) {
  const ranges: Record<string, string> = { DEL_V2_1: '0–3 km', DEL_V2_2: '>3–6 km', DEL_V2_3: '>6–9 km', DEL_V2_4: '>9–11 km', DEL_V2_5: 'más de 11 km' };
  return ranges[sku ?? ''] ? `${name} · ${ranges[sku!]}` : name;
}
