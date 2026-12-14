import assert from "node:assert/strict";
import test from "node:test";

import { buildWhatsAppOrderSummaryText, sanitizeWhatsAppCustomerNote, formatWhatsAppItemPrice,
  formatWhatsAppBs, formatWhatsAppExchangeRate, formatWhatsAppCalculationDate, formatWhatsAppCalculationTime, getWhatsAppLineUnits,
  cleanWhatsAppUnitsFromName } from "../../src/lib/orders/whatsapp-summary.ts";

test('WhatsApp shows the new total with IVA and labels the customer data without claiming invoice issuance', () => {
  const message = buildWhatsAppOrderSummaryText({
    title: 'Resumen de Pedido', clientName: 'Cliente', deliveryText: '', fulfillment: 'pickup', lines: [],
    price: { subtotalUsd: 94.5, subtotalBs: 88765.74, invoiceTaxPct: 16, invoiceTaxAmountUsd: 15.12,
      invoiceTaxAmountBs: 14202.52, totalUsd: 109.62, totalBs: 102968.26 },
    invoice: { enabled: true, companyName: 'Ejemplo', taxId: 'J123', address: 'Calle 1', phone: '1234' },
  });
  assert.match(message, /IVA \(16%\).*15[.,]12/);
  assert.match(message, /TOTAL USD.*109[.,]62/);
  assert.match(message, /Datos para facturar/);
  assert.doesNotMatch(message, /factura (solicitada|emitida|confirmada)/i);
});

test("removes the internal master reapproval marker from a customer note", () => {
  assert.equal(
    sanitizeWhatsAppCustomerNote(
      "LLEVA FACTURA 128 | master_reapprove=Re-aprobado desde modulo operativo.",
    ),
    "LLEVA FACTURA 128",
  );
});

test("omits a note made only of the internal master reapproval marker", () => {
  assert.equal(
    sanitizeWhatsAppCustomerNote("master_reapprove=Re-aprobado desde modulo operativo."),
    "",
  );
});

test("preserves customer-facing order notes", () => {
  assert.equal(
    sanitizeWhatsAppCustomerNote("LLEVA FACTURA 128 | Tocar el timbre"),
    "LLEVA FACTURA 128 | Tocar el timbre",
  );
});

test('order and budget headers show only the recipient details that differ from the client', () => {
  for (const title of ['Resumen de Pedido', 'Presupuesto']) {
    const recipientLines = (receiverName: string, receiverPhone: string, clientPhone = '0412-1234567') => {
      const message = buildWhatsAppOrderSummaryText({
        title, clientName: 'María Pérez', clientPhone, receiverName, receiverPhone,
        fulfillment: 'pickup', deliveryText: '', lines: [], price: {totalUsd: 0, totalBs: 0},
      });
      assert.ok(message.includes('*Cliente:* María Pérez'));
      if (clientPhone) assert.ok(message.includes('*Telefono:* ' + clientPhone));
      return message.split('\n').filter(line => /^\*(Recibe|Telefono recibe):\*/.test(line));
    };
    assert.deepEqual(recipientLines(' MARIA   PÉREZ ', '+58 (412) 1234567'), []);
    assert.deepEqual(recipientLines('María Pérez', '04XX-XXX-1234', '04XX-XXX-1234'), []);
    assert.deepEqual(recipientLines('Ana Pérez', '00584121234567'), ['*Recibe:* Ana Pérez']);
    assert.deepEqual(recipientLines('María Pérez', '0412-1234568'), ['*Telefono recibe:* 0412-1234568']);
    assert.deepEqual(recipientLines('Ana Pérez', '0412-1234568'), ['*Recibe:* Ana Pérez', '*Telefono recibe:* 0412-1234568']);
    assert.deepEqual(recipientLines('', '0412-1234567', ''), ['*Telefono recibe:* 0412-1234567']);
    assert.deepEqual(recipientLines('', ''), []);
    assert.deepEqual(recipientLines('', '0412-1234567 ext. 10'), ['*Telefono recibe:* 0412-1234567 ext. 10']);
    assert.deepEqual(recipientLines('Pena', 'otro', 'pendiente'), ['*Recibe:* Pena', '*Telefono recibe:* otro']);
  }
});

