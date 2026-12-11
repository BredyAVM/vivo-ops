import type { RecountAttribution } from './count-presentation';

export default function InventoryRecountAttribution({ attribution }: {
  attribution: RecountAttribution | null | undefined;
}) {
  if (!attribution) return null;
  return (
    <div className="mt-2 space-y-1 text-xs font-normal leading-5">
      <div className={attribution.source === 'system' ? 'text-sky-200' : 'text-[#D1D1DA]'}>
        {attribution.source === 'system'
          ? 'Solicitado automáticamente por el sistema'
          : `Solicitado por: ${attribution.requestedByName ?? 'No identificado en el registro'}`}
      </div>
      {attribution.reason ? <div className="text-[#A6A6B2]">Motivo: {attribution.reason}</div> : null}
      <div className="text-[#A6A6B2]">
        {attribution.submitted
          ? `Reconteo realizado por: ${attribution.performedByName ?? 'No identificado en el registro'}`
          : 'Reconteo pendiente de realizar'}
      </div>
    </div>
  );
}
