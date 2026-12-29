import type { Ref } from 'react';

export type FirstContactLink = { reference: string; brand: 'vivo' | 'muerdeme' };
export type Initiator = 'client' | 'advisor';

export default function FirstContactQuestion({
  value, onChoose, link, onUnlink, firstOption, missing, disabled,
}: {
  value: Initiator | null;
  onChoose: (value: Initiator) => void;
  link: FirstContactLink | null;
  onUnlink: () => void;
  firstOption: Ref<HTMLInputElement>;
  missing: boolean;
  disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 disabled:opacity-70">
      <legend id="contact-question" className="text-sm font-semibold text-[#F5F7FB]">¿Quién inició el contacto?</legend>
      <p id="contact-hint" className="text-xs leading-5 text-[#C9D0DF]">
        Elige quién saludó o escribió primero en la conversación de este pedido.
      </p>
      {link && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-[#C9D0DF]">
          <span>Conversación de la ficha · {link.brand === 'vivo' ? 'VIVO Fritos' : 'Muérdeme'}</span>
          <button type="button" onClick={onUnlink} className="min-h-11 font-semibold text-[#F7DA66] underline">
            Desvincular conversación
          </button>
        </div>
      )}
      <div
        className="grid grid-cols-2 gap-2"
        role="radiogroup"
        aria-labelledby="contact-question"
        aria-required="true"
        aria-invalid={missing}
      >
        {(['client', 'advisor'] as const).map((option) => (
          <label
            key={option}
            className={`flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-2 py-2 text-sm font-medium focus-within:ring-2 focus-within:ring-white ${
              value === option ? 'border-[#F0D000] bg-[#201B08] text-[#F7DA66]' : 'border-[#414A5F] text-[#F5F7FB]'
            }`}
          >
            <input
              ref={option === 'client' ? firstOption : undefined}
              type="radio"
              name="firstContactInitiator"
              value={option}
              checked={value === option}
              onChange={() => onChoose(option)}
              aria-describedby={missing ? 'contact-hint contact-error' : 'contact-hint'}
              className="size-4 shrink-0 accent-[#F0D000]"
            />
            {option === 'client' ? 'El cliente' : 'El asesor'}
          </label>
        ))}
      </div>
      {missing && (
        <p id="contact-error" role="alert" className="text-sm text-[#FFB0AB]">
          Selecciona quién inició el contacto para crear el pedido.
        </p>
      )}
    </fieldset>
  );
}
