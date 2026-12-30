'use client';

import { useMemo, useState, useTransition } from 'react';
import { checkedOutreach, unavailable } from '@/lib/crm/preference-outreach';
import { verifyOutreach } from './preference-actions';
import { renderPlayMessage } from '@/lib/crm/play-message';
import { recordClientPlayFollowUpAction } from './actions';

type Props = {
  clientId: number;
  validatePreference: boolean;
  guidance: string | null;
  template: string;
  clientName: string;
  advisorName: string;
  benefitLabel: string;
  validityLabel: string;
  whatsappBaseHref: string | null;
  playMemberId: number;
  isActive: boolean;
  isCompleted: boolean;
  isLaunched: boolean;
};

export default function PlayMessageCard(props: Props) {
  const [checking, setChecking] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [resultMessage, setResultMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const message = useMemo(() => renderPlayMessage(props.template, {
    clientName: props.clientName,
    advisorName: props.advisorName,
    benefitLabel: props.benefitLabel,
    validityLabel: props.validityLabel,
  }), [props.advisorName, props.benefitLabel, props.clientName, props.template, props.validityLabel]);
  const whatsappHref = props.whatsappBaseHref
    ? `${props.whatsappBaseHref}?text=${encodeURIComponent(message)}`
    : null;
  const canUseMessage = props.isActive && !props.isCompleted;

  async function check(open = false) {
    if (!props.validatePreference) return true;
    setChecking(true);
    const error = await checkedOutreach(
      () => verifyOutreach(props.clientId, props.playMemberId),
      open && whatsappHref ? whatsappHref : undefined,
    );
    setChecking(false);
    if (error) {
      setRestricted(error === unavailable);
      setResultMessage({ tone: 'danger', text: error });
      return false;
    }
    return true;
  }

  async function copyMessage() {
    if (!canUseMessage || checking || (props.validatePreference && !(await check()))) return;
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      recordLaunch();
    } catch {
      setResultMessage({ tone: 'danger', text: 'No se pudo copiar el mensaje. Puedes registrar la jugada manualmente.' });
    }
  }

  function recordLaunch() {
    if (!canUseMessage || props.isLaunched || pending) return;

    setResultMessage(null);
    startTransition(async () => {
      const result = await recordClientPlayFollowUpAction({
        playMemberId: props.playMemberId,
        action: 'launched',
        channel: 'whatsapp',
      });

      setResultMessage({ tone: result.ok ? 'success' : 'danger', text: result.message });
    });
  }

  if (restricted) return <p role="alert" className="text-xs text-amber-200">{unavailable}</p>;
  return (
    <div className="space-y-2.5">
      {props.guidance ? (
        <div className="rounded-[14px] border border-cyan-400/20 bg-cyan-400/[0.05] px-3 py-2.5 text-xs leading-5 text-cyan-50/80">
          <div className="mb-1 text-[9px] font-semibold uppercase tracking-[0.14em] text-cyan-200/60">Orientación</div>
          {props.guidance}
        </div>
      ) : null}

      <div className="whitespace-pre-wrap rounded-[14px] border border-[#2A3040] bg-[#0D1017] px-3 py-3 text-xs leading-5 text-[#E2E6EF]">
        {message}
      </div>

      {props.isLaunched ? (
        <div className="rounded-[13px] border border-[#214C73] bg-[#102338] px-3 py-2 text-[10px] text-[#8CC9FF]">
          Jugada lanzada ✓
        </div>
      ) : canUseMessage ? (
        <div className="rounded-[13px] border border-[#214C73] bg-[#102338] px-3 py-2.5 text-[10px] leading-4 text-[#8CC9FF]">
          Puedes usar este texto o escribir uno propio. Al copiar o abrir la propuesta se registra el lanzamiento. La respuesta al saludo se marca por separado.
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={copyMessage}
          disabled={!canUseMessage || checking}
          className="inline-flex h-10 items-center justify-center rounded-[12px] border border-[#F0D000] px-3 text-xs font-semibold text-[#F7DA66] disabled:cursor-not-allowed disabled:border-[#2A3040] disabled:text-[#646D80]"
        >
          {copied ? 'Copiado ✓' : 'Copiar mensaje'}
        </button>
        {whatsappHref && canUseMessage && props.validatePreference ? (
          <button type="button" disabled={checking || pending}
            onClick={async () => { if (await check(true)) recordLaunch(); }}
            className="inline-flex h-10 items-center justify-center rounded-[12px] bg-[#1D6B42] px-3 text-xs font-semibold text-white disabled:opacity-50">
            {checking ? 'Verificando…' : pending ? 'Registrando…' : props.isLaunched ? 'Abrir mensaje otra vez' : 'Abrir y registrar'}
          </button>
        ) : whatsappHref && canUseMessage ? (
          <a
            href={whatsappHref}
            target="_blank"
            rel="noreferrer"
            onClick={recordLaunch}
            className="inline-flex h-10 items-center justify-center rounded-[12px] bg-[#1D6B42] px-3 text-xs font-semibold text-white"
          >
            {pending ? 'Registrando…' : props.isLaunched ? 'Abrir mensaje otra vez' : 'Abrir y registrar'}
          </a>
        ) : (
          <div className="flex h-10 items-center justify-center rounded-[12px] border border-[#2A3040] text-[10px] text-[#747E91]">
            {props.whatsappBaseHref ? 'Jugada cerrada' : 'Sin WhatsApp'}
          </div>
        )}
      </div>
      {resultMessage ? (
        <div className={`rounded-[13px] border px-3 py-2 text-[10px] ${resultMessage.tone === 'success' ? 'border-[#1C5036] bg-[#0F2119] text-[#7CE0A9]' : 'border-[#5E2229] bg-[#261114] text-[#F0A6AE]'}`}>
          {resultMessage.text}
        </div>
      ) : null}
      <p className="text-[9px] leading-4 text-[#747E91]">El sistema registra la acción, pero nunca envía el mensaje automáticamente.</p>
    </div>
  );
}
