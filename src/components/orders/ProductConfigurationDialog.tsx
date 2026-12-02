'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** Native modal traps focus, supports Escape and restores focus to the opener. */
export default function ProductConfigurationDialog({ title, onClose, children, busy = false }: {
  title: string; onClose: () => void; children: ReactNode; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return <dialog ref={ref} aria-label={`Configurar ${title}`} onKeyDown={event => {
    if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  }} onCancel={event => {
    event.preventDefault(); if (!busy) onClose();
  }} className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-[#303044] bg-[#0C1017] p-0 text-[#F5F7FB] shadow-2xl backdrop:bg-black/80 sm:inset-y-0 sm:my-auto sm:rounded-3xl">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[#303044] bg-[#0C1017] px-4 py-3">
      <div className="min-w-0"><p className="text-xs text-[#AAB2C5]">Configurar producto</p><h3 className="text-base font-semibold">{title}</h3></div>
      <button type="button" disabled={busy} onClick={onClose} className="min-h-11 shrink-0 rounded-xl border border-[#303044] px-3 text-sm disabled:opacity-50">Cerrar</button>
    </div>
    <div className="min-w-0 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] [&_input:not([type=checkbox])]:min-h-11 [&_select]:min-h-11 [&_button]:min-h-11">{children}</div>
  </dialog>;
}
