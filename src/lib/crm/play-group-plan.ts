import type { PlayBenefitInput, SavePlayDraftInput } from '@/app/app/master/plays/actions';
import type { Candidate, Mode, Assignment, Swap } from './play-group-distribution';
import { distribute, applySwaps } from './play-group-distribution.ts';
import { COUPON_FAMILIES } from './coupon.ts';

export type Brand = 'vivo' | 'muerdeme';
export type MenuOffer = { arm:'A'|'B'; weekStartsOn:string; burgers:{entryId:string; productId:number; revision:number}[] };
export type GroupMember = Candidate & { clientName: string; advisorName: string };
export type Group = {
  id: string; name: string; kind: 'control'|'contact'|'benefit'; value: number;
  message: string; benefits: PlayBenefitInput[]; coupon?: SavePlayDraftInput['coupon']; offerNote?: string;
  menuOffer?:MenuOffer;
  cheque?:{version:1; kind:'new_client'|'reconnect';valueCents:400;minimumCents:1500};
};
export type GroupPlan = { mode: Mode; groups: Group[]; swaps: Swap[] };
export type GroupDraft = {
  id: string; version: number; seed: string;
  definition: SavePlayDraftInput & { brand: Brand; filters: Record<string, unknown> };
  audience: GroupMember[]; excluded: number[]; plan: GroupPlan | null;
  original: Assignment[]; assignments: Assignment[];
};
export type GroupHeader = Pick<GroupDraft, 'id'|'version'> & {name: string};
export type Revision = Pick<GroupDraft, 'id'|'version'>;

export function catalogMatches(brand: Brand, tag?: string | null, inventoryGroup?: string | null) {
  const vivo = !tag || tag === 'vivo';
  return brand === 'vivo' ? vivo : tag === 'muerdeme' || (vivo && inventoryGroup === 'beverages');
}

