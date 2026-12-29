'use client';

import Link from '@/components/navigation/ContextLink';
import { useWorkspaceRouter as useRouter } from '@/components/navigation/useWorkspaceRouter';
import { useMemo, useState, useTransition } from 'react';
import { parseDecimalInput } from '@/lib/number-input';
import InventoryRecountAttribution from '../../InventoryRecountAttribution';
import type { RecountAttribution } from '../../count-presentation';
import {
  cancelInventoryOpenCountAction,
  voidPendingInventoryCountAction,
  requestSupplementalInventoryRecountAction,
  reviewInventoryCountAction,
  submitInventoryOpenCountAction,
} from '../../actions';
import { displayLabel, inventoryRoleLabels } from '../../display';
import {
  inventoryCountFolio,
  inventoryCountKindLabels,
  inventoryCountTitle,
} from '../../count-presentation';

export type InventoryCountDetail = {
  recountAttribution: RecountAttribution | null;
  id: number;
  countKind: string;
  status: string;
  responsibleRole: string;
  parentCountId: number | null;
  notes: string | null;
  createdAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  shiftBusinessDate: string | null;
};

export type InventoryCountDetailLine = {
  countedByName: string | null;
  id: number;
  inventoryItemId: number;
  itemName: string;
  unitName: string;
  inventoryGroup: string;
  countLocationCode: string | null;
  expectedQuantityUnits: number;
  originalExpectedQuantityUnits: number;
  firstCountedQuantityUnits: number | null;
  currentStockUnits: number;
  countedQuantityUnits: number | null;
  differenceQuantityUnits: number | null;
  lineStatus: string;
  note: string | null;
};

export type InventoryCountChild = {
  recountAttribution: RecountAttribution | null;
  id: number;
  status: string;
};

type Props = {
  count: InventoryCountDetail;
  lines: InventoryCountDetailLine[];
  childrenCounts: InventoryCountChild[];
  isAdmin: boolean;
  canReview: boolean;
  returnHref: string;
};

const kindLabels = inventoryCountKindLabels;

const statusLabels: Record<string, string> = {
  open: 'Abierto',
  submitted: 'En revisión',
  accepted: 'Aceptado',
  recount_requested: 'Reconteo solicitado',
  expired: 'Vencido',
  cancelled: 'Cancelado',
  superseded: 'Sustituido por conteo posterior',
};

function formatDate(value: string | null) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('es-VE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Caracas',
  }).format(new Date(value));
}

function formatQuantity(value: number | null) {
  if (value == null) return '—';
  return new Intl.NumberFormat('es-VE', { maximumFractionDigits: 3 }).format(value);
}

function differenceClass(value: number | null) {
  if (value == null || value === 0) return 'text-[#A6A6B2]';
  return value > 0 ? 'text-emerald-300' : 'text-red-300';
}

const countSectionLabels: Record<string, string> = {
  raw: 'Crudos',
  prefried: 'Prefritos',
  sauces: 'Salsas y bases',
  fried: 'Fritos',
  packaging: 'Empaques',
  other: 'Otros productos',
  'beverages:beverage_pepsi': 'Bebidas · Cava Pepsi + reserva',
  'beverages:beverage_coca_cola': 'Bebidas · Cava Coca-Cola + reserva',
  'beverages:beverage_reserve': 'Bebidas · Reserva u otra ubicación',
};

const countSectionOrder = [
  'raw',
  'prefried',
  'sauces',
  'beverages:beverage_pepsi',
  'beverages:beverage_coca_cola',
  'beverages:beverage_reserve',
  'fried',
  'packaging',
  'other',
];

function countSectionKey(line: InventoryCountDetailLine) {
  return line.inventoryGroup === 'beverages'
    ? `beverages:${line.countLocationCode || 'beverage_reserve'}`
    : line.inventoryGroup;
}

