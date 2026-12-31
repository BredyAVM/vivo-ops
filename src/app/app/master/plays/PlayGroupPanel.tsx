'use client';

import { useRef, useState } from 'react';
import { asPercentages, quotas, distribute, reviewSwaps, type Mode, type Assignment } from '@/lib/crm/play-group-distribution';
import { renderPlayMessage } from '@/lib/crm/play-message';

import { COUPON_FAMILIES } from '@/lib/crm/coupon';
import { planProducts, type GroupMember, type GroupPlan, type Group } from '@/lib/crm/play-group-plan';
import type { PlayBenefit } from './MasterPlaysClient';

type Props = {
  audience: GroupMember[];
  seed: string;
  initialPlan: GroupPlan | null;
  products: PlayBenefit[];
  busy: boolean;
  brand?: 'vivo' | 'muerdeme';
  reviewKind?: string;
  messageTemplate?: string;
  onSave: (plan: GroupPlan) => Promise<void>;
};

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFFF00]';
const field = `min-h-11 w-full min-w-0 rounded-xl border border-[#3A3A45] bg-[#0B0B0D] px-3 py-2 text-base text-[#F5F5F7] sm:text-sm ${focus}`;
const button = `min-h-11 rounded-xl border border-[#484855] bg-[#17171E] px-3 text-xs font-semibold hover:border-[#FFFF00]/60 disabled:opacity-50 ${focus}`;
const primary = `min-h-11 rounded-xl bg-[#FFFF00] px-4 text-sm font-semibold text-black disabled:opacity-50 ${focus}`;
const format = (n: number) => n.toLocaleString('es-VE', { maximumFractionDigits: 2 });
const people = (n: number) => `${format(n)} ${n === 1 ? 'persona' : 'personas'}`;

function readValue(input: string, mode: Mode) {
  const valid = mode === 'count' ? /^\d+$/ : /^\d+(?:[.,]\d{1,2})?$/;
  if (!valid.test(input.trim())) return NaN;
  const value = Number(input.trim().replace(',', '.'));
  return Number.isSafeInteger(Math.round(value * 100)) ? value : NaN;
}

const money = (value: number) => Number.isFinite(value) ? '$' + value.toFixed(2) : '—';
const inputNumber = (value: number) => Number.isFinite(value) ? value : '';