export function planProducts(plan: GroupPlan, brand: Brand) {
  const ids = new Set<number>(), names = new Set<string>();
  let controls = 0;
  if (!Array.isArray(plan.groups) || !plan.groups.length || !Array.isArray(plan.swaps)
    || !['count','percent'].includes(plan.mode)) throw Error('Revisa la distribución.');
  for (const g of plan.groups) {
    const name = g.name.trim().toLocaleLowerCase('es');
    if (!name || name.length > 80 || names.has(name)) throw Error('Cada grupo necesita un nombre distinto de hasta 80 caracteres.');
    names.add(name);
    if (!['control','contact','benefit'].includes(g.kind) || !Array.isArray(g.benefits)
      || typeof g.message !== 'string' || typeof g.id !== 'string' || !g.id.trim() || g.id.length > 100)
      throw Error('Revisa la modalidad de cada grupo.');
    if (g.kind === 'control') {
      if (++controls > 1 || g.message.trim()) throw Error('Solo puede haber un control y debe quedar sin mensaje.');
    } else if (!g.message.trim() || g.message.length > 6000) throw Error('Completa el mensaje de cada grupo de contacto o beneficio.');
    if (g.kind !== 'benefit') {
      if (g.benefits.length || g.coupon || g.offerNote || g.menuOffer || g.cheque) throw Error('Quita los beneficios del control o saludo.');
      if (/\{beneficio\}|\[beneficio\]/i.test(g.message)) throw Error('Quita la variable de beneficio del saludo.');
      continue;
    }
    if (g.offerNote != null && (typeof g.offerNote !== 'string' || g.offerNote.length > 500))
      throw Error('Las condiciones del grupo admiten hasta 500 caracteres.');
    if (g.menuOffer || g.cheque) {
      if (g.coupon || g.benefits.length || (g.menuOffer && g.cheque)) throw Error('Revisa la combinación de beneficios.');
      if (g.menuOffer) {
        const {arm,weekStartsOn} = g.menuOffer;
        const day = new Date(weekStartsOn+'T12:00:00Z');
        if (brand !== 'muerdeme' || !['A','B'].includes(arm) || day.getUTCDay() !== 4 ||
          day.toISOString().slice(0,10) !== weekStartsOn ||
          !/^2027-01-(07|14|21|28)$/.test(weekStartsOn)) throw Error('Indica el jueves del piloto de enero de Muérdeme.');
      } else if (brand !== 'vivo' || g.cheque?.version !== 1 || !['new_client','reconnect'].includes(g.cheque.kind)
        || g.cheque.minimumCents !== 1500 || g.cheque.valueCents !== 400) throw Error('Revisa el cheque y su compra objetivo.');
      continue;
    }
    const c = g.coupon;
    if (c) {
      if (brand !== 'vivo' || g.benefits.length || !Number.isFinite(c.capUsd) || c.capUsd <= 0 || c.capUsd > 1000
        || !c.families?.length || c.families.some(f => !COUPON_FAMILIES.includes(f))
        || (c.costsReviewed && c.advisorContributionUsd == null)
        || (c.advisorContributionUsd != null && (!Number.isFinite(c.advisorContributionUsd)
            || c.advisorContributionUsd < 0 || c.advisorContributionUsd > c.capUsd))) throw Error('Revisa el cupón VIVO y sus aportes.');
      continue;
    }
    if (!g.benefits.length || g.benefits.length > 8 || new Set(g.benefits.map(b => b.productId)).size !== g.benefits.length)
      throw Error('Selecciona de uno a ocho productos distintos por beneficio.');
    for (const b of g.benefits) {
      if (!Number.isSafeInteger(b.quantity) || b.quantity <= 0 || !Number.isSafeInteger(b.productId) || b.productId <= 0
        || !Array.isArray(b.upgradeProductIds) || b.upgradeProductIds.length
        || [b.unitBenefitValueUsd,b.unitCompanyCostUsd,b.unitAdvisorCostUsd].some(n => !Number.isFinite(n) || n < 0)
        || Math.round(b.unitBenefitValueUsd*100) !== Math.round(b.unitCompanyCostUsd*100)+Math.round(b.unitAdvisorCostUsd*100))
        throw Error('Revisa cantidades y aportes del beneficio.');
      ids.add(b.productId);
    }
  }
  return [...ids];
}

// Only the saved cut supplies membership, advisor, stratum and seed.
export function prepareDistribution(draft: GroupDraft, excluded: number[], plan: GroupPlan | null) {
  const removed = new Set(excluded);
  const included = draft.audience.filter(m => !removed.has(m.clientId));
  const known = new Set([...draft.excluded, ...draft.audience.map(m => m.clientId)]);
  if (removed.size !== excluded.length || excluded.some(id => !known.has(id)))
    throw Error('Las exclusiones no corresponden a esta lista.');
  if (!plan) return { original: [], assignments: [], products: [] };
  const products = planProducts(plan, draft.definition.brand);
  for (const g of plan.groups) {
    if (g.cheque && g.cheque.kind !== draft.definition.kind) throw Error('El cheque debe corresponder a NC o LC según la definición guardada.');
    if (g.menuOffer) {
      const thursday = g.menuOffer.weekStartsOn;
      const sunday = new Date(Date.parse(thursday+'T12:00:00Z') + 3*86400000).toISOString().slice(0,10);
      if (thursday < draft.definition.startsOn || sunday > draft.definition.endsOn ||
          plan.groups.some(x=>x.menuOffer && x.menuOffer.weekStartsOn !== thursday))
        throw Error('La tanda completa de jueves a domingo debe quedar dentro de la vigencia y coincidir en ambos grupos.');
    }
    if ((g.menuOffer || g.cheque) && draft.definition.recurrenceMode === 'daily') throw Error('La oferta de primera compra o recuperación requiere un único uso.');
  }
  if (!included.length) throw Error('No hay clientes para repartir.');
  const original = distribute(included, plan.mode, plan.groups, draft.seed);
  return { original, assignments: applySwaps(original, plan.swaps), products };
}
