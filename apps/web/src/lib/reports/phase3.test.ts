import { describe, it, expect } from 'vitest';
import {
  computeRevenueByType,
  computeExpenseByType,
  computeCashFlowSeries,
  computeBankReconSummary,
  type FeeHeadLookup,
  type ExpenseHeadLookup,
  type MethodLookup,
  type PayableLookup,
} from './phase3';
import type {
  LocalEntry,
  LocalExpenseEntry,
  CachedSettlement,
  CachedSettlementPayment,
  CachedStatement,
} from '$lib/db';

function entry(overrides: Partial<LocalEntry>): LocalEntry {
  return {
    id: 'entry-1',
    entry_date: '2026-10-05',
    customer_name: 'Test Student',
    sub_qty: 1,
    method_id: 'm-bkash',
    gross_poisha: '100000',
    vat_poisha: '0',
    commission_poisha: '40000',
    charge_poisha: '1150',
    business_charge_poisha: '1150',
    customer_charge_poisha: '0',
    net_poisha: '58850',
    status: 'active',
    sync_status: 'synced',
    created_by: 'u1',
    created_at: '',
    stale_rates: false,
    rate_profile_id: 'rp1',
    local_id: '#L1',
    ...overrides,
  };
}

function expense(overrides: Partial<LocalExpenseEntry>): LocalExpenseEntry {
  return {
    id: 'exp-1',
    local_id: '#EXP-1',
    expense_head_id: 'h-rent',
    entry_date: '2026-10-03',
    amount_poisha: '500000',
    vat_poisha: '0',
    method_id: 'm-cash',
    charge_poisha: '0',
    total_outflow_poisha: '500000',
    remark: 'Rent',
    status: 'active',
    created_at: '',
    sync_status: 'synced',
    ...overrides,
  };
}

function settlement(overrides: Partial<CachedSettlement>): CachedSettlement {
  return {
    id: 's-1',
    month: '2026-10-01',
    payable_id: 'p-vat',
    expected_poisha: '0',
    paid_poisha: '0',
    status: 'due',
    ...overrides,
  };
}

function payment(overrides: Partial<CachedSettlementPayment>): CachedSettlementPayment {
  return {
    id: 'pay-1',
    settlement_id: 's-1',
    amount_poisha: '1000',
    paid_on: '2026-10-10',
    ...overrides,
  };
}

const feeHeads: Record<string, FeeHeadLookup> = {
  'fh-tuition': { code: 'TUITION_1', name: 'Monthly Tuition (1 Sub)', sort_order: 20 },
  'fh-admission': { code: 'ADMISSION', name: 'Admission Fee', sort_order: 10 },
};

const expenseHeads: Record<string, ExpenseHeadLookup> = {
  'h-rent': { code: 'rent', name: 'Rent', sort_order: 10 },
  'h-wasa': { code: 'wasa', name: 'WASA Bill', sort_order: 30 },
};

const methods: Record<string, MethodLookup> = {
  'm-cash': { code: 'cash', name: 'Cash', display_order: 1 },
  'm-bkash': { code: 'bkash', name: 'bKash', display_order: 2 },
  'm-visa': { code: 'visa', name: 'Visa', display_order: 3 },
};

const payables: Record<string, PayableLookup> = {
  'p-vat': { kind: 'vat', name: 'Government VAT' },
  'p-bkash': { kind: 'method_charge', name: 'bKash Charge' },
  'p-commission': { kind: 'commission', name: 'BRAC Kumon Commission' },
};