export default function InventoryCountDetailClient({ count, lines, childrenCounts, isAdmin, canReview, returnHref }: Props) {
  const router = useRouter();
  const [selectedLineIds, setSelectedLineIds] = useState<Set<number>>(() => new Set());
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const submittedLineIds = useMemo(
    () => lines.filter((line) => line.lineStatus === 'submitted').map((line) => line.id),
    [lines],
  );
  const lineSections = useMemo(() => {
    const sections = new Map<string, InventoryCountDetailLine[]>();
    for (const line of lines) {
      const key = countSectionKey(line);
      const current = sections.get(key) ?? [];
      current.push(line);
      sections.set(key, current);
    }
    return Array.from(sections.entries()).sort(([left], [right]) => {
      const leftIndex = countSectionOrder.indexOf(left);
      const rightIndex = countSectionOrder.indexOf(right);
      return (leftIndex === -1 ? countSectionOrder.length : leftIndex)
        - (rightIndex === -1 ? countSectionOrder.length : rightIndex);
    });
  }, [lines]);
  const hasUnresolvedChildRecount = childrenCounts.some((child) =>
    ['open', 'submitted', 'recount_requested'].includes(child.status),
  );
  const canSubmitOpen =
    isAdmin &&
    count.status === 'open' &&
    ['recount', 'requested', 'periodic', 'shift_change'].includes(count.countKind);
  const canCancelOpen = canReview && count.status === 'open';
  const canRequestInitialRecount = canReview
    && count.status === 'submitted'
    && !hasUnresolvedChildRecount;
  const canRequestSupplementalRecount =
    canReview && ['accepted', 'recount_requested'].includes(count.status);
  const canVoid = canRequestInitialRecount && count.countKind !== 'opening'
    && lines.length > 0 && submittedLineIds.length === lines.length;
  const canSelectRecountLines = canRequestInitialRecount || canRequestSupplementalRecount;
  const openChildRecount = childrenCounts.find((child) => child.status === 'open') ?? null;

  function toggleLine(lineId: number) {
    setSelectedLineIds((current) => {
      const next = new Set(current);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return next;
    });
  }

  function handleOpenCountSubmit() {
    setError(null);
    let validationError: string | null = null;
    const submittedLines = lines.flatMap((line) => {
      const rawQuantity = String(quantities[line.id] ?? '').trim();
      if (!rawQuantity) {
        validationError = `Falta contar “${line.itemName}”.`;
        return [];
      }
      const quantity = parseDecimalInput(rawQuantity);
      if (!Number.isFinite(quantity) || quantity < 0) {
        validationError = `Revisa la cantidad de “${line.itemName}”.`;
        return [];
      }
      return [{ inventoryItemId: line.inventoryItemId, countedQuantityUnits: quantity }];
    });

    if (validationError) {
      setError(validationError);
      return;
    }

    startTransition(async () => {
      try {
        await submitInventoryOpenCountAction({
          operationId: crypto.randomUUID(),
          countId: count.id,
          countKind: count.countKind as 'recount' | 'requested' | 'periodic' | 'shift_change',
          lines: submittedLines,
          notes,
        });
        router.refresh();
      } catch (submissionError) {
        setError(submissionError instanceof Error ? submissionError.message : 'No se pudo presentar el conteo.');
      }
    });
  }

  function handleReview(action: 'accept' | 'request_recount') {
    setError(null);
    if (action === 'request_recount' && selectedLineIds.size === 0) {
      setError('Selecciona al menos un ítem para solicitar el reconteo.');
      return;
    }

    startTransition(async () => {
      try {
        const result = await reviewInventoryCountAction({
          countId: count.id,
          action,
          lineIds: action === 'request_recount' ? Array.from(selectedLineIds) : undefined,
          notes,
        });
        if (result.recountCountId != null) {
          router.push(`/app/inventory/counts/${result.recountCountId}`);
        }
        router.refresh();
      } catch (reviewError) {
        setError(reviewError instanceof Error ? reviewError.message : 'No se pudo revisar el conteo.');
      }
    });
  }

  function handleVoid() {
    const reason = notes.trim();
    if (!reason) {
      setError('Escribe el motivo de la anulación en el campo de nota.');
      return;
    }
    if (!window.confirm(`¿Anular ${inventoryCountFolio(count.id)} sin aplicar sus ${lines.length} líneas?\n\nMotivo: ${reason}\n\nSe retirará de pendientes. Se conservan el historial, las aprobaciones previas y los saldos.`)) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await voidPendingInventoryCountAction({ countId: count.id, reason });
        if (result.error) {
          setError(result.error);
          return;
        }
        router.replace(returnHref);
        router.refresh();
      } catch {
        setError('No se pudo confirmar la anulación. Revisa el historial antes de reintentar.');
      }
    });
  }

  function handleCancelOpenCount() {
    if (!window.confirm(`¿Eliminar ${inventoryCountFolio(count.id)}? Se quitará de los pendientes y no modificará las existencias.`)) {
      return;
    }

    setError(null);
    startTransition(async () => {
      try {
        await cancelInventoryOpenCountAction({ countId: count.id, notes });
        router.replace(returnHref);
        router.refresh();
      } catch (cancelError) {
        setError(cancelError instanceof Error ? cancelError.message : 'No se pudo eliminar el conteo abierto.');
      }
    });
  }

  function handleSupplementalRecount() {
    setError(null);
    if (selectedLineIds.size === 0) {
      setError('Selecciona al menos un ítem para ampliar el reconteo.');
      return;
    }

    startTransition(async () => {
      try {
        const result = await requestSupplementalInventoryRecountAction({
          countId: count.id,
          lineIds: Array.from(selectedLineIds),
          notes,
        });
        router.push(`/app/inventory/counts/${result.recountCountId}`);
        router.refresh();
      } catch (reviewError) {
        setError(reviewError instanceof Error ? reviewError.message : 'No se pudo ampliar el reconteo.');
      }
    });
  }

  return (
    <section>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="text-sm text-[#8F8F9C]">{kindLabels[count.countKind] ?? count.countKind}</div>
          <h2 className="mt-1 text-2xl font-semibold">{inventoryCountTitle({ countKind: count.countKind, createdAt: count.createdAt, shiftBusinessDate: count.shiftBusinessDate })}</h2>
          <p className="mt-2 text-sm text-[#9696A3]">
            Folio {inventoryCountFolio(count.id)} · Creado {formatDate(count.createdAt)} · Responsable{' '}
            {displayLabel(inventoryRoleLabels, count.responsibleRole)}
          </p>
          <InventoryRecountAttribution attribution={count.recountAttribution} />
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="rounded-full border border-[#343444] bg-[#171720] px-3 py-1 text-sm text-[#D1D1DA]">
            {count.status === 'accepted' && count.notes?.includes('Anulación sin aplicar · INV-')
              ? 'Cerrado · reconteo anulado' : statusLabels[count.status] ?? count.status}
          </span>
          <Link
            href={returnHref}
            prefetch={false}
            className="rounded-xl border border-[#343444] px-3 py-1.5 text-sm text-[#B7B7C2]"
          >
            {returnHref.startsWith('/app/master') ? 'Volver a Máster' : 'Historial'}
          </Link>
        </div>
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-3">
        <InfoCard label="Presentado" value={formatDate(count.submittedAt)} />
        <InfoCard label="Revisado" value={formatDate(count.reviewedAt)} />
        <InfoCard label="Líneas" value={String(lines.length)} />
      </div>

      <p className="mt-4 text-sm text-[#A6A6B2]">
        Presentar o recontar no cambia las existencias. El saldo se ajusta al aprobar cada ítem,
        conservando las entradas y salidas posteriores al conteo.
      </p>

      {count.parentCountId != null || childrenCounts.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2 rounded-2xl border border-[#242433] bg-[#111117] p-4 text-sm">
          {count.parentCountId != null ? (
            <Link href={`/app/inventory/counts/${count.parentCountId}`} prefetch={false} className="text-[#FFFF00]">
              Conteo padre · {inventoryCountFolio(count.parentCountId)}
            </Link>
          ) : null}
          {childrenCounts.map((child) => (
            <Link key={child.id} href={`/app/inventory/counts/${child.id}`} prefetch={false} className="text-sky-300">
              Reconteo · {inventoryCountFolio(child.id)} · {statusLabels[child.status] ?? child.status}
              <InventoryRecountAttribution attribution={child.recountAttribution} />
            </Link>
          ))}
        </div>
      ) : null}

      {count.status === 'submitted' && hasUnresolvedChildRecount ? (
        <div className="mt-4 rounded-2xl border border-sky-400/30 bg-sky-400/5 px-4 py-3 text-sm text-sky-100">
          Primero debe completarse y revisarse la verificación de bebidas vinculada. Después el Máster podrá aceptar este conteo completo o solicitar revisiones adicionales.
        </div>
      ) : null}

      <div className="mt-5 space-y-4">
        {lineSections.map(([sectionKey, sectionLines]) => (
          <section key={sectionKey} className="overflow-hidden rounded-2xl border border-[#242433] bg-[#111117]">
            <div className="border-b border-[#242433] bg-[#16161F] px-4 py-3 font-semibold text-white">
              {countSectionLabels[sectionKey] ?? sectionKey} · {sectionLines.length}
            </div>
            <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-sm">
            <thead className="bg-[#16161F] text-xs uppercase tracking-wide text-[#8F8F9C]">
              <tr>
                {canSelectRecountLines ? <th className="w-12 px-4 py-3">Revisar</th> : null}
                <th className="px-4 py-3">Ítem</th>
                <th className="px-4 py-3">Unidad</th>
                <th className="px-4 py-3 text-right">Referencia original</th>
                {count.countKind === 'recount' ? <th className="px-4 py-3 text-right">Primer conteo</th> : null}
                <th className="px-4 py-3 text-right">{count.countKind === 'recount' ? 'Reconteo' : 'Contado'}</th>
                <th className="px-4 py-3 text-right">Diferencia original</th>
                <th className="px-4 py-3">Estado</th>
                <th className="px-4 py-3">Nota</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#242433]">
              {sectionLines.map((line) => (
                <tr key={line.id} className="hover:bg-[#15151D]">
                  {canSelectRecountLines ? (
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Solicitar reconteo de ${line.itemName}`}
                        checked={selectedLineIds.has(line.id)}
                        onChange={() => toggleLine(line.id)}
                        disabled={
                          isPending
                          || (canRequestInitialRecount
                            ? line.lineStatus !== 'submitted'
                            : line.lineStatus !== 'accepted')
                        }
                        className="h-4 w-4 accent-[#FFFF00]"
                      />
                    </td>
                  ) : null}
                  <td className="px-4 py-3 font-semibold">{line.itemName}</td>
                  <td className="px-4 py-3 text-[#A6A6B2]">{line.unitName}</td>
                  <td className="px-4 py-3 text-right text-[#A6A6B2]">
                    {count.status === 'open' ? 'Oculto' : (
                      <>
                        <div className="font-semibold text-white">{formatQuantity(line.originalExpectedQuantityUnits)} {line.unitName}</div>
                        <div className="mt-0.5 text-[11px] text-[#9696A3]">Saldo vigente: {formatQuantity(line.currentStockUnits)}</div>
                        {line.expectedQuantityUnits !== line.originalExpectedQuantityUnits ? (
                          <div className="mt-0.5 text-[11px] text-[#9696A3]">Esperado al contar: {formatQuantity(line.expectedQuantityUnits)}</div>
                        ) : null}
                      </>
                    )}
                  </td>
                  {count.countKind === 'recount' ? (
                    <td className="px-4 py-3 text-right text-[#A6A6B2]">
                      {count.status === 'open' ? 'Oculto' : formatQuantity(line.firstCountedQuantityUnits)}
                    </td>
                  ) : null}
                  <td className="px-4 py-3 text-right font-semibold">
                    {canSubmitOpen ? (
                      <input
                        aria-label={`Cantidad contada de ${line.itemName}`}
                        type="text"
                        inputMode="decimal"
                        value={quantities[line.id] ?? ''}
                        onChange={(event) =>
                          setQuantities((current) => ({ ...current, [line.id]: event.target.value }))
                        }
                        disabled={isPending}
                        placeholder="Conteo ciego"
                        className="w-36 rounded-lg border border-[#343444] bg-[#0D0D12] px-3 py-2 text-right text-white outline-none focus:border-[#FFFF00]/70 disabled:opacity-60"
                      />
                    ) : formatQuantity(line.countedQuantityUnits)}
                    {line.countedQuantityUnits != null && line.countedByName ? (
                      <div className="mt-1 text-xs font-normal text-[#A6A6B2]">Contó: {line.countedByName}</div>
                    ) : null}
                  </td>
                  <td className={`px-4 py-3 text-right font-semibold ${differenceClass(line.countedQuantityUnits == null ? null : line.countedQuantityUnits - line.originalExpectedQuantityUnits)}`}>
                    {count.status === 'open' || line.countedQuantityUnits == null ? '—' : (
                      <>
                        <div>{formatQuantity(line.countedQuantityUnits - line.originalExpectedQuantityUnits)} {line.unitName}</div>
                        {line.expectedQuantityUnits !== line.originalExpectedQuantityUnits ? (
                          <div className="mt-0.5 text-[11px] font-normal text-[#9696A3]">
                            Con movimientos: {formatQuantity(line.differenceQuantityUnits)}
                          </div>
                        ) : null}
                      </>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[#A6A6B2]">{line.lineStatus === 'superseded' ? 'Sin aplicar' : statusLabels[line.lineStatus] ?? line.lineStatus}</td>
                  <td className="max-w-xs px-4 py-3 text-[#A6A6B2]">{line.note ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
            </div>
          </section>
        ))}
      </div>

      {count.notes ? (
        <div className="mt-4 rounded-2xl border border-[#242433] bg-[#111117] p-4 text-sm text-[#C6C6CF]">
          <div className="mb-1 text-xs uppercase tracking-wide text-[#858591]">Notas registradas</div>
          <div className="whitespace-pre-wrap">{count.notes}</div>
        </div>
      ) : null}

      {canSubmitOpen || canCancelOpen || canRequestInitialRecount || canRequestSupplementalRecount ? (
        <div className="mt-5 rounded-2xl border border-[#242433] bg-[#111117] p-5">
          <label className="block text-sm">
            <span className="mb-2 block text-[#A6A6B2]">{canVoid ? 'Nota · motivo obligatorio para anular' : 'Nota de esta acción (opcional)'}</span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              maxLength={1000}
              rows={3}
              disabled={isPending}
              className="w-full rounded-xl border border-[#30303F] bg-[#0D0D12] px-3 py-2.5 text-white outline-none focus:border-[#FFFF00]/70 disabled:opacity-60"
            />
          </label>

          {error ? (
            <div role="alert" className="mt-4 rounded-xl border border-red-400/30 bg-red-400/5 px-3 py-2 text-sm text-red-200">
              {error}
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap justify-end gap-3">
            {canVoid ? (
              <button type="button" onClick={handleVoid} disabled={isPending}
                className="mr-auto rounded-xl border border-red-400/40 bg-red-400/5 px-4 py-2.5 text-sm font-semibold text-red-200 disabled:opacity-40">
                Anular sin aplicar
              </button>
            ) : null}
            {canCancelOpen ? (
              <button
                type="button"
                onClick={handleCancelOpenCount}
                disabled={isPending}
                className="rounded-xl border border-red-400/40 bg-red-400/5 px-4 py-2.5 text-sm font-semibold text-red-200 disabled:opacity-40"
              >
                {isPending ? 'Eliminando…' : 'Eliminar conteo abierto'}
              </button>
            ) : null}
            {canSubmitOpen ? (
              <button
                type="button"
                onClick={handleOpenCountSubmit}
                disabled={isPending}
                className="rounded-xl bg-[#FFFF00] px-4 py-2.5 text-sm font-bold text-black disabled:opacity-40"
              >
                {isPending ? 'Presentando…' : 'Presentar reconteo'}
              </button>
            ) : null}
            {canRequestInitialRecount ? (
              <>
                <button
                  type="button"
                  onClick={() => handleReview('request_recount')}
                  disabled={isPending || selectedLineIds.size === 0}
                  className="rounded-xl border border-amber-400/40 px-4 py-2.5 text-sm font-semibold text-amber-200 disabled:opacity-40"
                >
                  Recontar {selectedLineIds.size} y aprobar los demás
                </button>
                <button
                  type="button"
                  onClick={() => handleReview('accept')}
                  disabled={isPending || submittedLineIds.length === 0}
                  className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-bold text-black disabled:opacity-40"
                >
                  {isPending ? 'Procesando…' : 'Aceptar conteo completo'}
                </button>
              </>
            ) : null}
            {canRequestSupplementalRecount ? (
              <button
                type="button"
                onClick={handleSupplementalRecount}
                disabled={isPending || selectedLineIds.size === 0}
                className="rounded-xl border border-sky-400/40 bg-sky-400/5 px-4 py-2.5 text-sm font-semibold text-sky-200 disabled:opacity-40"
              >
                {isPending
                  ? 'Preparando…'
                  : openChildRecount
                    ? `Agregar al reconteo abierto (${selectedLineIds.size})`
                    : `Crear reconteo complementario (${selectedLineIds.size})`}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-[#242433] bg-[#111117] p-4">
      <div className="text-xs uppercase tracking-wide text-[#858591]">{label}</div>
      <div className="mt-2 font-semibold text-white">{value}</div>
    </div>
  );
}
