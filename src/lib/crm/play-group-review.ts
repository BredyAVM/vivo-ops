import { prepareDistribution, type GroupDraft, type Group } from './play-group-plan.ts';
import { firstName, renderPlayMessage } from './play-message.ts';

export type ReviewTotals = {
  id: string; version: number; brand: string; counts: Record<string, number>;
};

export type ReviewSummary = {
  brand: 'vivo' | 'muerdeme'; version: number; total: number; actions: number;
  groups: { name: string; kind: Group['kind']; count: number; example: string }[];
};

// Server-side only. A preview is never a permission to contact, issue or redeem.
// Preserve original assignment independently of the adjusted operational group.
export function reviewGroupDraft(draft: GroupDraft, check: ReviewTotals, names: Map<number,string>) {
  const { plan, definition, original, assignments } = draft;
  const stale = 'La revisión no coincide con la distribución guardada. Vuelve a abrir el borrador.';
  if (!plan || check.id !== draft.id || check.version !== draft.version || check.brand !== definition.brand
    || !['vivo','muerdeme'].includes(definition.brand) || definition.kind === 'anniversary'
    || !check.counts || Object.keys(check.counts).length !== plan.groups.length) throw Error(stale);
  const expected = prepareDistribution(draft, draft.excluded, plan);
  for (const [actual, target] of [[original,expected.original],[assignments,expected.assignments]]) {
    const map = new Map(actual.map(a => [a.clientId, a.groupId]));
    if (actual.length !== target.length || map.size !== target.length ||
      target.some(a => map.get(a.clientId) !== a.groupId)) throw Error(stale);
  }
  const members = new Map(draft.audience.map(m => [m.clientId,m]));
  const initial = new Map(original.map(a => [a.clientId,a.groupId]));
  const byGroup = new Map(plan.groups.map(g => [g.id,g]));
  const counts = new Map<string,number>();
  const labels = new Map(plan.groups.map(g => [g.id, g.cheque ? 'Cheque de USD 4 desde USD 15 en producto VIVO'
    : g.menuOffer ? (g.menuOffer.arm==='A' ? 'Doble al precio de sencilla del mismo sabor' : 'Papas y Coca-Cola bombita de 355 ml')
    : g.coupon
    ? 'Cupón de hasta $' + g.coupon.capUsd.toFixed(2)
    : g.benefits.map(b => {
        const name = names.get(b.productId);
        if (!name?.trim()) throw Error('Hay productos sin validar en el catálogo.');
        return b.quantity + ' × ' + name;
      }).join(' + ')]));
  const message = (group: Group, clientName: string, advisorName: string) =>
    renderPlayMessage(group.message, {clientName, advisorName, benefitLabel: labels.get(group.id) ?? '',
      validityLabel: definition.endsOn});
  const work = assignments.flatMap(a => {
    const group = byGroup.get(a.groupId);
    const person = members.get(a.clientId);
    if (!group || !person?.advisorId) throw Error(stale);
    counts.set(group.id, (counts.get(group.id) ?? 0) + 1);
    if (group.kind === 'control') return [];
    const contact = group.kind === 'contact';
    return [{
      clientId:a.clientId, advisor:person.advisorId, brand:definition.brand, channel:'whatsapp' as const,
      step:contact ? 'contact' as const : 'launched' as const, contactOnly:contact,
      message:message(group,firstName(person.clientName),firstName(person.advisorName)),
      offer:contact ? null : {benefits:group.benefits,coupon:group.coupon ?? null},
    }];
  });
  const groups = plan.groups.map(g => {
    const count = counts.get(g.id) ?? 0;
    if (!Object.hasOwn(check.counts,g.id) || check.counts[g.id] !== count) throw Error(stale);
    return { name:g.name, kind:g.kind, count, example:g.kind==='control' ? '' : message(g,'Ana','Luis') };
  });
  const summary: ReviewSummary = {brand:definition.brand,version:draft.version,total:initial.size,actions:work.length,groups};
  // Neither assignments nor personalized messages may leave the server in the review response.
  return { summary, work };
}