describe('Phase 3 Revenue by Type aggregator', () => {
  it('groups active entries by fee head and free text, and excludes voided/superseded/rejected rows', () => {
    const entries: LocalEntry[] = [
      entry({ id: '1', fee_head_id: 'fh-tuition', gross_poisha: '200000', vat_poisha: '0' }),
      entry({
        id: '2',
        fee_head_id: 'fh-tuition',
        entry_date: '2026-09-20',
        gross_poisha: '100000',
        commission_poisha: '40000',
        fee_amount_override_reason: 'Sibling discount',
      }),
      entry({ id: '3', fee_head_id: 'fh-admission', gross_poisha: '50000' }),
      entry({ id: '4', gross_poisha: '80000' }), // free text
      entry({ id: '5', fee_head_id: 'fh-tuition', status: 'voided' }),
      entry({ id: '6', fee_head_id: 'fh-tuition', status: 'superseded' }),
      entry({ id: '7', fee_head_id: 'fh-tuition', sync_status: 'rejected' }),
      entry({
        id: '8',
        fee_head_id: 'fh-tuition',
        sync_status: 'pending',
        gross_poisha: '10000',
        commission_poisha: '4000',
        charge_poisha: '115',
        business_charge_poisha: '115',
        net_poisha: '5885',
      }),
    ];

    const report = computeRevenueByType(entries, feeHeads, ['2026-09', '2026-10']);

    expect(report.rows.map((row) => row.key)).toEqual(['fh-admission', 'fh-tuition', 'free_text']);
    const tuition = report.rows.find((row) => row.key === 'fh-tuition');
    expect(tuition?.count).toBe(3); // pending row is included
    expect(tuition?.grossPoisha).toBe(310000n);
    expect(tuition?.commissionPoisha).toBe(84000n);
    expect(tuition?.overrideCount).toBe(1);
    expect(tuition?.netPoisha).toBe(58850n * 2n + 5885n);

    const freeText = report.rows.find((row) => row.key === 'free_text');
    expect(freeText?.feeHeadId).toBeNull();
    expect(freeText?.name).toBe('Free-text / Other');
    expect(freeText?.grossPoisha).toBe(80000n);

    expect(report.totals.count).toBe(5);
    expect(report.totals.grossPoisha).toBe(440000n);
    expect(report.totals.overrideCount).toBe(1);
    expect(typeof report.totals.grossPoisha).toBe('bigint');

    // Excluded rows never contribute even when the month matches.
    const filtered = computeRevenueByType(entries, feeHeads, ['2026-10']);
    expect(filtered.totals.count).toBe(4);
    expect(filtered.totals.grossPoisha).toBe(340000n);
  });
});

describe('Phase 3 Expense by Type aggregator', () => {
  it('groups active expenses and excludes voided/superseded/rejected rows', () => {
    const expenses: LocalExpenseEntry[] = [
      expense({
        id: 'e1',
        amount_poisha: '500000',
        charge_poisha: '0',
        total_outflow_poisha: '500000',
      }),
      expense({
        id: 'e2',
        expense_head_id: 'h-wasa',
        amount_poisha: '100000',
        vat_poisha: '5000',
        charge_poisha: '500',
        total_outflow_poisha: '100500',
        sync_status: 'pending',
      }),
      expense({ id: 'e3', status: 'voided', amount_poisha: '999999' }),
      expense({ id: 'e4', status: 'superseded', amount_poisha: '999999' }),
      expense({ id: 'e5', sync_status: 'rejected', amount_poisha: '999999' }),
      expense({ id: 'e6', entry_date: '2026-09-01', amount_poisha: '1000' }),
    ];
    const entries: LocalEntry[] = [
      entry({ id: 'a', fee_head_id: 'fh-tuition' }),
      entry({ id: 'b', fee_head_id: 'fh-tuition', status: 'voided', vat_poisha: '9' }),
      entry({ id: 'c', fee_head_id: 'fh-tuition', sync_status: 'rejected', vat_poisha: '9' }),
    ];

    const report = computeExpenseByType(expenses, expenseHeads, entries, ['2026-10']);

    expect(report.rows.map((row) => row.code)).toEqual(['rent', 'wasa']);
    const wasa = report.rows.find((row) => row.code === 'wasa');
    expect(wasa?.count).toBe(1);
    expect(wasa?.vatPoisha).toBe(5000n);
    expect(wasa?.totalOutflowPoisha).toBe(100500n);

    expect(report.totals.count).toBe(2);
    expect(report.totals.amountPoisha).toBe(600000n);
    expect(report.totals.vatPoisha).toBe(5000n);
    expect(report.totals.chargePoisha).toBe(500n);
    expect(report.totals.totalOutflowPoisha).toBe(600500n);

    // Accrued deductions include active entries only.
    expect(report.deductions.vatAccruedPoisha).toBe(0n);
    expect(report.deductions.commissionAccruedPoisha).toBe(40000n);
    expect(report.deductions.businessChargeAccruedPoisha).toBe(1150n);
  });
});