function OfferFields({ group, products, brand, update, reviewKind }: Pick<Props, 'products' | 'brand' | 'reviewKind'> & {
  group: Group;
  update: (changes: Partial<Group>) => void;
}) {
  const { coupon, benefits } = group;
  const change = (index: number, patch: Partial<Group['benefits'][number]>) =>
    update({ benefits: benefits.map((b, i) => i === index ? { ...b, ...patch } : b) });
  const advisor = coupon?.advisorContributionUsd;
  return <div className="min-w-0 space-y-3 rounded-xl border border-[#554912] bg-[#171506] p-3 text-[#FFF18B]">
    {(brand === 'vivo' || reviewKind || group.menuOffer) && <label className="block">Tipo de beneficio
      <select className={field} value={group.menuOffer?.arm ?? (group.cheque ? 'cheque' : coupon ? 'coupon' : 'products')} onChange={e => update({
        benefits: [],
        menuOffer: e.target.value==='A'||e.target.value==='B' ? {arm:e.target.value,weekStartsOn:'',burgers:[]} : undefined,
        cheque: e.target.value==='cheque' && (reviewKind==='new_client'||reviewKind==='reconnect')
          ? {version:1,kind:reviewKind,valueCents:400,minimumCents:1500} : undefined,
        coupon: e.target.value === 'coupon' ? {
          capUsd: NaN, advisorContributionUsd: null, families: [...COUPON_FAMILIES], autoIncludeNewProducts: false, costsReviewed: false,
        } : null,
      })}>
        <option value="products">Productos</option>
        {brand==='vivo' && <option value="coupon">Cupón VIVO</option>}
        {brand==='vivo' && (group.cheque||reviewKind==='new_client'||reviewKind==='reconnect') &&
          <option value="cheque">Cheque de USD 4 desde USD 15 · en revisión</option>}
        {brand==='muerdeme' && <>
          <option value="A">Doble al precio de sencilla · en revisión</option>
          <option value="B">Papas y Coca-Cola bombita de 355 ml · en revisión</option>
        </>}
      </select>
    </label>}
    {group.menuOffer ? <>
      <label className="block">Jueves de la semana de canje
        <input type="date" className={field} value={group.menuOffer.weekStartsOn}
          onChange={e=>update({menuOffer:{...group.menuOffer!,weekStartsOn:e.target.value}})}/>
      </label>
      <p>Primera compra de jueves a domingo, de 17 a 21 h. Al guardar se verifican las cuatro hamburguesas en el menú. Solo borrador, sin canje.</p>
    </> : group.cheque ? <p>{group.cheque.kind==='new_client'?'Segunda compra en 14 días':'Primera compra de recuperación'} · USD 4 desde USD 15 en producto VIVO. Solo borrador, sin canje.</p> : coupon ? <>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>Límite compartido USD
          <input className={field} type="number" min="0.01" max="1000" step="0.01" inputMode="decimal" value={inputNumber(coupon.capUsd)}
            onChange={e => update({ coupon: { ...coupon, capUsd: e.target.valueAsNumber, costsReviewed: false } })} />
        </label>
        <label>Aporte máximo del asesor USD
          <input className={field} type="number" min="0" max={inputNumber(coupon.capUsd)} step="0.01" inputMode="decimal" value={advisor ?? ''}
            onChange={e => update({ coupon: { ...coupon, advisorContributionUsd: e.target.value === '' ? null : e.target.valueAsNumber, costsReviewed: false } })} />
        </label>
      </div>
      <p>Empresa · {advisor == null ? 'Pendiente' : money(coupon.capUsd - advisor)} · Aportes proporcionales al uso.</p>
      <div className="flex flex-wrap gap-x-4">{COUPON_FAMILIES.map(family => {
        const list = coupon.families ?? COUPON_FAMILIES;
        return <label key={family} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={list.includes(family)} onChange={e => update({ coupon: {
            ...coupon, families: e.target.checked ? [...list, family] : list.filter(f => f !== family), costsReviewed: false,
          } })} />{family === 'beverages' ? 'Bebidas' : 'Delivery'}
        </label>;
      })}</div>
    </> : <>
      {benefits.map((b, index) => <div key={index} className="space-y-2 border-b border-[#554912] pb-3">
        <label className="block">Producto {index + 1}
          <select className={field} value={b.productId} onChange={e => {
            const p = products.find(item => item.id === Number(e.target.value));
            if (p) change(index, {
              productId: p.id, unitBenefitValueUsd: p.referenceValueUsd, unitAdvisorCostUsd: p.referenceAdvisorCostUsd,
              unitCompanyCostUsd: p.referenceCompanyCostUsd, upgradeProductIds: [],
            });
          }}>
            {!products.some(p => p.id === b.productId) && <option value={b.productId} disabled>{b.productId ? 'Producto no disponible' : 'Elige un producto'}</option>}
            {products.map(p => <option key={p.id} value={p.id} disabled={benefits.some((other, i) => i !== index && other.productId === p.id)}>
              {p.name}{p.sku ? ' · ' + p.sku : ''}
            </option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <label>Cantidad<input className={field} type="number" min="1" inputMode="numeric" value={inputNumber(b.quantity)}
            onChange={e => change(index, { quantity: e.target.valueAsNumber })} /></label>
          <label>Valor unitario USD<input className={field} type="number" min="0" step="0.01" inputMode="decimal" value={inputNumber(b.unitBenefitValueUsd)}
            onChange={e => change(index, { unitBenefitValueUsd: e.target.valueAsNumber, unitCompanyCostUsd: Number((e.target.valueAsNumber - b.unitAdvisorCostUsd).toFixed(2)) })} /></label>
          <label>Asesor USD<input className={field} type="number" min="0" step="0.01" inputMode="decimal" value={inputNumber(b.unitAdvisorCostUsd)}
            onChange={e => change(index, { unitAdvisorCostUsd: e.target.valueAsNumber, unitCompanyCostUsd: Number((b.unitBenefitValueUsd - e.target.valueAsNumber).toFixed(2)) })} /></label>
          <span>Empresa USD<output className="block py-3 tabular-nums">{money(b.unitCompanyCostUsd)}</output></span>
        </div>
        <button className={button} type="button" onClick={() => update({ benefits: benefits.filter((_, i) => i !== index) })}>Quitar producto {index + 1}</button>
      </div>)}
      <button type="button" className={button} disabled={benefits.length >= Math.min(8, products.length)} onClick={() => update({ benefits: [...benefits, {
        productId: 0, quantity: 1, unitBenefitValueUsd: 0, unitAdvisorCostUsd: 0, unitCompanyCostUsd: 0, upgradeProductIds: [],
      }] })}>Agregar producto</button>
      {!products.length && <p>Sin productos disponibles para esta marca.</p>}
    </>}
  </div>;
}

function GroupReview({ audience, plan, original, onSwap, onChoosing }: {
  audience: GroupMember[];
  plan: GroupPlan;
  original: Assignment[];
  onSwap: (swaps: GroupPlan['swaps']) => void;
  onChoosing: (active: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const [right, setRight] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const { groups, swaps } = plan;
  const { assignments, audit } = reviewSwaps(original, swaps);
  const groupNames = new Map(groups.map(g => [g.id, g.name]));
  const members = new Map(audience.map(m => [m.clientId, m]));
  const before = new Map(original.map(a => [a.clientId, a.groupId]));
  const after = new Map(assignments.map(a => [a.clientId, a.groupId]));
  const breakdown = new Map<string, { advisor: string; segment: string; totals: Map<string, number> }>();
  for (const member of audience) {
    const key = JSON.stringify([member.advisorId, member.segment]);
    const totals = breakdown.get(key)?.totals ?? new Map<string, number>();
    const id = after.get(member.clientId)!;
    totals.set(id, (totals.get(id) ?? 0) + 1);
    breakdown.set(key, { advisor: member.advisorName, segment: member.segment, totals });
  }
  const matches = audience.filter(m => (!filter || after.get(m.clientId) === filter)
    && (m.clientName + ' ' + m.advisorName + ' ' + m.clientId).toLowerCase().includes(search.trim().toLowerCase()));
  const name = (id: number) => (members.get(id)?.clientName || 'Cliente') + ' · #' + id;
  const start = page * 20;
  function reset() {
    setLeft(null);
    setRight(null);
    setReason('');
    onChoosing(false);
  }
  return <div className="min-w-0 space-y-3">
    <h4 className="text-sm font-semibold">Revisar distribución · {people(audience.length)}</h4>
    <div tabIndex={0} role="region" aria-label="Totales por asesor y segmento" className={'overflow-x-auto ' + focus}>
      <table className="w-full text-left text-xs">
        <thead><tr><th scope="col" className="p-2">Asesor · segmento</th>{groups.map(g =>
          <th scope="col" key={g.id} className="min-w-24 max-w-40 break-words p-2 text-right">{g.name}</th>)}</tr></thead>
        <tbody>{Array.from(breakdown, ([key, row]) => <tr key={key} className="border-t border-[#353540]">
          <th scope="row" className="p-2 font-normal">{row.advisor} · {row.segment}</th>
          {groups.map(g => <td key={g.id} className="p-2 text-right tabular-nums">{row.totals.get(g.id) ?? 0}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <details>
      <summary className={'cursor-pointer py-2 text-cyan-200 ' + focus}>Intercambios justificados · {audit.length}</summary>
      <ol className="list-decimal space-y-2 pl-5">{audit.map((s, i) => <li key={i} className="break-words">
        {name(s.left)} ({groupNames.get(s.leftBefore)}) ↔ {name(s.right)} ({groupNames.get(s.rightBefore)}) · {s.reason}
      </li>)}</ol>
    </details>
    <div className="grid gap-2 sm:grid-cols-2">
      <label>Buscar cliente o asesor<input className={field} type="search" autoComplete="off" value={search}
        onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
      <label>Filtrar por grupo<select className={field} value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
        <option value="">Todos los grupos</option>
        {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
      </select></label>
    </div>
    {left !== null && <div className="space-y-2 rounded-xl border border-cyan-400/30 p-3">
      <p role="status" className="break-words">Intercambiar {name(left)} ({groupNames.get(after.get(left)!)}) con {right == null
        ? 'otra persona de un grupo distinto.' : name(right) + ' (' + groupNames.get(after.get(right)!) + ')'}</p>
      {right !== null && <>
        {(members.get(left)?.advisorId !== members.get(right)?.advisorId || members.get(left)?.segment !== members.get(right)?.segment)
          && <p className="text-amber-200">Cambiará el equilibrio por asesor o segmento.</p>}
        <label className="block">Motivo del intercambio<input className={field} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <button type="button" className={button} disabled={!reason.trim()} onClick={() => {
          onSwap([...swaps, { left, right, reason: reason.trim() }]);
          reset();
          setPage(0);
        }}>Aplicar intercambio</button>{' '}
      </>}
      <button type="button" className={button} onClick={reset}>Cancelar intercambio</button>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status">{matches.length ? (start + 1) + '–' + Math.min(start + 20, matches.length) + ' de ' + matches.length : 'Sin coincidencias'}</span>
      {matches.length > 20 && <div className="flex gap-1">
        <button type="button" className={button} disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
        <button type="button" className={button} disabled={start + 20 >= matches.length} onClick={() => setPage(page + 1)}>Siguiente</button>
      </div>}
    </div>
    <ul>{matches.slice(start, start + 20).map(m => {
      const id = m.clientId;
      return <li className="flex flex-wrap items-center justify-between gap-2 border-t border-[#343440] py-2" key={id}>
        <div className="min-w-0 flex-1 break-words">
          <strong>{name(id)}</strong> · {m.advisorName}
          <p className="text-cyan-200">{before.get(id) !== after.get(id) && <>Original · {groupNames.get(before.get(id)!)} → </>}{groupNames.get(after.get(id)!)}</p>
        </div>
        {groups.length > 1 && <button type="button" className={button} aria-label={'Intercambiar ' + name(id)}
          disabled={left !== null && (after.get(left) === after.get(id) || right !== null)}
          onClick={() => { if (left === null) { setLeft(id); onChoosing(true); } else setRight(id); }}>
          {left === id || right === id ? 'Elegido' : left === null ? 'Intercambiar' : 'Elegir'}
        </button>}
      </li>;
    })}</ul>
  </div>;
}

type EditGroup = Omit<Group, 'value'> & { raw: string };

function makeGroup(groups: EditGroup[], value: number): EditGroup {
  let n = groups.length + 1;
  while (groups.some(g => g.id === 'g' + n || g.name === 'Grupo ' + n)) n++;
  return { id: 'g' + n, name: 'Grupo ' + n, kind: 'contact', raw: String(value), message: '', benefits: [] };
}

function quotaSummary(total: number, mode: Mode, groups: Group[]) {
  const scale = mode === 'count' ? 1 : 100;
  const target = mode === 'count' ? total : 100;
  const rest = groups.reduce((remaining, g) => remaining - Math.round(g.value * scale), target * scale) / scale;
  try {
    const counts = quotas(total, mode, groups);
    const percentages = mode === 'percent' ? groups.map(g => g.value) : asPercentages(groups);
    return { counts, percentages, rest, status: 'Lista completa · ' + people(total) + ' · 100 %' };
  } catch (error) {
    const count = mode === 'count' ? Math.abs(rest) : Math.round(total * Math.abs(rest) / 100);
    const status = Number.isFinite(rest) && rest !== 0
      ? (rest > 0 ? 'Por asignar' : 'Exceso') + ' · ' + (mode === 'percent' ? format(Math.abs(rest)) + ' % · ≈ ' : '') + people(count)
      : error instanceof Error ? error.message : 'Revisa la distribución.';
    return { counts: null, percentages: null, rest, status };
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'No se pudo completar la acción. Revisa la conexión y vuelve a intentarlo.';
}

export default function PlayGroupPanel({
  audience, initialPlan, seed, products, busy, brand, messageTemplate, onSave, reviewKind,
}: Props) {
  const total = audience.length;
  const [mode, setMode] = useState<Mode>(initialPlan?.mode ?? 'percent');
  const [rows, setRows] = useState<EditGroup[]>(() => initialPlan?.groups.map(({ value, ...g }) =>
    ({ ...g, raw: String(value) })) ?? [makeGroup([], 100)]);
  const [swaps, setSwaps] = useState<GroupPlan['swaps']>(initialPlan?.swaps ?? []);
  const [review, setReview] = useState<Assignment[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const plan: GroupPlan = { mode, swaps, groups: rows.map(({ raw, ...g }) => ({ ...g, value: readValue(raw, mode) })) };
  const { counts, percentages, rest, status } = quotaSummary(total, mode, plan.groups);
  const fixed = swaps.length > 0;
  const remaining = Number.isFinite(rest) ? Math.max(0, rest) : 0;
  const observation = rows.every((g, i) => g.kind === 'control' || counts?.[i] === 0);
  const unit = mode === 'count' ? 'Personas' : 'Porcentaje del grupo';

  function edit(next: EditGroup[]) {
    setRows(next);
    setError('');
    setSaved(false);
  }
  function convert(next: Mode) {
    if (!counts || !percentages || next === mode) return;
    const values = next === 'count' ? counts : percentages;
    const updated = rows.map((g, i) => ({ ...g, raw: String(values[i]) }));
    const converted = quotas(total, next, updated.map((g, i) => ({ id: g.id, value: values[i] })));
    if (converted.some((v, i) => v !== counts[i])) {
      setError('Dos decimales cambiarían las cantidades. Conserva el reparto en personas.');
      return;
    }
    setMode(next);
    edit(updated);
  }
  function preview() {
    try {
      const ids = planProducts(plan, brand ?? 'muerdeme');
      if (ids.some(id => !products.some(p => p.id === id))) throw Error('Revisa los productos disponibles para la marca.');
      if (rows.some(g => g.kind === 'contact' && /\{beneficio\}|\[beneficio\]/i.test(g.message))) {
        throw Error('Quita la variable de beneficio en los mensajes de solo contacto.');
      }
      const original = distribute(audience, mode, plan.groups, seed);
      reviewSwaps(original, swaps);
      setReview(original);
      setError('');
      heading.current?.focus();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  async function save() {
    if (pending.current || busy || !review || choosing) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await onSave(plan);
      setSaved(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  if (!total) return <p role="status" className="text-sm text-amber-200">Revisa las exclusiones. No quedan personas para distribuir.</p>;
  return <section className="min-w-0 space-y-3 rounded-2xl border border-[#343443] bg-[#121218] p-3 text-xs text-[#F5F5F7] sm:p-4"
    aria-label="Distribución de clientes" aria-busy={busy || saving}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">{review ? 'Revisión de grupos' : 'Distribuir en grupos'}</h3>
      <span className="rounded-full border border-cyan-400/30 px-3 py-1 text-cyan-100">Borrador privado · {people(total)}</span>
    </div>
    <p className="leading-relaxed text-[#CACAD3]">Se usa la lista después de las exclusiones. Guardar conserva el reparto para Administración sin compartir, enviar mensajes ni activar beneficios.</p>
    <fieldset disabled={busy || saving} className="min-w-0 space-y-3">
      {!review && <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="flex flex-wrap gap-x-4" disabled={fixed || !counts}>
          <legend className="font-semibold">Repartir por</legend>
          {(['percent', 'count'] as const).map(option => <label key={option} className="flex min-h-11 items-center gap-2">
            <input type="radio" name="group-size-mode" className="size-4 accent-[#FFFF00]" checked={mode === option}
              onChange={() => convert(option)} />{option === 'percent' ? 'Porcentaje' : 'Número de personas'}
          </label>)}
        </fieldset>
        <strong>{rows.length} {rows.length === 1 ? 'grupo' : 'grupos'}</strong>
      </div>}
      {fixed && !review && <p className="text-amber-200">Hay intercambios registrados. Se conservan los tamaños y las modalidades para mantener el historial.</p>}
      {rows.map((g, i) => {
        const update = (patch: Partial<EditGroup>) => edit(rows.map(row => row.id === g.id ? { ...row, ...patch } : row));
        const label = g.cheque ? 'Cheque de USD 4 desde USD 15 · en revisión' :
          g.menuOffer ? (g.menuOffer.arm==='A'?'Doble al precio de sencilla':'Papas y Coca-Cola bombita de 355 ml')+' · semana del '+g.menuOffer.weekStartsOn :
          g.coupon ? 'Cupón de hasta ' + money(g.coupon.capUsd) : g.benefits.map(b =>
          b.quantity + ' × ' + (products.find(p => p.id === b.productId)?.name ?? 'producto por elegir')).join(' + ');
        const available = readValue(g.raw, mode) + rest;
        const equivalent = counts && percentages ? people(counts[i]) + ' · ' + format(percentages[i]) + ' %' : '';
        if (review) return <div key={g.id} className="space-y-1 break-words rounded-xl border border-[#343440] p-3">
          <strong>{g.name} · {equivalent}</strong>
          <p className="text-cyan-100">{g.kind === 'control' ? 'Control · atención habitual' : g.kind === 'contact' ? 'Solo contacto' : label}</p>
          {g.offerNote && <p className="whitespace-pre-line text-amber-200">{g.offerNote}</p>}
          {g.message && <p className="whitespace-pre-line">{g.message}</p>}
        </div>;
        return <fieldset key={g.id} className="min-w-0 space-y-3 rounded-xl border border-[#343440] bg-[#0D0D11] p-3">
          <legend className="px-1 font-semibold text-[#FFFF80]">Grupo {i + 1}{equivalent && ' · ' + equivalent}</legend>
          <div className="grid min-w-0 gap-3 md:grid-cols-[1fr_1fr_minmax(7rem,0.6fr)]">
            <label>Nombre del grupo<input className={field} maxLength={80} value={g.name} onChange={e => update({ name: e.target.value })} /></label>
            <label>Modalidad
              <select className={field} disabled={fixed} value={g.kind} onChange={e => {
                const kind = e.target.value as Group['kind'];
                update({ kind, message: kind === 'control' ? '' : g.message, benefits: [], coupon: null, offerNote: '', cheque:undefined, menuOffer:undefined });
              }}>
                <option value="contact">Solo contacto</option>
                <option value="benefit">Contacto con beneficio</option>
                <option value="control" disabled={rows.some(row => row.kind === 'control' && row.id !== g.id)}>Control · atención habitual</option>
              </select>
            </label>
            <label>{unit}<input className={field} inputMode={mode === 'count' ? 'numeric' : 'decimal'} disabled={fixed}
              value={g.raw} aria-invalid={!Number.isFinite(readValue(g.raw, mode))} onChange={e => update({ raw: e.target.value })} /></label>
          </div>
          {g.kind === 'benefit' && <OfferFields group={plan.groups[i]} products={products} brand={brand} reviewKind={reviewKind} update={update} />}
          {g.kind === 'benefit' && <label className="block">Condiciones internas del grupo (opcional)
            <textarea className={field + ' min-h-16 resize-y'} value={g.offerNote ?? ''} maxLength={500}
              onChange={e => update({offerNote:e.target.value})} placeholder="Ej. Doble al precio de sencilla del mismo sabor" />
            <span className="text-zinc-400">Solo para revisión. Este texto no cambia precios ni autoriza canjes.</span>
          </label>}
          {g.kind === 'control' ? <p className="text-cyan-100">Atención habitual. Sin mensajes, tareas ni beneficios de esta Jugada.</p> : <>
            <label className="block">Mensaje del grupo
              <textarea className={field + ' min-h-24 resize-y'} maxLength={6000} value={g.message} placeholder="¡Hola, {nombre}!"
                onChange={e => update({ message: e.target.value })} />
            </label>
            <p className="text-cyan-200">{'{nombre} · {asesor} · {vigencia}'}{g.kind === 'benefit' && ' · {beneficio}'}</p>
            {messageTemplate && !g.message && <button type="button" className={button} onClick={() => update({ message: messageTemplate })}>Usar texto de la Jugada</button>}
            {g.message && <details>
              <summary className={'cursor-pointer py-2 ' + focus}>Ver mensaje de ejemplo</summary>
              <p className="whitespace-pre-line break-words text-[#CACAD3]">{renderPlayMessage(g.message, {
                clientName: 'Ana', advisorName: 'Luis', benefitLabel: label, validityLabel: 'fin de la vigencia',
              })}</p>
            </details>}
          </>}
          {!fixed && <div className="flex flex-wrap gap-2">
            {available >= 0 && rest !== 0 && <button type="button" className={button}
              onClick={() => update({ raw: String(Number(available.toFixed(2))) })}>Asignar el resto aquí</button>}
            {rows.length > 1 && <button type="button" className={button}
              onClick={() => edit(rows.filter(row => row.id !== g.id))}>Quitar grupo {i + 1}</button>}
          </div>}
        </fieldset>;
      })}
      {!review && !fixed && <button type="button" className={button} onClick={() => edit([...rows, makeGroup(rows, remaining)])}>+ Agregar grupo</button>}
      <p role="status" className={counts ? 'text-emerald-200' : 'text-amber-200'}>{status}</p>
      {counts?.includes(0) && <p className="text-amber-200">Hay grupos sin personas. Revisa el reparto y el redondeo.</p>}
      {counts && observation && <p className="text-cyan-200">Solo observación · 100 % control. La lista permanece privada.</p>}
      {review && <GroupReview audience={audience} plan={plan} original={review} onChoosing={setChoosing}
        onSwap={next => { setSwaps(next); setSaved(false); setError(''); }} />}
      {error && <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-red-200">{error}</p>}
      {saved && <p role="status" className="text-emerald-200">Distribución guardada en borrador.</p>}
      {review ? <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={choosing}
          onClick={() => { setReview(null); setError(''); heading.current?.focus(); }}>Editar grupos</button>
        <button type="button" disabled={choosing || saved} className={primary} onClick={save}>
          {saving ? 'Guardando…' : 'Guardar distribución'}
        </button>
      </div> : <button type="button" className={primary} disabled={!counts} onClick={preview}>Revisar reparto</button>}
    </fieldset>
  </section>;
}
