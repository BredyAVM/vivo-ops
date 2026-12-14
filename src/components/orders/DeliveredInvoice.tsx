'use client';

import { useRef, useState } from 'react';
import { formatOrderDisplayNumber } from '@/lib/orders/order-labels';
import { previewDeliveredInvoice, addDeliveredOrderIva, type InvoiceCompany, type InvoicePreview } from '@/lib/admin-finance/delivered-invoice-actions';

const blank = { company: '', rif: '', address: '', phone: '' };
const usd = (n: number) => 'USD ' + n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const input = 'mt-1 min-h-10 w-full rounded-lg border border-[#414153] bg-[#0B0B0D] px-2 py-1.5 text-base text-white focus:border-[#FFFF00] sm:text-sm';
const fields = [
  ['company', 'Razón social o nombre', 200], ['rif', 'RIF o cédula', 32],
  ['phone', 'Teléfono', 40], ['address', 'Dirección fiscal', 500],
] as const;

export default function DeliveredInvoice({ orderId, onSaved }: { orderId: number; onSaved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<InvoicePreview | null>(null);
  const [profile, setProfile] = useState<InvoiceCompany>(blank);
  const [choice, setChoice] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  async function open() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setData(null); setError(''); setChoice(''); setProfile(blank);
    dialog.current?.showModal();
    try {
      const result = await previewDeliveredInvoice(orderId);
      if (!result.ok) { setError(result.error); return; }
      setData(result.preview);
      if (result.preview.companies.length === 1) {
        setChoice('0'); setProfile(result.preview.companies[0]);
      }
    } catch { setError('No se pudo calcular el IVA. Cierra y vuelve a intentar.'); }
    finally { lock.current = false; setBusy(false); }
  }

  async function save() {
    if (!data || lock.current) return;
    if (fields.some(([key]) => !profile[key]?.trim())) { setError('Completa los cuatro datos fiscales.'); return; }
    lock.current = true; setBusy(true); setError('');
    try {
      const result = await addDeliveredOrderIva(orderId, data.version, profile);
      if (!result.ok) { setError(result.error); return; }
      setSaved(true); dialog.current?.close(); onSaved();
    } catch { setError('No se pudo verificar si se agregó el IVA. Actualiza la orden antes de volver a intentar.'); }
    finally { lock.current = false; setBusy(false); }
  }

  return <>
    {saved ? <span role="status" className="text-xs text-emerald-300">IVA agregado · Total actualizado</span> :
      <button type="button" disabled={busy} onClick={open} className="rounded-xl border border-[#FFFF00]/50 px-3 py-2 text-xs font-semibold text-[#FFFF00]">Agregar IVA</button>}
    <dialog ref={dialog} aria-labelledby="invoice-title" onCancel={e => { if (lock.current) e.preventDefault(); }}
      className="m-auto max-h-[90dvh] w-[min(94vw,480px)] overflow-y-auto rounded-2xl border border-[#383843] bg-[#121218] p-4 text-xs text-[#D9D9E1] backdrop:bg-black/75">
      <div className="flex items-center justify-between gap-2">
        <h2 id="invoice-title" className="text-sm font-semibold">Agregar IVA · Orden {formatOrderDisplayNumber(orderId)}</h2>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()} className="rounded-lg border border-[#414153] px-3 py-2">Cerrar</button>
      </div>
      <p className="mt-2 text-[#B7B7C2]">Se actualizará el total del pedido. La factura se emite en el sistema de facturación.</p>
      {busy && !data && <p role="status" className="mt-3">Consultando datos fiscales…</p>}
      {data && <fieldset disabled={busy} className="mt-3 grid min-w-0 grid-cols-2 gap-2.5">
        {data.companies.length > 0 && <label className="col-span-2">Empresa del cliente
          <select className={input} value={choice} onChange={e => {
            const key = e.target.value;
            setChoice(key); setProfile(key === '' ? blank : data.companies[Number(key)]); setError('');
          }}>
            <option value="">Elegir empresa o completar a mano</option>
            {data.companies.map((c, i) => <option key={i} value={i}>{c.company} · {c.rif}</option>)}
          </select>
        </label>}
        {fields.map(([key, label, max]) => <label key={key} className={key === 'address' || key === 'company' ? 'col-span-2' : ''}>{label}
          <input className={input} required maxLength={max} type={key === 'phone' ? 'tel' : 'text'} value={profile[key]}
            onChange={e => { setProfile({ ...profile, [key]: e.target.value }); setError(''); }} />
        </label>)}
        <div className="col-span-2 space-y-1 rounded-xl bg-black/30 p-3 tabular-nums">
          <div className="flex justify-between"><span>Base</span><span>{usd(data.baseUsd)}</span></div>
          <div className="flex justify-between"><span>IVA {data.taxPct} %</span><span>{usd(data.taxUsd)}</span></div>
          <div className="flex justify-between font-semibold text-[#FFFF00]"><span>Total con IVA</span><span>{usd(data.totalUsd)}</span></div>
          {data.pendingUsd !== data.totalUsd && <div className="flex justify-between"><span>Por cobrar</span><span>{usd(data.pendingUsd)}</span></div>}
          {data.reportsUsd > 0 && <p className="pt-1 text-amber-200">Pago por revisar · {usd(data.reportsUsd)}. Se descontará al confirmarlo.</p>}
        </div>
      </fieldset>}
      {error && <p role="alert" className="mt-2 text-red-200">{error}</p>}
      {data && <button type="button" disabled={busy} onClick={save} className="mt-3 min-h-10 w-full rounded-lg bg-[#FFFF00] px-2 py-2 font-bold text-black disabled:opacity-60">
        {busy ? 'Guardando…' : 'Confirmar total con IVA · ' + usd(data.totalUsd)}
      </button>}
    </dialog>
  </>;
}