describe('Phase 3 Cash Flow series', () => {
  it('includes pending entries, excludes inactive rows, subtracts reversals, and returns signed net cash flow', () => {
    const entries: LocalEntry[] = [
      entry({ id: '1', entry_date: '2026-10-01', method_id: 'm-cash', gross_poisha: '300000' }),
      entry({ id: '2', entry_date: '2026-10-02', method_id: 'm-bkash', gross_poisha: '590900' }),
      entry({
        id: '3',
        entry_date: '2026-10-03',
        method_id: 'm-bkash',
        gross_poisha: '100000',
        status: 'voided',
      }),
      entry({
        id: '4',
        entry_date: '2026-10-04',
        method_id: 'm-bkash',
        gross_poisha: '100000',
        sync_status: 'rejected',
      }),
      entry({
        id: '5',
        entry_date: '2026-10-05',
        method_id: 'm-visa',
        gross_poisha: '200000',
        sync_status: 'pending',
      }),
    ];
    const expenses: LocalExpenseEntry[] = [
      expense({
        id: 'e1',
        entry_date: '2026-10-06',
        amount_poisha: '500000',
        charge_poisha: '2500',
        total_outflow_poisha: '502500',
      }),
      expense({ id: 'e2', entry_date: '2026-10-07', amount_poisha: '1000', status: 'voided' }),
      expense({
        id: 'e3',
        entry_date: '2026-10-08',
        amount_poisha: '1000',
        sync_status: 'rejected',
      }),
    ];
    const settlements: CachedSettlement[] = [
      settlement({ id: 'st-vat', payable_id: 'p-vat' }),
      settlement({ id: 'st-method', payable_id: 'p-bkash' }),
      settlement({ id: 'st-commission', payable_id: 'p-commission' }),
    ];
    const payments: CachedSettlementPayment[] = [
      payment({
        id: 'pay-vat',
        settlement_id: 'st-vat',
        amount_poisha: '30000',
        paid_on: '2026-10-11',
      }),
      payment({
        id: 'pay-vat-rev',
        settlement_id: 'st-vat',
        amount_poisha: '10000',
        paid_on: '2026-10-12',
        is_reversal: true,
      }),
      payment({
        id: 'pay-bkash',
        settlement_id: 'st-method',
        amount_poisha: '1150',
        paid_on: '2026-10-13',
      }),
      payment({
        id: 'pay-commission',
        settlement_id: 'st-commission',
        amount_poisha: '400000',
        paid_on: '2026-10-14',
      }),
      payment({
        id: 'pay-sept',
        settlement_id: 'st-vat',
        amount_poisha: '99999',
        paid_on: '2026-09-30',
      }),
    ];

    const series = computeCashFlowSeries(
      entries,
      expenses,
      settlements,
      payments,
      payables,
      methods,
      ['2026-09', '2026-10'],
    );

    expect(series.months.map((row) => row.month)).toEqual(['2026-09', '2026-10']);
    const october = series.months[1]!;
    expect(october.byMethod).toEqual([
      { methodId: 'm-cash', methodCode: 'cash', methodName: 'Cash', amountPoisha: 300000n },
      { methodId: 'm-bkash', methodCode: 'bkash', methodName: 'bKash', amountPoisha: 590900n },
      { methodId: 'm-visa', methodCode: 'visa', methodName: 'Visa', amountPoisha: 200000n },
    ]);
    expect(october.totalInflowPoisha).toBe(1090900n);
    expect(october.expenseOutflowPoisha).toBe(502500n);
    expect(october.vatPaidPoisha).toBe(20000n);
    expect(october.methodChargePaidPoisha).toBe(1150n);
    expect(october.commissionPaidPoisha).toBe(400000n);
    expect(october.totalOutflowPoisha).toBe(923650n);
    expect(october.netCashFlowPoisha).toBe(167250n);

    expect(series.totals.totalInflowPoisha).toBe(1090900n);
    // October outflow 923,650 plus September's 99,999 payment.
    expect(series.totals.totalOutflowPoisha).toBe(1023649n);
    expect(series.totals.netCashFlowPoisha).toBe(67251n);
    // September holds only the payment, no entries or expenses.
    expect(series.months[0]?.netCashFlowPoisha).toBe(-99999n);
    expect(typeof series.months[0]?.netCashFlowPoisha).toBe('bigint');

    // Period totals equal the sum of the monthly rows (bigint parity).
    const sumInflow = series.months.reduce((acc, row) => acc + row.totalInflowPoisha, 0n);
    const sumOutflow = series.months.reduce((acc, row) => acc + row.totalOutflowPoisha, 0n);
    expect(series.totals.totalInflowPoisha).toBe(sumInflow);
    expect(series.totals.totalOutflowPoisha).toBe(sumOutflow);
  });

  it('returns a negative net cash flow when outflows exceed inflows', () => {
    const entries = [entry({ id: '1', entry_date: '2026-10-01', gross_poisha: '10000' })];
    const expenses = [
      expense({
        id: 'e1',
        entry_date: '2026-10-02',
        amount_poisha: '50000',
        charge_poisha: '0',
        total_outflow_poisha: '50000',
      }),
    ];
    const series = computeCashFlowSeries(entries, expenses, [], [], payables, methods, ['2026-10']);
    expect(series.totals.netCashFlowPoisha).toBe(-40000n);
    expect(series.months[0]?.netCashFlowPoisha).toBe(-40000n);
  });

  it('resolves payments for earlier-month settlements and never drops an unknown settlement', () => {
    // September settlements, October payments: only October is selected.
    const settlements: CachedSettlement[] = [
      settlement({ id: 'st-sept-vat', month: '2026-09-01', payable_id: 'p-vat' }),
      settlement({ id: 'st-sept-comm', month: '2026-09-01', payable_id: 'p-commission' }),
    ];
    const payments: CachedSettlementPayment[] = [
      payment({
        id: 'pay-oct-vat',
        settlement_id: 'st-sept-vat',
        amount_poisha: '50000',
        paid_on: '2026-10-05',
      }),
      payment({
        id: 'pay-oct-comm',
        settlement_id: 'st-sept-comm',
        amount_poisha: '120000',
        paid_on: '2026-10-06',
      }),
      payment({
        id: 'pay-unknown',
        settlement_id: 'st-missing',
        amount_poisha: '7000',
        paid_on: '2026-10-07',
      }),
    ];

    const series = computeCashFlowSeries([], [], settlements, payments, payables, methods, [
      '2026-10',
    ]);
    const october = series.months[0]!;
    expect(october.vatPaidPoisha).toBe(50000n);
    expect(october.commissionPaidPoisha).toBe(120000n);
    expect(october.otherPaidPoisha).toBe(7000n);
    expect(october.totalOutflowPoisha).toBe(177000n);
    expect(series.totals.totalOutflowPoisha).toBe(177000n);
  });
});