test('WhatsApp sorts the same groups and keeps combo details under their parent', () => {
  const text = buildWhatsAppOrderSummaryText({
    clientName: 'Cliente',
    fulfillment: 'delivery',
    deliveryText: 'Lo antes posible',
    price: { totalBs: 1000, totalUsd: 10 },
    lines: [
      { text: 'DELIVERY: Bs 100', priority: { isDelivery: true } },
      { text: 'BEBIDA: Bs 200', priority: { inventoryGroup: 'beverages' } },
      { text: 'SALSA: Bs 50', priority: { inventoryGroup: 'sauces' } },
      { text: 'COMBO: Bs 650', detailLines: ['6 tequenos', '1 salsa incluida'], priority: { productType: 'combo' } },
    ],
  });
  assert.ok(text.indexOf('COMBO: Bs 650') < text.indexOf('SALSA: Bs 50'));
  assert.ok(text.indexOf('SALSA: Bs 50') < text.indexOf('BEBIDA: Bs 200'));
  assert.ok(text.indexOf('BEBIDA: Bs 200') < text.indexOf('DELIVERY: Bs 100'));
  assert.ok(text.indexOf('1 salsa incluida') < text.indexOf('SALSA: Bs 50'));
  assert.match(text, /COMBO: Bs 650\n    - 6 tequenos\n    - 1 salsa incluida/);
});

test('legacy WhatsApp callers without metadata also keep delivery last', () => {
  const lines = [{ text: '1 Delivery Zona 2: Bs 100' }, { text: '1 Pepsi: Bs 200' }, { text: '1 Tequenos: Bs 700' }];
  const text = buildWhatsAppOrderSummaryText({
    clientName: 'Cliente', fulfillment: 'delivery', deliveryText: 'Hoy', lines,
    price: { totalBs: 1000, totalUsd: 10 },
  });
  assert.ok(text.indexOf('1 Tequenos') < text.indexOf('1 Pepsi'));
  assert.ok(text.indexOf('1 Pepsi') < text.indexOf('1 Delivery'));
  assert.equal(lines[0].text, '1 Delivery Zona 2: Bs 100');
});

test('USD items show only their whole-line total, including multiple/half services and gifts', () => {
  assert.equal(formatWhatsAppItemPrice(1, 14), '$14.00');
  assert.equal(formatWhatsAppItemPrice(2, 28), '$28.00');
  assert.equal(formatWhatsAppItemPrice(4, 52.53), '$52.53');
  assert.equal(formatWhatsAppItemPrice(.5, 7), '$7.00');
  assert.equal(formatWhatsAppItemPrice('1.5', '21'), '$21.00');
  assert.equal(formatWhatsAppItemPrice(1, 0), '$0.00');
  assert.equal(formatWhatsAppItemPrice(4, 0), '$0.00');
  assert.throws(() => formatWhatsAppItemPrice(0, 14));
  assert.throws(() => formatWhatsAppItemPrice(1, Number.NaN));
  assert.throws(() => formatWhatsAppItemPrice(1, null));
  assert.throws(() => formatWhatsAppItemPrice(1, ''));
  assert.throws(() => formatWhatsAppItemPrice(null, 14));
});

