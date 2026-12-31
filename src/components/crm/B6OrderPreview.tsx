'use client';

import { useEffect, useId, useState } from 'react';
import { previewB6OrderAction } from '@/lib/crm/b6-order-actions';
import type { B6Decision, B6Input, B6Preview } from '@/lib/crm/b6-order-contract';

type View = {
  key: string;
  attempt: number;
  status: 'loading' | 'failed' | 'ready' | 'skipped';
  offer: B6Preview | null;
  apply: boolean | null;
  requestId?: string;
};

function initial(key: string, attempt = 0): View {
  return { key, attempt, status: key ? 'loading' : 'ready', offer: null, apply: null };
}

function creditFits(input: B6Input, offer: B6Preview) {
  return Number.isSafeInteger(offer.memberId) && offer.memberId > 0 &&
    Number.isSafeInteger(offer.creditCents) && offer.creditCents > 0 &&
    Number.isSafeInteger(offer.creditBsCents) && offer.creditBsCents > 0 &&
    offer.creditCents < Math.round(input.totalUsd * 100) &&
    offer.creditBsCents < Math.round(input.totalBs * 100);
}

function amount(usd: number, bs: number) {
  return '$' + (usd / 100).toFixed(2) + ' / Bs ' + (bs / 100).toFixed(2);
}

// The order remains priced at the certified base. Only the server can apply
// the credit. A preview is discarded even when the user switches A → B → A.
export function useB6OrderPreview(read: () => B6Input | null, saving: boolean, delegated = false) {
  const id = useId();
  const input = process.env.NEXT_PUBLIC_VIVO_B6_ORDER === '1' ? read() : null;
  const key = input ? JSON.stringify(input) : '';
  const [last, setLast] = useState<View>(() => initial(key));
  const view = last.key === key ? last : initial(key);
  if (last.key !== key) setLast(view);
  const attempt = view.attempt;

  useEffect(() => {
    if (!key) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const request: B6Input = JSON.parse(key);
        const offer = await previewB6OrderAction(request);
        if (!current) return;
        if (offer && !offer.reason && !creditFits(request, offer)) throw new Error('Importe inválido');
        setLast({
          key, attempt, offer, status: 'ready', apply: offer?.existing && !offer.reason ? true : null,
          requestId: delegated && !request.orderId && offer && !offer.reason ? crypto.randomUUID() : undefined,
        });
      } catch {
        if (current) setLast({ ...initial(key, attempt), status: 'failed' });
      }
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [key, attempt, delegated]);

  const { offer, apply, status, requestId } = view;
  const decision: B6Decision | undefined = offer && !offer.reason && apply !== null ? {
    memberId: offer.memberId, apply, creditCents: offer.creditCents, creditBsCents: offer.creditBsCents,
    ...(offer.entryId && offer.variantKey ? { entryId: offer.entryId, variantKey: offer.variantKey } : {}),
    ...(requestId ? { requestId } : {}),
  } : undefined;
  const applied = Boolean(decision?.apply);
  const blocked = status === 'loading' || status === 'failed' ||
    Boolean(offer && (offer.reason ? offer.existing : apply === null));
  const validate = () => {
    if (!blocked) return true;
    const panel = document.getElementById(id);
    panel?.scrollIntoView({ block: 'center' });
    panel?.focus({ preventScroll: true });
    return false;
  };
  const retry = () => setLast(initial(key, attempt + 1));
  const panel = input && (offer || status !== 'ready') ? (
    <div id={id} tabIndex={-1} aria-live="polite" className="min-w-0 space-y-2 rounded-xl border border-amber-300/30 bg-amber-300/5 p-3 text-left text-xs leading-relaxed text-[#F5F7FB] outline-amber-300">
      {status === 'loading' ? <p role="status">Revisando beneficios del pedido…</p> : null}
      {status === 'failed' || status === 'skipped' ? (
        <>
          <p>{status === 'failed' ? 'No se pudo verificar el beneficio.' : 'Pedido sin beneficio verificado. Se conserva cualquier compromiso pendiente.'}</p>
          <button type="button" disabled={saving} className="mr-3 min-h-10 underline" onClick={retry}>Reintentar</button>
          {status === 'failed' && !input.orderId ? (
            <button type="button" disabled={saving} className="min-h-10 underline" onClick={() => setLast({ ...view, status: 'skipped' })}>Continuar sin aplicar</button>
          ) : null}
        </>
      ) : null}
      {offer ? (
        <>
          <p className="font-semibold text-[#F7DA66]">{offer.brand === 'vivo' ? 'VIVO' : 'Muérdeme'} · {offer.title}</p>
          <p>{offer.condition}</p>
          {offer.reason ? <p className="text-amber-100">{offer.reason}</p> : (
            <>
              <p>Beneficio estimado de <strong>{amount(offer.creditCents, offer.creditBsCents)}</strong>. Se verifica al guardar.</p>
              {offer.existing ? <p>Ya aplicado a esta orden. Conserva los productos y cantidades originales.</p> : (
                <fieldset disabled={saving}>
                  <legend>¿El cliente desea aplicarlo en este pedido?</legend>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    {[true, false].map(choice => (
                      <label key={String(choice)} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-white/20 p-2 has-checked:border-amber-300">
                        <input type="radio" name={id} checked={apply === choice} onChange={() => setLast({ ...view, apply: choice })} />
                        {choice ? 'Sí, aplicar' : 'El cliente declinó'}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </>
          )}
        </>
      ) : null}
    </div>
  ) : null;
  return {
    panel, decision, applied, validate,
    netUsd: (total: number) => decision?.apply ? (Math.round(total * 100) - decision.creditCents) / 100 : total,
    netBs: (total: number) => decision?.apply ? (Math.round(total * 100) - decision.creditBsCents) / 100 : total,
  };
}
