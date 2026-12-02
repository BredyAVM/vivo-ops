import { quoteMenuOrder, readMenuOrderQuote, type MenuOrderQuote, type OrderMenuGraph } from './order-menu.ts';

export type RepeatedMenuResult = { quote: MenuOrderQuote | null; issue: string | null };

export function muerdemeConfigurationsChanged(before: (string[] | string | null)[], after: (string[] | string | null)[]) {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => JSON.stringify(key) + ':' + stable(entry)).join(',') + '}';
    return JSON.stringify(value);
  };
  return stable(before.map(readMenuOrderQuote).filter(Boolean)) !== stable(after.map(readMenuOrderQuote).filter(Boolean));
}

/** A new purchase keeps choices, never historical prices or physical certificates.
 * Removed options require a human choice; there is no automatic replacement. */
export function repeatMenuQuote(graph: OrderMenuGraph, previous: MenuOrderQuote): MenuOrderQuote {
  // Repeating a purchase never silently spends another tasting allowance.
  const selection = { ...previous.selection };
  delete selection.tastingAdvisorId;
  const next = quoteMenuOrder(graph, selection);
  if (next.productId !== previous.productId) throw new Error('El producto cambió de identidad. Selecciónalo de nuevo.');
  return next;
}

export async function refreshMenuLines(lines: (string[] | string | null)[], load: (id: string) => Promise<OrderMenuGraph>): Promise<RepeatedMenuResult[]> {
  if (lines.length > 60) throw new Error('Se admiten hasta 60 productos por revisión.');
  const cache = new Map<string, Promise<OrderMenuGraph>>();
  const results: RepeatedMenuResult[] = [];
  // Sequential and cached: one bounded graph read per distinct configured product.
  for (const detail of lines) {
    try {
      const previous = readMenuOrderQuote(detail);
      if (!previous) { results.push({ quote: null, issue: null }); continue; }
      let graph = cache.get(previous.selection.entryId);
      if (!graph) { graph = load(previous.selection.entryId); cache.set(previous.selection.entryId, graph); }
      results.push({ quote: repeatMenuQuote(await graph, previous), issue: null });
    } catch {
      results.push({ quote: null, issue: 'No se pudo recuperar esta configuración vigente de Muérdeme. Vuelve a elegirla en el menú; no se sustituyeron sus opciones.' });
    }
  }
  return results;
}