test('four services keep 100 pieces and their agreed line total without unit-price round trips', () => {
  const qty = 4;
  const name = 'Mini Tequeños Fritos (25 und)';
  const pieces = getWhatsAppLineUnits({ qty, name, unitsPerService: 25 });
  const text = buildWhatsAppOrderSummaryText({
    clientName: 'Cliente', fulfillment: 'pickup', deliveryText: 'Hoy',
    lines: [{ text: `${qty} Serv. ${cleanWhatsAppUnitsFromName(name)} (${pieces} und): ${formatWhatsAppItemPrice(qty, 52.53)}` }],
    price: { totalUsd: 52.53, totalBs: 45997.8945 },
    exchangeRate: 875.65, calculatedAt: '2026-10-09T19:00:00Z',
  });
  assert.match(text, /4 Serv\. Mini Tequeños Fritos \(100 und\): \$52\.53/);
  assert.doesNotMatch(text, /c\/u|\$13\.13/);
  assert.match(text, /\*TOTAL USD:\* \$52\.53/);
  assert.match(text, /\*TOTAL BS:\* Bs 45\.997,89/);
  assert.match(text, /\*Tasa del BCV \(\$\):\* 875,65 Bs\/USD/);
  assert.match(text, /\*Calculado:\* 09\/10\/2026/);
});

test('WhatsApp shows certified total Bs, USD, real FX and Caracas calculation date', () => {
  const input = {
    clientName: 'Cliente', fulfillment: 'pickup' as const, deliveryText: 'Hoy',
    lines: [{ text: `1 Mini: ${formatWhatsAppItemPrice(1, 14)}` }],
    price: { totalUsd: 14, totalBs: 11500.73 }, exchangeRate: 817.7, calculatedAt: '2026-10-10T02:00:00Z',
  };
  const before = JSON.stringify(input);
  const text = buildWhatsAppOrderSummaryText(input);
  assert.match(text, /1 Mini: \$14\.00/);
  assert.match(text, /\*TOTAL USD:\* \$14\.00/);
  assert.match(text, /11\.500,73/);
  assert.match(text, /817,70 Bs\/USD/);
  assert.match(text, /09\/10\/2026/);
  assert.equal(JSON.stringify(input), before);
  assert.equal(formatWhatsAppBs(11500.73), 'Bs 11.500,73');
  assert.equal(formatWhatsAppExchangeRate(860.2345), '860,2345 Bs/USD');
});

test('order summaries and budgets use the exact compact totals block requested', () => {
  for (const title of ['Resumen de Pedido', 'Presupuesto']) {
    const input = {
      title, clientName: 'Cliente', fulfillment: 'pickup' as const, deliveryText: 'Hoy',
      lines: [{ text: '1 Producto: $45.00' }],
      price: { totalUsd: 45, totalBs: 40031.10 }, exchangeRate: 889.58,
      calculatedAt: '2026-11-02T02:30:00Z',
    };
    const before = JSON.stringify(input);
    const text = buildWhatsAppOrderSummaryText(input);
    assert.ok(text.includes([
      '*TOTAL USD:* $45.00',
      '*TOTAL BS:* Bs 40.031,10',
      '*Tasa del BCV ($):* 889,58 Bs/USD',
      '*Calculado:* 01/11/2026',
      '',
      '*Entrega:* Pickup',
    ].join('\n')));
    assert.doesNotMatch(text, /Equivalente en bolívares|Tasa del presupuesto/);
    assert.equal(JSON.stringify(input), before);
  }
});

test('compact rate/date formatting does not change payment quote precision or timestamps', () => {
  assert.equal(formatWhatsAppExchangeRate(889.5845, 2), '889,58 Bs/USD');
  assert.equal(formatWhatsAppExchangeRate(889.5845), '889,5845 Bs/USD');
  assert.equal(formatWhatsAppCalculationDate('2026-11-02T02:30:00Z'), '01/11/2026');
  assert.equal(formatWhatsAppCalculationDate('2026-11-02T04:00:00Z'), '02/11/2026');
  assert.match(formatWhatsAppCalculationTime('2026-11-02T02:30:00Z'), /10:30/);
  assert.throws(() => formatWhatsAppCalculationDate('invalid'));
});
