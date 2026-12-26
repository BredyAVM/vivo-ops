export type PaymentConfirmationInput = {
  reportId: number;
  orderId?: number | null;
  clientId?: number | null;
  confirmedMoneyAccountId: number;
  confirmedCurrency: string;
  confirmedAmount: number;
  movementDate: string;
  confirmedExchangeRateVesPerUsd: number | null;
  reviewNotes: string;
  referenceCode: string | null;
  counterpartyName: string | null;
  description: string | null;
  paymentKind?: 'retention' | null;
  overpaymentHandling?: 'change_given' | 'store_fund' | 'close_difference' | null;
  overpaymentNotes?: string | null;
  changeLines?: Array<{
    moneyAccountId: number;
    currencyCode: string;
    amount: number;
    exchangeRateVesPerUsd?: number | null;
    notes?: string | null;
  }>;
  changeMoneyAccountId?: number | null;
  changeCurrency?: string | null;
  changeAmount?: number | null;
  changeExchangeRateVesPerUsd?: number | null;
  overrideOperationDate?: boolean;
  requireExplicitHandling?: boolean;
  requireExactChange?: boolean;
  expectedChangeDebtUsd?: number;
  expectedFullFundUsd?: number;
  expectedFullChangeUsd?: number;
};

export type FullPaymentChoice = { destination: 'store_fund' | 'change_given'; usd: number };

// A second payment must keep the destination and amount the operator saw.
export function reviewFullPayment(destination: string, balance: number, currency: string,
  retention: boolean, usd: number): FullPaymentChoice | undefined {
  if (balance !== 0 || currency !== 'VES' || retention || usd <= 0 ||
      (destination !== 'store_fund' && destination !== 'change_given')) return;
  return { destination, usd };
}

export function reviewedPaymentFields(choice: FullPaymentChoice | undefined,
  destination: string | null | undefined, balance: number, excess: number) {
  if (!choice) return {};
  if (choice.destination !== destination || balance !== 0 || choice.usd !== excess ||
      !Number.isFinite(excess) || excess <= 0) {
    throw new Error('El saldo o el destino cambió. Actualiza la orden y revisa el pago.');
  }
  return choice.destination === 'store_fund'
    ? { expectedFullFundUsd: choice.usd } : { expectedFullChangeUsd: choice.usd };
}

export function suggestedChange(usd: number, currency: string | undefined, activeRate: number,
  report: { currencyCode: string; exchangeRate?: number | null; amount: number; usdEquivalent: number },
  full: boolean) {
  if (currency !== 'VES') return { amount: usd > 0 ? String(Number(usd.toFixed(2))) : '', exchangeRate: '' };
  const rate = report.exchangeRate && report.exchangeRate > 0 ? report.exchangeRate : activeRate;
  if (!(rate > 0)) return { amount: '', exchangeRate: '' };
  const native = full && report.currencyCode === 'VES' && report.exchangeRate === rate && usd === report.usdEquivalent
    ? report.amount : Number((usd * rate).toFixed(2));
  return { amount: native > 0 ? String(native) : '', exchangeRate: String(rate) };
}

const clean = (value: string | null | undefined) => value?.trim() || null;

// Keep the same payload on a network retry. Dates, rates and balances are never
// filled from the current clock here; the transaction resolves them once.
export function buildPaymentConfirmationCommand(input: PaymentConfirmationInput) {
  if ((input.expectedFullFundUsd !== undefined && input.overpaymentHandling !== 'store_fund') ||
      (input.expectedFullChangeUsd !== undefined && input.overpaymentHandling !== 'change_given')) {
    throw new Error('El saldo cambió. Actualiza la orden y revisa el destino del pago.');
  }
  const currency = input.confirmedCurrency.trim().toUpperCase();
  const changeLines = input.changeLines?.length
    ? input.changeLines
    : input.overpaymentHandling === 'change_given'
      ? [{ moneyAccountId: input.changeMoneyAccountId ?? 0,
          currencyCode: input.changeCurrency ?? '', amount: input.changeAmount ?? null,
          exchangeRateVesPerUsd: input.changeExchangeRateVesPerUsd ?? null,
          notes: input.overpaymentNotes ?? null }]
      : [];
  return {
    reportId: input.reportId, orderId: input.orderId ?? null, clientId: input.clientId ?? null,
    accountId: input.confirmedMoneyAccountId, currency, amount: input.confirmedAmount,
    rate: currency === 'VES' ? input.confirmedExchangeRateVesPerUsd : null,
    date: clean(input.movementDate), reviewNotes: clean(input.reviewNotes),
    reference: clean(input.referenceCode), counterparty: clean(input.counterpartyName),
    description: clean(input.description), paymentKind: input.paymentKind ?? null,
    handling: input.overpaymentHandling ?? null, notes: clean(input.overpaymentNotes),
    overrideOperationDate: input.overrideOperationDate === true,
    requireExplicitHandling: input.requireExplicitHandling === true,
    requireExactChange: input.requireExactChange === true,
    ...(input.expectedChangeDebtUsd === undefined ? {} : { expectedChangeDebtUsd: input.expectedChangeDebtUsd }),
    ...(input.expectedFullFundUsd === undefined ? {} : { expectedFullFundUsd: input.expectedFullFundUsd }),
    ...(input.expectedFullChangeUsd === undefined ? {} : { expectedFullChangeUsd: input.expectedFullChangeUsd }),
    changeLines: changeLines.map(line => {
      const code = line.currencyCode.trim().toUpperCase();
      return { accountId: line.moneyAccountId, currency: code, amount: line.amount,
        rate: code === 'VES' ? line.exchangeRateVesPerUsd ?? null : null,
        notes: clean(line.notes) ?? clean(input.overpaymentNotes) };
    }),
  };
}

export function readPaymentConfirmationReceipt(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('No se pudo verificar el comprobante del pago.');
  const row = value as Record<string, unknown>;
  const orderId = Number(row.orderId), eventId = Number(row.eventId), movementId = Number(row.movementId);
  if (![orderId, eventId, movementId].every(id => Number.isSafeInteger(id) && id > 0)
    || !row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) {
    throw new Error('No se pudo verificar el comprobante del pago.');
  }
  return { orderId, eventId, movementId, payload: row.payload as Record<string, unknown>, replayed: row.replayed === true };
}
