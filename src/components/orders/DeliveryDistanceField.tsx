'use client';
import { parseDeliveryKilometers } from '@/lib/domain/delivery-tariffs';

export default function DeliveryDistanceField({ value, onChange, unitPrice, disabled = false, onEnter }: {
  value: string; onChange: (value: string) => void; unitPrice: number; disabled?: boolean; onEnter?: () => void;
}) {
  let total: number | null = null;
  try { total = Math.round(parseDeliveryKilometers(value) * unitPrice * 100) / 100; } catch { /* Validate when adding/saving. */ }
  return <label className="grid min-w-0 gap-1 text-[11px] text-[#B7B7C2]">
    Distancia en km
    <input aria-label="Distancia en km" value={value} onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onEnter?.(); } }}
      onFocus={event => event.currentTarget.select()} inputMode="decimal" placeholder="Ej.: 12,5" disabled={disabled}
      className="h-9 min-w-0 w-full rounded-lg border border-[#FFFF00]/50 bg-[#0B0B0D] px-2 text-xs text-[#F5F5F7] outline-none focus:border-[#FFFF00]" />
    <span className="text-[10px]">USD {unitPrice.toFixed(2)}/km{total === null ? ' · mayor de 11 km' : ` · total USD ${total.toFixed(2)}`}</span>
  </label>;
}
