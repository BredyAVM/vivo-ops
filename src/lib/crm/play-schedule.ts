import type { Assignment } from './play-group-distribution';
import type { GroupDraft, GroupPlan } from './play-group-plan';

export type ScheduleDay = { day: string; max: number };
export type ScheduleLoad = ScheduleDay & { advisor: string; label: string; used: number; assigned: number };
const invalid = 'Revisa los días elegidos, el cupo de cada fecha y la vigencia de la Jugada.';
const changed = 'La distribución cambió. Vuelve a revisar la carga antes de confirmar.';
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function scheduleDays(input: ScheduleDay[], start:string, end:string, first:string, maximum:number) {
  if (!Array.isArray(input) || !input.length || input.length > 366) throw Error(invalid);
  let last = '';
  const days = input.map(row => {
    const { day, max } = row ?? {};
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        day < start || day > end || day <= last || !integer(max) || max < 1 || max > 500 ||
        !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) throw Error(invalid);
    last = day;
    return {day,max};
  });
  if (days[0].day !== first || Math.max(...days.map(d=>d.max)) !== maximum) throw Error(invalid);
  return days;
}

// Validate the whole preview against the saved distribution. Browser labels
// are never used as identifiers or forwarded to PostgreSQL.
export function scheduleLoad(raw: unknown, days: ScheduleDay[], audience: GroupDraft['audience'],
  plan: GroupPlan, assignments: Assignment[]): ScheduleLoad[] {
  const eligible = new Set(plan.groups.filter(g=>g.kind !== 'control').map(g=>g.id));
  const people = new Map(audience.map(p=>[p.clientId,p]));
  const owners = new Map<string,{label:string;left:number}>();
  for (const entry of assignments) {
    if (!eligible.has(entry.groupId)) continue;
    const person = people.get(entry.clientId);
    if (!person?.advisorId) throw Error(changed);
    const {advisorId,advisorName} = person;
    const prior = owners.get(advisorId);
    owners.set(advisorId,{label:advisorName?.trim() || 'Asesor',left:(prior?.left ?? 0)+1});
  }
  if (!Array.isArray(raw) || raw.length !== days.length * owners.size) throw Error(changed);
  const limits = new Map(days.map(d=>[d.day,d.max]));
  const seen = new Set<string>();
  const result = raw.map(row=>{
    const {day,advisor,used,max,assigned} = row ?? {};
    const owner = owners.get(advisor);
    const limit = limits.get(day);
    if (!owner || !limit || !integer(used) || !integer(max) || !integer(assigned) ||
        max > limit || assigned > Math.max(0,max-used) || seen.has(day+advisor)) throw Error(changed);
    seen.add(day+advisor);
    owner.left -= assigned;
    return {day,advisor,used,max,assigned,label:owner.label};
  });
  if ([...owners.values()].some(owner=>owner.left !== 0)) throw Error(changed);
  return result;
}
