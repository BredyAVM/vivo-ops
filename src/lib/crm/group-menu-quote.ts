import { isDeepStrictEqual } from 'node:util';
import { quoteMenuOrder, type MenuOrderQuote, type MenuOrderSelection, type OrderMenuGraph, type OrderMenuEntry } from '../brands/order-menu.ts';
import { calculateOrderLineSnapshot } from '../pricing/order-snapshots.ts';
import type { Group } from './play-group-plan';

// Internal server-side preview only. Group ids are arbitrary in B5. Never infer
// the commercial treatment from a display name, the SKU or a client parameter.
export type MenuOfferBinding = {
  brand: 'muerdeme'; groupKey: string; arm: 'A' | 'B';
  entryId: string; revision: number;
};
type Bottle = {
  // From the shared-drink resolver, plus the ordinary catalogue price. The
  // shared menu entry itself has a zero combo price, never the retail price.
  entry: OrderMenuEntry; sku: string; sourceCurrency: 'USD' | 'VES'; sourceAmount: number; fxRate: number;
};
type OfferReview = {
  binding: MenuOfferBinding; group: Pick<Group,'id'|'kind'|'benefits'|'coupon'|'menuOffer'|'cheque'>;
  graph: OrderMenuGraph; quote: MenuOrderQuote; bottle?: Bottle;
};
type ReadQuote = (selection: MenuOrderSelection, revisions: Record<string,number>) => Promise<MenuOrderQuote>;
const check: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const cents = (usd: number) => {
  const value = Math.round(usd * 100);
  check(Number.isSafeInteger(value) && value > 0 && value / 100 === usd, 'Revisa los importes de la cotización.');
  return value;
};
function bottleCents(item?: Bottle) {
  check(item && item.sku === 'COKE355ML' && item.entry.entryId === 'vivo:222' && item.entry.productId === 222
    && item.entry.document.kind === 'drink' && !item.entry.document.archived, 'Verifica la Coca-Cola bombita de 355 ml.');
  const stock = item.entry.sharedStock;
  check(stock && stock.revision > 0 && stock.lines.length === 1 && stock.lines[0].inventoryItemId === 115
    && stock.lines[0].quantity === 1, 'Verifica el vínculo de una bombita al inventario.');
  check(['USD','VES'].includes(item.sourceCurrency) && Number.isFinite(item.sourceAmount) && item.sourceAmount > 0
    && Number.isFinite(item.fxRate) && item.fxRate > 0, 'Verifica precio y tasa de la bombita.');
  return cents(calculateOrderLineSnapshot({sourceCurrency:item.sourceCurrency,
    sourceAmount:item.sourceAmount,fxRate:item.fxRate,quantity:1}).lineUsd);
}

/** Recheck both menu configurations through the native muerdeme_order_quote_v1 reader.
 * No order total, discount percentage, CRM reservation or write payload is returned.
 * A second paid drink, delivery and all other lines remain outside this calculation. */
export async function reviewMuerdemeGroupQuote(input: OfferReview, readQuote: ReadQuote) {
  const { binding, group, graph, quote, bottle } = input;
  check(binding.brand === 'muerdeme' && ['A','B'].includes(binding.arm) && binding.groupKey === group.id
    && !!group.id && group.kind === 'benefit' && !group.coupon && !group.cheque, 'Este grupo no tiene una oferta de menú vinculada.');
  const root = graph.entries.find(e => e.entryId === binding.entryId);
  check(root && root.revision === binding.revision && root.productId === quote.productId
    && root.entryId === quote.selection.entryId && root.document.kind === 'burger' && !root.document.archived
    && ['Big Tasty','Cheeseburger','Muérdeme','Oklahoma'].includes(root.document.name.trim()),
  'Revisa la hamburguesa y la versión del menú.');
  const selection = quote.selection;
  check(!selection.tastingAdvisorId && selection.friesUpgrade === null && !selection.slots.length,
    'La oferta no incluye degustaciones, combos ni ampliaciones de papas.');
  const target = root.document.variants.find(v => v.key === selection.variantKey)?.burger;
  const isA = binding.arm === 'A';
  check(target && (isA ? target.pattyCount === 2 && !target.includedFries :
    [1,2].includes(target.pattyCount) && target.includedFries?.quantity === 1),
    'La presentación no corresponde a la modalidad.');
  const bases = root.document.variants.filter(v => v.burger?.pattyCount === (isA ? 1 : target.pattyCount)
    && !v.burger?.includedFries);
  check(bases.length === 1, 'No se identificó una única presentación base del mismo sabor.');
  const products = group.benefits.map(b => b.productId);
  const offer = group.menuOffer;
  if (offer) {
    check(offer.arm === binding.arm && !products.length && offer.burgers.length === 4
      && ['2027-01-07','2027-01-14','2027-01-21','2027-01-28'].includes(offer.weekStartsOn)
      && new Set(offer.burgers.map(b => b.entryId)).size === 4
      && new Set(offer.burgers.map(b => b.productId)).size === 4
      && offer.burgers.some(b => b.entryId === root.entryId && b.productId === root.productId && b.revision === root.revision),
    'La referencia de menú no corresponde a la oferta guardada.');
  }
  check(group.benefits.every(b => b.quantity === 1 && !b.upgradeProductIds.length)
    && new Set(products).size === products.length, 'Revisa las cantidades de la oferta.');
  let drink = 0;
  if (isA) {
    check(!bottle && (offer || products.includes(quote.productId)), 'El producto no corresponde a la mejora de sencilla a doble.');
  } else {
    const fries = graph.entries.find(e => e.entryId === target.includedFries?.entryId);
    check(fries?.document.kind === 'fries' && fries.productId && (offer || (products.length === 2
      && products.includes(fries.productId) && products.includes(222))), 'El grupo B exige papas y bombita.');
    drink = bottleCents(bottle);
  }
  const configured = quoteMenuOrder(graph,selection);
  const base = quoteMenuOrder(graph,{...selection,variantKey:bases[0].key});
  check(isDeepStrictEqual(configured,quote), 'La cotización no coincide con el menú.');
  const [confirmed,plain] = await Promise.all([configured,base].map(q => readQuote(q.selection,q.revisions)));
  check(isDeepStrictEqual(confirmed,configured) && isDeepStrictEqual(plain,base),
    'Cambió la cotización de Muérdeme. Vuelve a consultar el menú.');
  const food = cents(confirmed.unitUsd) - cents(plain.unitUsd);
  check(food > 0, 'No se comprobó una diferencia de precio positiva.');
  return {
    brand:'muerdeme' as const, arm:binding.arm, entryId:root.entryId, revision:root.revision,
    configuredVariant:selection.variantKey, baseVariant:bases[0].key, burgerPaidUsd:plain.unitUsd,
    menuDifferenceUsd:food/100, bottleDifferenceUsd:drink/100, differenceUsd:(food+drink)/100,
    redeemable:false as const, reason:'Falta validar la primera compra y la tanda y registrar la diferencia de Muérdeme en el pedido.',
  };
}
