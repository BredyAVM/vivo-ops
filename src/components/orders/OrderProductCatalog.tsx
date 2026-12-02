'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { loadMuerdemeOrderMenu, searchMuerdemeOrderMenu } from '@/lib/brands/order-menu-actions';
import { defaultMenuOrderSelection, type MenuOrderQuote, type MenuOrderSelection, type OrderMenuGraph } from '@/lib/brands/order-menu';
import { catalogFamilies, catalogSearchText, type CatalogFamily } from '@/lib/orders/catalog-families';

const Configurator = dynamic(() => import('./MuerdemeOrderPicker').then(module => module.MuerdemeProductConfigurator));
type MenuIndex = Awaited<ReturnType<typeof searchMuerdemeOrderMenu>>;
export type CatalogChoice = { id: number; name: string; price: string; family: CatalogFamily; badge?: ReactNode; detail?: string };
type Props = {
  choices: CatalogChoice[]; query: string; onQueryChange: (value: string) => void; onSelect: (id: number) => void;
  onAdd: (quote: MenuOrderQuote, salesEnabled: boolean) => void;
  edit?: { key: string; quote: MenuOrderQuote } | null; onEditDone?: () => void;
  disabled?: boolean; pending?: boolean;
};

export default function OrderProductCatalog({ choices, query, onQueryChange, onSelect, onAdd, edit, onEditDone, disabled = false, pending = false }: Props) {
  const [family, setFamily] = useState<CatalogFamily>('all');
  const [expanded, setExpanded] = useState(false);
  const [index, setIndex] = useState<MenuIndex | null>(null);
  const [indexBusy, setIndexBusy] = useState(false);
  const [indexError, setIndexError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [configuration, setConfiguration] = useState<{ graph: OrderMenuGraph; selection: MenuOrderSelection; key: string } | null>(null);
  const [active, setActive] = useState(0);
  const indexFlight = useRef(false);
  const mounted = useRef(true);
  const sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Only a lightweight index on interaction. Recipes and options load on selection.
  async function loadIndex() {
    if (index || indexFlight.current) return;
    indexFlight.current = true; setIndexBusy(true); setIndexError('');
    try {
      let page = await searchMuerdemeOrderMenu('', null, 1);
      const rows = [...page.rows];
      while (page.hasNext && mounted.current) {
        page = await searchMuerdemeOrderMenu('', null, page.page + 1);
        rows.push(...page.rows);
      }
      if (mounted.current) setIndex({ ...page, rows });
    } catch { if (mounted.current) setIndexError('No se pudieron cargar hamburguesas y papas. Puedes seguir con los demás productos.'); }
    finally { indexFlight.current = false; if (mounted.current) setIndexBusy(false); }
  }
  function browse() { setExpanded(true); void loadIndex(); }
  async function openMenu(entryId: string) {
    const run = ++sequence.current;
    setBusy(true); setError('');
    try {
      const graph = await loadMuerdemeOrderMenu(entryId);
      const root = graph.entries.find(entry => entry.entryId === entryId);
      if (!root) throw new Error('Este producto no está disponible. Vuelve a consultar.');
      if (run === sequence.current && mounted.current) {
        setConfiguration({ graph, selection: defaultMenuOrderSelection(root), key: `${entryId}:${run}` });
        onQueryChange('');
        setExpanded(false);
      }
    } catch (err) { if (run === sequence.current && mounted.current) setError(err instanceof Error ? err.message : 'No se pudo abrir el producto.'); }
    finally { if (run === sequence.current && mounted.current) setBusy(false); }
  }
  useEffect(() => {
    if (!edit) return;
    let cancelled = false;
    const run = ++sequence.current;
    setBusy(true); setError('');
    void loadMuerdemeOrderMenu(edit.quote.selection.entryId).then(graph => {
      if (!cancelled && run === sequence.current && mounted.current) setConfiguration({ graph, selection: edit.quote.selection, key: `${edit.key}:${run}` });
    }).catch(err => { if (!cancelled && run === sequence.current && mounted.current) setError(err instanceof Error ? err.message : 'No se pudo abrir el producto.'); })
      .finally(() => { if (!cancelled && run === sequence.current && mounted.current) setBusy(false); });
    return () => { cancelled = true; };
  }, [edit]);
  const needle = catalogSearchText(query);
  const menuRows = (index?.rows ?? []).filter(row => {
    const rowFamily = row.kind === 'burger' ? 'burgers' : row.kind === 'fries' ? 'fries' : row.kind === 'drink' ? 'beverages' : 'fried';
    const label = catalogFamilies.find(([key]) => key === rowFamily)?.[1] ?? '';
    return (family === 'all' || family === rowFamily) && catalogSearchText(`${row.name} ${label}`).includes(needle);
  });
  // Adapters must never be sold via their generic placeholder prices.
  const adapterIds = new Set(index?.rows.map(row => row.productId) ?? []);
  const regular = choices.filter(row => (family === 'all' || family === row.family) && !adapterIds.has(row.id));
  const rows = [
    ...regular.map(row => ({ key: `product:${row.id}`, name: row.name, price: row.price, badge: row.badge, detail: row.detail,
      family: row.family, disabled: false, choose: () => { onSelect(row.id); setExpanded(false); } })),
    ...menuRows.map(row => ({ key: `menu:${row.entryId}`, name: row.name,
      price: row.fromUsd === null ? 'Precio pendiente' : `Desde US$ ${row.fromUsd.toFixed(2)}`,
      badge: index?.salesEnabled ? null : <span className="text-amber-200">En preparación</span>, detail: row.kind === 'fries' ? 'Porción individual' : undefined,
      family: row.kind === 'burger' ? 'burgers' : row.kind === 'fries' ? 'fries' : row.kind === 'drink' ? 'beverages' : 'fried',
      disabled: !row.productId || row.fromUsd === null, choose: () => { void openMenu(row.entryId); } })),
  ].sort((a, b) => catalogFamilies.findIndex(([key]) => key === a.family) - catalogFamilies.findIndex(([key]) => key === b.family));
  function choose(index: number) { const row = rows[index]; if (!disabled && !busy && !pending && row && !row.disabled) row.choose(); }
  function closeConfiguration() { setConfiguration(null); onEditDone?.(); }
  return <div className="min-w-0 space-y-2">
    <label className="grid gap-1 text-xs text-[#AAB2C5]">Buscar productos
      <input value={query} disabled={disabled} onFocus={browse} placeholder={disabled ? 'Completa los datos del pedido' : 'Hamburguesa, tequeños, bebida, salsa…'}
        onChange={event => { onQueryChange(event.target.value); setFamily('all'); setActive(0); browse(); }}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); setExpanded(false); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); browse(); setActive(value => Math.max(0, Math.min(rows.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1)))); }
          if (event.key === 'Enter') { event.preventDefault(); if (expanded) choose(active); else browse(); }
        }} className="min-h-11 w-full rounded-xl border border-[#303044] bg-[#111118] px-3 text-sm text-[#F5F7FB] disabled:opacity-50" />
    </label>
    <div aria-label="Familias de productos" className="flex flex-wrap gap-2 pb-1">
      {catalogFamilies.map(([key, label]) => <button key={key} type="button" aria-pressed={family === key} disabled={disabled}
        onClick={() => { setFamily(key); onQueryChange(''); setActive(0); browse(); }}
        className={`min-h-11 shrink-0 rounded-xl border px-3 text-xs disabled:opacity-50 ${family === key ? 'border-[#FEEF00] bg-[#FEEF00]/10 text-[#FEEF00]' : 'border-[#303044] text-[#C7C8D1]'}`}>{label}</button>)}
    </div>
    {expanded ? <div className="rounded-xl border border-[#303044] bg-[#0C1017]">
      <div className="flex items-center justify-between px-3 py-1 text-xs text-[#AAB2C5]"><span role="status">{pending || indexBusy ? 'Actualizando catálogo…' : `${rows.length} productos`}</span>
        <button type="button" onClick={() => setExpanded(false)} className="min-h-9 px-2">Ocultar lista</button></div>
      <div className="max-h-72 overflow-y-auto">
        {rows.map((row, position) => <div key={row.key}>
          {position === 0 || rows[position - 1].family !== row.family ? <p className="sticky top-0 bg-[#1A1D26] px-3 py-1 text-xs text-[#AAB2C5]">{catalogFamilies.find(([key]) => key === row.family)?.[1]}</p> : null}
          <button type="button" disabled={disabled || busy || pending || row.disabled} onClick={() => choose(position)}
            className={`block min-h-11 w-full border-b border-[#232632] px-3 py-3 text-left text-sm hover:bg-[#1A1D26] disabled:opacity-50 ${position === active ? 'bg-[#1A1D26]' : ''}`}>
            <span className="flex items-start justify-between gap-3"><span className="min-w-0 break-words font-medium text-[#F5F7FB]">{row.name}</span><span className="shrink-0 text-xs text-[#FEEF00]">{row.price}</span></span>
            {row.badge ? <span className="mt-1 flex flex-wrap gap-1 text-xs">{row.badge}</span> : null}
            {row.detail ? <span className="mt-1 block text-xs text-[#AAB2C5]">{row.detail}</span> : null}
          </button>
        </div>)}
        {!rows.length && !indexBusy && !pending ? <p className="p-3 text-sm text-[#AAB2C5]">Sin productos para esta búsqueda.</p> : null}
      </div>
      {indexError ? <div role="alert" className="p-3 text-xs text-amber-200">{indexError} <button type="button" className="underline" onClick={() => void loadIndex()}>Reintentar</button></div> : null}
    </div> : null}
    {busy ? <p role="status" className="text-xs text-[#AAB2C5]">Abriendo configuración…</p> : null}
    {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
    {configuration ? <Configurator key={configuration.key} graph={configuration.graph} initial={configuration.selection} previousQuote={edit?.quote}
      onCancel={closeConfiguration} onConfirm={quote => { onAdd(quote, configuration.graph.salesEnabled); closeConfiguration(); }} /> : null}
  </div>;
}
