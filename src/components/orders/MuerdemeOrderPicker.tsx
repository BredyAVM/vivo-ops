'use client';

import { useState } from 'react';
import ProductConfigurationDialog from './ProductConfigurationDialog';
import { loadMuerdemeTastingBalances, quoteMuerdemeOrderProduct } from '@/lib/brands/order-menu-actions';
import type { TastingBalance } from '@/lib/brands/tasting';
import { defaultMenuOrderSelection, menuUnit, quoteMenuOrder, type MenuOrderQuote, type MenuOrderSelection,
  type MenuUnitChoice, type OrderMenuGraph } from '@/lib/brands/order-menu';
import { burgerFriesOptions, selectBurgerFries } from '@/lib/brands/burger-fries-options';
import dynamic from 'next/dynamic';
const MuerdemePreparationPreview = dynamic(() => import('./MuerdemePreparationPreview'));

const field = 'min-h-11 min-w-0 w-full rounded-lg border border-[#393944] bg-[#111117] px-2 text-xs text-[#DEDEE6] md:min-h-8';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[#393944] px-3 text-xs text-[#DEDEE6] hover:border-[#FFFF00]/60 disabled:opacity-50 md:min-h-8';
const money = (amount: number) => `USD ${amount.toFixed(2).replace('.', ',')}`;

function UnitOptions({ unit, graph, onChange, compactFries = false }: { unit: MenuUnitChoice; graph: OrderMenuGraph; onChange: (next: MenuUnitChoice) => void; compactFries?: boolean }) {
  const entry = graph.entries.find(e => e.entryId === unit.entryId);
  const variant = entry?.document.variants.find(v => v.key === unit.variantKey);
  if (!entry || !variant) return <p role="alert">Presentación no disponible. Vuelve a seleccionarla.</p>;
  const burger = variant.burger;
  const friesRef = burger?.includedFries ?? (entry.document.kind === 'fries' ? unit : null);
  const fries = graph.entries.find(e => e.entryId === friesRef?.entryId);
  const upgrades = fries?.document.friesUpgrades.filter(u => u.fromKey === friesRef?.variantKey) ?? [];
  return <div className="min-w-0 space-y-2">
    {burger ? <>
      <fieldset className="min-w-0"><legend className="mb-1 text-[#BDBDC7]">Incluye · desmarca para retirar</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{burger.ingredients.map(ingredient => <label key={ingredient.key} className="flex min-h-9 items-center gap-2 break-words">
          <input type="checkbox" className="accent-[#FFFF00]" checked={!unit.removed.includes(ingredient.key)} disabled={!ingredient.removable}
            onChange={e => onChange({ ...unit, removed: e.target.checked ? unit.removed.filter(k => k !== ingredient.key) : [...unit.removed, ingredient.key] })} />
          {ingredient.label}{!ingredient.removable ? <span className="text-[#BDBDC7]">(incluido)</span> : null}
        </label>)}</div>
        {!burger.ingredients.length ? <p className="text-[#BDBDC7]">Sin retiros configurados.</p> : null}
      </fieldset>
      {burger.extras.length ? <fieldset className="min-w-0 space-y-1"><legend className="mb-1 text-[#BDBDC7]">Extras · USD</legend>
        {burger.extras.map(allowed => {
          const extra = graph.entries.find(e => e.entryId === allowed.entryId);
          const extraVariant = extra?.document.variants.find(v => v.key === allowed.variantKey);
          const selected = unit.extras.find(e => e.entryId === allowed.entryId && e.variantKey === allowed.variantKey);
          return <label key={`${allowed.entryId}:${allowed.variantKey}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)_68px] items-center gap-2">
            <span className="break-words">{extra?.document.name} · {extraVariant?.label} · {extraVariant?.priceUsd == null ? 'Precio pendiente' : money(extraVariant.priceUsd)}</span>
            <select aria-label={`Cantidad de ${extra?.document.name} · ${extraVariant?.label}`} className={field} disabled={extraVariant?.priceUsd == null || extra?.document.archived}
              value={selected?.quantity ?? 0} onChange={e => {
                const others = unit.extras.filter(x => x.entryId !== allowed.entryId || x.variantKey !== allowed.variantKey);
                onChange({ ...unit, extras: Number(e.target.value) ? [...others, { entryId: allowed.entryId, variantKey: allowed.variantKey, quantity: Number(e.target.value) }] : others });
              }}>{Array.from({ length: allowed.maxQty + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>;
        })}
      </fieldset> : null}
    </> : null}
    {friesRef && fries && !(compactFries && !upgrades.length) ? <label className="grid gap-1 text-[#BDBDC7]">{burger ? `Papas incluidas · ${burger.includedFries?.quantity} porción(es)` : 'Tamaño de papas'}
      <select className={field} value={unit.friesUpgrade ?? ''} onChange={e => onChange({ ...unit, friesUpgrade: e.target.value || null })}>
        <option value="">{fries.document.variants.find(v => v.key === friesRef.variantKey)?.label} · incluido</option>
        {upgrades.map(u => <option key={u.toKey} value={u.toKey}>{fries.document.variants.find(v => v.key === u.toKey)?.label} · +{money(u.supplementUsd * (burger?.includedFries?.quantity ?? 1))}</option>)}
      </select></label> : null}
  </div>;
}

export function MuerdemeProductConfigurator({ graph, initial, previousQuote, onCancel, onConfirm, validateQuote = quoteMuerdemeOrderProduct }: {
  graph: OrderMenuGraph; initial: MenuOrderSelection; onCancel: () => void; onConfirm: (quote: MenuOrderQuote) => void;
  previousQuote?: MenuOrderQuote;
  validateQuote?: typeof quoteMuerdemeOrderProduct;
}) {
  const [selection, setSelection] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [balances, setBalances] = useState<TastingBalance[] | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [tastingAdvisor, setTastingAdvisor] = useState(initial.tastingAdvisorId ?? '');
  const balance = balances?.find(row => row.advisorId === tastingAdvisor);
  const root = graph.entries.find(e => e.entryId === selection.entryId)!;
  const friesOptions = burgerFriesOptions(root.document);
  const friesOption = friesOptions?.find(o => o.plain.key === selection.variantKey || o.withFries.key === selection.variantKey);
  const hasFries = friesOption?.withFries.key === selection.variantKey;
  const sideRef = friesOption?.withFries.burger?.includedFries;
  const sideEntry = graph.entries.find(e => e.entryId === sideRef?.entryId);
  const sideLabel = sideEntry?.document.variants.find(v => v.key === sideRef?.variantKey)?.label;
  let quote: MenuOrderQuote | null = null, issue = '';
  try { quote = quoteMenuOrder(graph, selection); } catch (err) { issue = err instanceof Error ? err.message : 'Revisa las opciones.'; }
  return <ProductConfigurationDialog title={root.document.name} onClose={onCancel} busy={busy}>
  <section className="min-w-0 space-y-4 text-sm">
    {!graph.salesEnabled ? <p className="text-xs text-amber-200">En preparación: puedes revisar la configuración. Las ventas de Muérdeme todavía no están habilitadas.</p> : null}
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm text-[#AAB2C5]">Precio de esta configuración</span>
      <span className="font-medium text-[#FFFF00]" aria-live="polite">{quote ? money(quote.unitUsd) : 'Revisar opciones'}</span></div>
    {root.document.kind === 'burger' && friesOption ? <div className="rounded-xl border border-[#393944] p-3 text-xs">
      <button type="button" className={button} disabled={busy || balanceBusy} onClick={async () => {
        setBalanceBusy(true); setError('');
        try { const rows = await loadMuerdemeTastingBalances(); setBalances(rows);
          if (!tastingAdvisor && rows.length === 1) setTastingAdvisor(rows[0].advisorId);
        } catch (err) { setError(err instanceof Error ? err.message : 'No se pudieron consultar los cupos.'); }
        finally { setBalanceBusy(false); }
      }}>{balanceBusy ? 'Consultando…' : 'Degustaciones · ver cupos'}</button>
      {selection.tastingAdvisorId ? <p className="mt-2 text-emerald-200">Obsequio: hamburguesa y papas incluidas. Solo se cobran los extras.</p> : null}
      {balances?.length === 0 ? <p className="mt-2 text-[#BDBDC7]">Los cupos se utilizan en pedidos del asesor. Puedes continuar con una venta normal.</p> : null}
      {balances && balances.length > 1 ? <label className="mt-2 grid gap-1">Asesor del pedido
        <select className={field} value={tastingAdvisor} disabled={Boolean(selection.tastingAdvisorId) || busy} onChange={e => setTastingAdvisor(e.target.value)}>
          <option value="">Selecciona el asesor</option>{balances.map(row => <option key={row.advisorId} value={row.advisorId}>{row.name} · {row.available} disponibles</option>)}
        </select></label> : null}
      {balance ? <div className="mt-2 space-y-2">
        <p>{balance.available} disponibles · {balance.reserved} reservadas · {balance.used} entregadas de 5</p>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="accent-[#FFFF00]" checked={Boolean(selection.tastingAdvisorId)}
            disabled={busy || (!selection.tastingAdvisorId && balance.available === 0)} onChange={e => {
              if (e.target.checked) setSelection({ ...selectBurgerFries(selection, friesOption, true), tastingAdvisorId: balance.advisorId });
              else { const next = { ...selection }; delete next.tastingAdvisorId; setSelection(next); }
            }} />Aplicar obsequio · incluye hamburguesa y papas
        </label>
        <p className="text-[#BDBDC7]">Se reserva al enviar el pedido. Cupos únicos de campaña, no mensuales.</p>
        {balance.history.length ? <details><summary className="min-h-9 cursor-pointer content-center">Últimos usos</summary>
          <ul className="space-y-1">{balance.history.map((row, i) => <li key={i}>#{row.orderNumber} · {row.client} · {{ reserved: 'Reservado', used: 'Entregado', released: 'Liberado' }[row.status]}</li>)}</ul>
        </details> : null}
      </div> : null}
      {selection.tastingAdvisorId && !balance ? <button type="button" className={`${button} mt-2`} disabled={busy} onClick={() => {
        const next = { ...selection }; delete next.tastingAdvisorId; setSelection(next);
      }}>Quitar obsequio · cobrar precio normal</button> : null}
    </div> : null}
    <label className="grid gap-1 text-[#BDBDC7]">Presentación<select className={field} value={friesOption?.plain.key ?? selection.variantKey} disabled={busy}
      onChange={e => {
        const option = friesOptions?.find(o => o.plain.key === e.target.value);
        setSelection(option ? selectBurgerFries(selection, option, hasFries) : defaultMenuOrderSelection(root, e.target.value));
      }}>{(friesOptions?.map(o => o.plain) ?? root.document.variants).map(v => <option key={v.key} value={v.key}>
        {v.label} · {v.priceUsd === null ? 'Precio pendiente' : money(v.priceUsd)}</option>)}</select></label>
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      {root.document.kind !== 'combo' ? <>
        <UnitOptions unit={selection} graph={graph} compactFries={Boolean(friesOption)} onChange={unit => setSelection({ ...unit, slots: selection.slots })} />
        {friesOption ? <label className="flex min-h-11 items-center gap-2 text-[#DEDEE6]">
          <input type="checkbox" className="accent-[#FFFF00]" checked={hasFries} disabled={Boolean(selection.tastingAdvisorId)}
            onChange={e => setSelection(selectBurgerFries(selection, friesOption, e.target.checked))} />
          <span>{selection.tastingAdvisorId ? 'Papas incluidas en el obsequio' : 'Añadir papas'}{sideLabel ? ` · ${sideLabel}` : ''}{selection.tastingAdvisorId ? '' : ` · +${money(friesOption.supplementUsd)}`}</span>
        </label> : null}
      </> :
        root.document.comboGroups.flatMap(group => Array.from({ length: group.quantity }, (_, position) => {
          const slot = selection.slots.find(s => s.groupKey === group.key && s.position === position)!;
          if (!slot) return <p key={`${group.key}:${position}`} role="alert">{group.label} {position + 1}: falta revisar esta opción del menú actual.</p>;
          const component = graph.entries.find(e => e.entryId === slot.entryId);
          const componentVariant = component?.document.variants.find(v => v.key === slot.variantKey);
          const patch = (next: MenuUnitChoice) => setSelection(current => ({ ...current, slots: current.slots.map(s =>
            s.groupKey === group.key && s.position === position ? { ...next, groupKey: group.key, position } : s) }));
          return <details key={`${group.key}:${position}`} open={group.kind === 'burger' && position === 0} className="min-w-0 rounded-lg border border-[#393944] px-2">
            <summary className="min-h-11 cursor-pointer content-center break-words text-[#DEDEE6]">{group.label} {position + 1} · {component?.document.name} · {componentVariant?.label}
              {slot.removed.length ? ` · ${slot.removed.length} retiro(s)` : ''}{slot.extras.length ? ` · ${slot.extras.length} extra(s)` : ''}{slot.friesUpgrade ? ' · papas ampliadas' : ''}</summary>
            <div className="min-w-0 space-y-2 pb-2">
              {group.choices.length > 1 ? <label className="grid gap-1 text-[#BDBDC7]">Elegir {group.label.toLowerCase()} {position + 1}
                <select className={field} value={`${slot.entryId}|${slot.variantKey}`} onChange={e => { const [id, key] = e.target.value.split('|'); patch(menuUnit(id, key)); }}>
                  {group.choices.map(choice => {
                    const entry = graph.entries.find(e => e.entryId === choice.entryId);
                    return <option key={`${choice.entryId}:${choice.variantKey}`} value={`${choice.entryId}|${choice.variantKey}`}>
                      {entry?.document.name} · {entry?.document.variants.find(v => v.key === choice.variantKey)?.label} · {choice.supplementUsd ? `+${money(choice.supplementUsd)}` : 'incluido'}
                    </option>;
                  })}</select></label> : null}
              <UnitOptions unit={slot} graph={graph} onChange={patch} />
            </div>
          </details>;
        }))}
    </fieldset>
    {quote ? <details className="min-w-0 text-[#BDBDC7]"><summary className="min-h-9 cursor-pointer content-center">Ver desglose</summary>
      <ul className="space-y-1 break-words">{quote.detailLines.map((line, i) => <li key={i}>{line}</li>)}</ul></details> : null}
    {quote ? <MuerdemePreparationPreview quote={quote} /> : null}
    {previousQuote && quote && (JSON.stringify(previousQuote.revisions) !== JSON.stringify(quote.revisions) || previousQuote.unitUsd !== quote.unitUsd) ?
      <p className="text-amber-200">Precio anterior: {money(previousQuote.unitUsd)} · actual: {money(quote.unitUsd)}. Al añadir se aplicará esta configuración vigente; cancelar conserva el pedido sin cambios.</p> : null}
    {error || issue ? <p role="alert" className="text-red-300">{error || issue}</p> : null}
    {issue && !root.document.archived ? <button type="button" className={button} disabled={busy} onClick={() => {
      setSelection(defaultMenuOrderSelection(root)); setError('');
    }}>Elegir de nuevo · restablece las opciones de este producto</button> : null}
    <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-[#303044] bg-[#0C1017] py-3"><button type="button" className={button} disabled={busy} onClick={onCancel}>Cancelar</button>
      <button type="button" className={`${button} border-[#FFFF00] bg-[#FFFF00] font-medium !text-black`} disabled={busy || !quote} onClick={async () => {
        if (!quote || busy) return;
        setBusy(true); setError('');
        try { onConfirm(await validateQuote(selection, quote.revisions)); }
        catch (err) { setError(err instanceof Error ? err.message : 'No se pudo comprobar el producto.'); }
        finally { setBusy(false); }
      }}>{busy ? 'Comprobando…' : 'Añadir al pedido'}</button></div>
  </section></ProductConfigurationDialog>;
}