describe('Phase 3 Bank & Statement Reconciliation summary', () => {
  it('summarizes collected, method charges, expected net deposit, statements and settlement statuses', () => {
    const entries: LocalEntry[] = [
      entry({
        id: '1',
        method_id: 'm-cash',
        gross_poisha: '300000',
        business_charge_poisha: '0',
        entry_date: '2026-10-01',
      }),
      entry({
        id: '2',
        method_id: 'm-bkash',
        gross_poisha: '590900',
        business_charge_poisha: '6795',
        entry_date: '2026-10-02',
      }),
      entry({
        id: '3',
        method_id: 'm-bkash',
        gross_poisha: '200000',
        business_charge_poisha: '2300',
        entry_date: '2026-10-03',
      }),
      entry({ id: '4', method_id: 'm-bkash', gross_poisha: '999999', status: 'voided' }),
      entry({ id: '5', method_id: 'm-bkash', gross_poisha: '999999', sync_status: 'rejected' }),
      entry({
        id: '6',
        method_id: 'm-visa',
        gross_poisha: '500000',
        business_charge_poisha: '7500',
        entry_date: '2026-09-15',
      }),
    ];
    const settlements: CachedSettlement[] = [
      settlement({ id: 's1', payable_id: 'p-vat', status: 'due' }),
      settlement({ id: 's2', payable_id: 'p-vat', month: '2026-09-01', status: 'paid' }),
      settlement({ id: 's3', payable_id: 'p-bkash', status: 'partly_paid' }),
      settlement({ id: 's4', payable_id: 'p-commission', status: 'overpaid' }),
      settlement({ id: 's5', payable_id: 'p-vat', month: '2026-08-01', status: 'due' }),
    ];
    const statements: CachedStatement[] = [
      {
        id: 'st1',
        month: '2026-10-01',
        kind: 'single_payable',
        source: 'manual_total',
        status: 'open',
      },
      {
        id: 'st2',
        month: '2026-10-01',
        kind: 'combined_card',
        source: 'file',
        status: 'reconciled',
      },
      {
        id: 'st3',
        month: '2026-09-01',
        kind: 'single_payable',
        source: 'manual_total',
        status: 'open',
      },
      {
        id: 'st4',
        month: '2026-08-01',
        kind: 'single_payable',
        source: 'manual_total',
        status: 'open',
      },
    ];

    const summary = computeBankReconSummary(
      entries,
      settlements,
      statements,
      Object.values(payables),
      methods,
      ['2026-09', '2026-10'],
    );

    expect(summary.byMethod.map((row) => row.methodCode)).toEqual(['cash', 'bkash', 'visa']);
    const bkash = summary.byMethod.find((row) => row.methodCode === 'bkash');
    expect(bkash?.collectedPoisha).toBe(790900n);
    expect(bkash?.methodChargesPoisha).toBe(9095n);
    expect(bkash?.expectedNetDepositPoisha).toBe(781805n);
    const visa = summary.byMethod.find((row) => row.methodCode === 'visa');
    expect(visa?.collectedPoisha).toBe(500000n);
    expect(visa?.methodChargesPoisha).toBe(7500n);

    expect(summary.totals.collectedPoisha).toBe(1590900n);
    expect(summary.totals.methodChargesPoisha).toBe(16595n);
    expect(summary.totals.expectedNetDepositPoisha).toBe(1574305n);

    expect(summary.statements).toEqual({ total: 3, open: 2, reconciled: 1, superseded: 0 });
    expect(summary.settlements).toEqual({
      total: 4,
      due: 1,
      partly_paid: 1,
      paid: 1,
      overpaid: 1,
      not_applicable: 0,
    });

    // August rows are outside the selected months.
    const octoberOnly = computeBankReconSummary(
      entries,
      settlements,
      statements,
      Object.values(payables),
      methods,
      ['2026-10'],
    );
    expect(octoberOnly.statements.open).toBe(1);
    expect(octoberOnly.statements.reconciled).toBe(1);
    expect(octoberOnly.settlements.total).toBe(3);
    expect(octoberOnly.byMethod.find((row) => row.methodCode === 'visa')?.collectedPoisha).toBe(0n);
  });
});
