'use client';

import { useState, type FormEvent } from 'react';
import { useDialogFocus } from '@/components/ui/useDialogFocus';
import { resolveEventPackSelections, type EventPackConfiguration, type EventPackSelection } from '@/lib/events/event-pack-configuration';

export default function EventPackConfigurator({ configuration, initial, count, onSave, onClose }: {
  configuration: EventPackConfiguration; initial: EventPackSelection[]; count: number;
  onSave: (parts: EventPackSelection[]) => void; onClose: () => void;
}) {
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(configuration.options.map(option => [option.productId,
    String(initial.find(part => part.productId === option.productId)?.qty ?? (option.mode === 'fixed' && option.required ? option.quantity : 0))])));
  const [error, setError] = useState('');
  const ref = useDialogFocus<HTMLDivElement>(onClose);
  const pieces = configuration.options.reduce((sum, option) => sum + (option.countsAsPiece ? Number(values[option.productId] || 0) : 0), 0);
  function save(event: FormEvent) {
    event.preventDefault();
    try { onSave(resolveEventPackSelections(configuration.options.map(option => ({ productId: option.productId, qty: Number(values[option.productId] || 0) })), configuration)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Revisa el contenido.'); }
  }
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-2">
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="event-pack-title" tabIndex={-1} className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl border border-[#383844] bg-[#111117] p-3 text-xs text-[#E4E4EA]">
      <header className="flex items-start justify-between gap-3"><div><h2 id="event-pack-title" className="text-sm font-semibold">Configurar {configuration.name}</h2><p className="mt-1 text-[#B9B9C4]">Contenido de un paquete · se repetirá en {count} paquetes.</p></div><button data-dialog-close type="button" onClick={onClose} className="min-h-9 px-2">Cerrar</button></header>
      <form onSubmit={save} className="mt-3 space-y-3">
        {configuration.options.map(option => <label key={option.productId} className="flex items-center justify-between gap-3 border-b border-[#292937] py-2"><span>{option.name}<span className="block text-[11px] text-[#B9B9C4]">{option.countsAsPiece ? 'Piezas por paquete' : 'Adicional por paquete'}</span></span><input aria-label={`${option.name} por paquete`} type="number" min="0" step="1" max={option.mode === 'fixed' ? option.quantity : configuration.pieces || 1000000} readOnly={option.mode === 'fixed' && option.required} value={values[option.productId]} onFocus={e => e.currentTarget.select()} onChange={e => { setValues(current => ({ ...current, [option.productId]: e.target.value })); setError(''); }} className="min-h-10 w-20 rounded-lg border border-[#383844] bg-[#0B0B0D] px-2 text-right text-xs" /></label>)}
        <p className="font-semibold text-[#FFFF00]">Piezas por paquete: {pieces}{configuration.pieces ? ` / ${configuration.pieces}` : ''}</p>
        {error ? <p role="alert" className="text-red-200">{error}</p> : null}
        <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="min-h-10 rounded-lg border border-[#383844] px-3">Cancelar</button><button type="submit" className="min-h-10 rounded-lg bg-[#FFFF00] px-3 font-semibold text-black">Guardar composición</button></div>
      </form>
    </div>
  </div>;
}
