import { readMenuOrderQuote, hasMenuOrderDetails, type MenuOrderQuote } from '../brands/order-menu.ts';
import { readMenuStockSnapshot } from '../brands/inventory-menu.ts';
import { burgerExtra, burgerRemoval, savedBurgerTicket, withoutIncludedFries } from '../kitchen/burger-ticket.ts';
import { formatWhatsAppUsd, type WhatsAppSummaryLine } from './whatsapp-summary.ts';

type PricedLine = WhatsAppSummaryLine & { qty: number; totalUsd: number | string | null };
const tastingNotice = 'Obsequio de campaña: hamburguesa y papas. Extras se cobran aparte.';

function burgerLabel(label: string) {
  return label.replace(/ · (Simple|Doble) · ([^·+]+? g)(?= \+|$)/i,
    (_match, size: string, weight: string) => ' ' + size.toLowerCase() + ' (' + weight + ')');
}

function extraText(extra: ReturnType<typeof burgerExtra>) {
  return 'Extra: ' + (extra.quantity && extra.quantity > 1 ? extra.quantity + ' × ' : '') + extra.label;
}

// The quote is available before a kitchen ticket exists (Presup. WS). Its saved
// detail lines also keep each combo modification immediately after its own slot.
function quoteDescription(quote: MenuOrderQuote, notes: string[]) {
  const title = quote.title.replace(/^(?:Degustación · )?Muérdeme · /, '');
  const groups: string[][] = [];
  for (const raw of quote.detailLines) {
    if (raw === tastingNotice) continue;
    const label = raw.trim();
    if (!label) continue;
    if (!/^\s/.test(raw) || !groups.length) {
      groups.push([label]);
      continue;
    }
    const group = groups[groups.length - 1];
    if (label.startsWith('Incluye: ')) {
      group[0] = withoutIncludedFries(group[0]);
      group.push(label.replace(/^Incluye: 1 Papas fritas · (.+?)(?: · Ampliación USD [\d.]+)?$/, 'con papas ($1)'));
    } else if (label.startsWith('Extra: ')) {
      group.push(extraText(burgerExtra(label.slice(7).replace(/ · USD \d+(?:\.\d+)?$/, ''))));
    } else if (label.startsWith('Sin ')) {
      group.push(burgerRemoval(label));
    } else {
      group.push(label);
    }
  }
  const generated = new Set(quote.detailLines.map(line => line.trim()));
  const freeNotes = notes.filter(line => !/^@[\w-]+\|/.test(line) && !generated.has(line));
  const describe = (group: string[]) => [burgerLabel(group[0]), ...group.slice(1)].join(' · ');
  if (!quote.selection.slots.length && groups.length === 1) {
    const [name, ...modifiers] = groups[0];
    const sides = modifiers.filter(label => label.startsWith('con papas ('));
    let heading = burgerLabel(name);
    if (sides.length) heading += ', ' + sides.join(' y ');
    else if (/ · (simple|doble) · /i.test(name) && !/\+ papas\b/i.test(name) && !modifiers.some(label => label.startsWith('Incluye:'))) heading += ', sin papas';
    return { title: heading, details: [...modifiers.filter(label => !sides.includes(label)), ...freeNotes] };
  }
  return { title, details: [...groups.map(describe), ...freeNotes] };
}

function describeLine(line: PricedLine) {
  const notes = (line.detailLines ?? []).map(detail => detail.trim()).filter(Boolean);
  if (line.qty !== 1 || !hasMenuOrderDetails(notes)) return null;
  try {
    const quote = readMenuOrderQuote(notes);
    if (!quote) return null;
    const savedNotes = notes.join('\n');
    const receipt = readMenuStockSnapshot(savedNotes);
    const ticket = receipt?.status === 'ready' && receipt.entryId === quote.selection.entryId && receipt.productId === quote.productId
      ? savedBurgerTicket(quote, receipt, savedNotes) : undefined;
    const tasting = quote.selection.tastingAdvisorId ? ' · Degustación' : '';
    if (ticket && receipt) {
      const sides = receipt.kitchen.slice(1).map(side => {
        const size = side.label.replace(/^Papas fritas · /, '');
        return side.quantity === 1 ? 'con papas (' + size + ')' : 'con ' + side.quantity + ' porciones de papas (' + size + ')';
      });
      const title = burgerLabel(withoutIncludedFries(receipt.kitchen[0].label)) + ', ' + (sides.join(' y ') || 'sin papas') + tasting;
      const details = [...ticket.removed.map(label => 'Sin ' + label), ...ticket.extras.map(extraText),
        ...ticket.notes.filter(note => note !== tastingNotice && !/^@[\w-]+\|/.test(note))];
      return { title, details, identity: ticket.identity };
    }
    const description = quoteDescription(quote, notes);
    // A configured combo always keeps its units together and retains its own price.
    const identity = !receipt && !quote.selection.slots.length
      ? JSON.stringify([quote.productId, quote.selection, quote.revisions, description]) : null;
    return { title: description.title + tasting, details: description.details, identity };
  } catch {
    // An older/incomplete receipt keeps its original customer-facing lines.
    return null;
  }
}

export function compactMenuWhatsAppLines(lines: PricedLine[]): WhatsAppSummaryLine[] {
  const result: WhatsAppSummaryLine[] = [];
  const groups = new Map<string, { row: WhatsAppSummaryLine; qty: number; cents: number }>();
  for (const line of lines) {
    const menu = describeLine(line);
    if (!menu || line.totalUsd == null || !Number.isFinite(Number(line.totalUsd))) {
      result.push(line);
      continue;
    }
    const cents = Math.round(Number(line.totalUsd) * 100);
    const key = menu.identity && JSON.stringify([menu.identity, menu.title, cents]);
    let group = key ? groups.get(key) : undefined;
    if (!group) {
      const row = { text: '', detailLines: menu.details, priority: line.priority };
      group = { row, qty: 0, cents: 0 };
      result.push(row);
      if (key) groups.set(key, group);
    }
    group.qty++;
    group.cents += cents;
    group.row.text = '- ' + group.qty + ' ' + menu.title + ': ' + formatWhatsAppUsd(group.cents / 100);
    if (group.qty === 2) {
      group.row.detailLines = (group.row.detailLines ?? []).map(label => label.replace(/^Extra: /, 'Extra por hamburguesa: '));
    }
  }
  return result;
}
