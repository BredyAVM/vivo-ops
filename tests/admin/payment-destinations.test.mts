import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { parseDecimalInput } from '../../src/lib/number-input.ts';
import { paymentRateCoveragePreview } from '../../src/lib/payments/rate-review-model.ts';
import * as command from '../../src/lib/domain/payment-confirmation-command.ts';

// Exercise both real handlers with in-memory component state. Stop at the RPC boundary.
const source = (path: string) => readFileSync(new URL('../../src/' + path, import.meta.url), 'utf8');
const workspace = source('components/orders/OrdersWorkspaceClient.tsx');
const dashboard = source('app/app/master/dashboard/MasterDashboardClient.tsx');
function block(text: string, start: string, end: string) {
  const a = text.indexOf(start), b = text.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return text.slice(a, b);
}
const opsWrapper = block(source('app/app/master/ops/actions.ts'), 'async function confirmMasterOpsPaymentReportAction(', 'export type MasterOpsMoneyLineInput');
const choose = (destination: string) => block(dashboard, "setFullPaymentChoice(reviewFullPayment('" + destination + "'", '}}');
const runOps = `
  ${opsWrapper}
  ${block(workspace, 'function parseDecimal(', 'function getSuggestedPaymentExchangeRate(')}
  ${block(workspace, 'function getSuggestedNativeAmountFromUsd(', 'function splitTwoWordsCompact(')}
  ${block(workspace, 'function buildMoneyPayloads(', 'function recalculateLineForAccount(')}
  ${block(workspace, 'function getConfirmationExcessUsd(', 'async function openPaymentConfirmation(')}
  ${block(workspace, 'function handlePaymentOverpaymentChange(', 'function openFundApplyBox(')}
  ${block(workspace, 'async function handleConfirmPaymentSubmit(', 'function closePaymentReport(')}
  async function onDirectAction(order, action, payload) {
    let result;
    ${block(workspace, 'if (action === "confirm-payment") {', '} else if (action === "reject-payment")')}
    }
    return result.ok;
  }
  const paymentRateReview = {available:true, decision:'operation_day_rate', applied:false};
  const paymentRateResult = {ok:true};
  const paymentAccounts = [{accountId:3,key:'in',currencyCode:'VES'}, {accountId:4,key:'out',currencyCode:'VES'}];
  const moneyAccountByKey = new Map(paymentAccounts.map(a=>[a.key,a]));
  const defaultPayoutAccount = paymentAccounts[1], activeRate = 900;
  let paymentConfirmationDraft = {reportId:report.id,accountKey:'in',amount:String(report.amount),
    exchangeRate:'800',movementDate:'2026-12-26',reviewNotes:'',overpaymentNotes:''};
  const setPaymentConfirmationDraft = fn => paymentConfirmationDraft = fn ? fn(paymentConfirmationDraft) : null;
  const setPaymentRejectReportId = noop, requireMasterOrAdminContext = noop;
  const paymentActionFailure = e => { throw e };
  handlePaymentOverpaymentChange(report, previous);
  handlePaymentOverpaymentChange(report, destination);
  if (destination === 'change_given') {
    paymentConfirmationDraft.changeLines[0].notes = 'edited';
    handlePaymentOverpaymentChange(report, destination);
  }
  if (stale) order.balanceUsd = 2;
  await handleConfirmPaymentSubmit({preventDefault:noop}, report);
`;
const runDashboard = `
  const selectedOrder = order, selectedConfirmPaymentReport = report;
  const activeBsRate = 900, moneyAccounts = [{id:3,currencyCode:'VES'}];
  let fullPaymentChoice, paymentConfirmOverpaymentHandling, paymentConfirmChangeLines;
  const setFullPaymentChoice = x => fullPaymentChoice = x;
  const setPaymentConfirmOverpaymentHandling = x => paymentConfirmOverpaymentHandling = x;
  const setPaymentConfirmChangeLines = x => paymentConfirmChangeLines = x;
  const setPaymentConfirmReportId = noop, setPaymentConfirmReviewNotes = noop, setPaymentConfirmOverpaymentNotes = noop,
    setPaymentConfirmChangeMoneyAccountId = noop, setPaymentConfirmChangeExchangeRate = noop,
    setPaymentConfirmChangeAmount = noop, setPaymentConfirmBoxOpen = noop, setPaymentConfirmSaving = noop;
  const paymentConfirmChangeMoneyAccountId='3', paymentConfirmChangeAmount='', paymentConfirmChangeExchangeRate='',
    paymentConfirmReviewNotes='', paymentConfirmOverpaymentNotes='', resetPaymentConfirmBox=noop, router={refresh:noop};
  function showToast(kind,msg){if(kind==='error') throw Error(msg)}
  ${block(dashboard,'const openConfirmPaymentBox =','const handleKitchenTake =')}
  openConfirmPaymentBox(order,report);
  ${block(dashboard,'const selectedConfirmPaymentExcessUsd =','const getCancelOrderRefundLineUsd =')}
  ${block(dashboard,'const handleConfirmPayment =','const handleRejectPayment =')}
  for (const mode of [previous,destination]) {
    if (mode==='store_fund') { ${choose('store_fund')} }
    else { ${choose('change_given')} }
  }
  if (stale) order.balanceUsd = 2;
  await handleConfirmPayment(order, report);
`;
for (const [name, handler] of Object.entries({ops:runOps, dashboard:runDashboard})) {
  const js = ts.transpileModule('async function run(){' + handler + '}', {
    compilerOptions: { target:ts.ScriptTarget.ES2022 }
  }).outputText;
  for (const destination of ['store_fund','change_given']) {
    test(name + ' sends only the final reviewed destination ' + destination + ' and rejects stale debt', async () => {
      const change = destination === 'change_given';
      const sent: ReturnType<typeof command.buildPaymentConfirmationCommand>[] = [];
      function run(stale: boolean) {
        const scope = { ...command, parseDecimalInput, paymentRateCoveragePreview, destination, stale,
          previous: change ? 'store_fund' : 'change_given', noop:()=>{}, roles:['master'],
          order:{id:10, balanceUsd:0,fxRate:875},
          report:{id:11,currencyCode:'VES',moneyAccountId:3,amount:11200.23,exchangeRate:800,usdEquivalent:14},
          confirmPaymentReportAction: (input:command.PaymentConfirmationInput) => sent.push(command.buildPaymentConfirmationCommand(input)) };
        return new Function(...Object.keys(scope), js + '\nreturn run();')(...Object.values(scope));
      }
      await run(false);
      assert.equal(sent.length,1);
      assert.equal(sent[0].handling,destination);
      assert.equal(sent[0].expectedFullChangeUsd,change ? 14 : undefined);
      assert.equal(sent[0].expectedFullFundUsd,change ? undefined : 14);
      assert.deepEqual(sent[0].changeLines,change ? [{accountId:name==='ops'?4:3,currency:'VES',
        amount:11200.23,rate:800,notes:name==='ops'?'edited':null}] : []);
      await assert.rejects(run(true),/saldo o el destino/);
      assert.equal(sent.length,1);
    });
  }
}
