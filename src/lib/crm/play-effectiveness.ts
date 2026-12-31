export const horizons = [30,60,90,180] as const;
export type EffectivenessTarget = {play:number} | {draft:string;version:number};
export type EffectivenessWindow = {
  days:number; mature:boolean; buyers:number|null; orders:number|null;
  managed:number|null; redeemed:number|null; repeatBuyers:number|null;
};
export type EffectivenessGroup = {
  id:string; label:string; kind:'control'|'contact'|'benefit'; assigned:number; windows:EffectivenessWindow[];
};
export type Effectiveness = {
  brand:'vivo'|'muerdeme'; start:string; asOf:string; groups:EffectivenessGroup[];
};
const record = (x:unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const date = (x:unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x;
const count = (x:unknown): x is number => typeof x==='number' && Number.isSafeInteger(x) && x>=0;
const nullable = (x:unknown, max:number): x is number|null => x===null || (count(x) && x<=max);

// Explicit projection: only per-group aggregates may cross into the client.
export function decodeEffectiveness(raw: unknown): Effectiveness|null {
  if (!record(raw) || !date(raw.start) || !date(raw.asOf) ||
      (raw.brand!=='vivo' && raw.brand!=='muerdeme') || !Array.isArray(raw.groups) || !raw.groups.length) return null;
  const groups:EffectivenessGroup[] = [];
  const ids = new Set<string>();
  for (const row of raw.groups) {
    if (!record(row)) return null;
    const {id,label,kind,assigned} = row;
    if (typeof id!=='string' || !id || ids.has(id) || typeof label!=='string' || !label.trim() ||
        !['control','contact','benefit'].includes(String(kind)) || typeof kind!=='string' || !count(assigned)
        || !Array.isArray(row.windows) || row.windows.length!==horizons.length) return null;
    ids.add(id);
    const windows:EffectivenessWindow[] = [];
    for (const days of horizons) {
      const win = row.windows.find((w:unknown)=>record(w) && w.days===days);
      if (!record(win)) return null;
      const {mature,buyers,orders,managed,redeemed,repeatBuyers} = win;
      if (typeof mature!=='boolean' || mature !== (Date.parse(raw.asOf)-Date.parse(raw.start)>=days*86400000)
          || !nullable(buyers,assigned) || !nullable(managed,assigned) || !nullable(redeemed,assigned)
          || !(orders===null || count(orders)) || (orders!==null && buyers!==null && (orders<buyers || (!buyers && orders>0)))) return null;
      if (!nullable(repeatBuyers,assigned) || (buyers===null)!==(repeatBuyers===null) ||
          (buyers===null)!==(orders===null) || (buyers!==null && repeatBuyers!==null && orders!==null &&
          (repeatBuyers>buyers || repeatBuyers>orders-buyers || (repeatBuyers===0 && orders>buyers)))) return null;
      windows.push({days,mature,buyers,orders,managed,redeemed,repeatBuyers});
    }
    groups.push({id,label,kind:kind as EffectivenessGroup['kind'],assigned,windows});
  }
  return {brand:raw.brand,start:raw.start,asOf:raw.asOf,groups};
}

export function compareGroups(data:Effectiveness, days:number) {
  const groups=data.groups.map(group=>{
    const window=group.windows.find(w=>w.days===days)!;
    const rate = window.buyers===null || !group.assigned ? null : window.buyers/group.assigned*100;
    return {...group,window,rate};
  });
  const controls = groups.filter(g=>g.kind==='control' && g.assigned);
  const base = controls.length===1 ? controls[0].rate : null;
  return groups.map(g=>({...g,delta:!g.window.mature || base===null || g.kind==='control' || g.rate===null ? null : g.rate-base}));
}
