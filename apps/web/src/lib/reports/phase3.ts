import type {
  LocalEntry,
  LocalExpenseEntry,
  CachedSettlement,
  CachedSettlementPayment,
  CachedStatement,
} from '$lib/db';

/**
 * Plan 026 Step 3 (CLT-T-130): pure multi-period report, cash-flow and bank
 * reconciliation aggregators.
 *
 * Every monetary value stays in integer `bigint` poisha (Rule 2). Active
 * entries include local `pending` rows exactly like `/reports` does, and
 * strictly exclude `voided`, `superseded` and server-`rejected` rows.
 */

export interface FeeHeadLookup {
  code: string;
  name: string;
  sort_order?: number | undefined;
}

export interface ExpenseHeadLookup {
  code: string;
  name: string;
  sort_order?: number | undefined;
}

export interface MethodLookup {
  code: string;
  name: string;
  display_order?: number | undefined;
}

export interface PayableLookup {
  kind: 'vat' | 'method_charge' | 'commission';
  name?: string | undefined;
  code?: string | undefined;
}

export interface RevenueByTypeRow {
  key: string;
  feeHeadId: string | null;
  code: string;
  name: string;
  count: number;
  grossPoisha: bigint;
  vatPoisha: bigint;
  commissionPoisha: bigint;
  businessChargePoisha: bigint;
  customerChargePoisha: bigint;
  netPoisha: bigint;
  overrideCount: number;
}

export interface RevenueByTypeTotals {
  count: number;
  grossPoisha: bigint;
  vatPoisha: bigint;
  commissionPoisha: bigint;
  businessChargePoisha: bigint;
  customerChargePoisha: bigint;
  netPoisha: bigint;
  overrideCount: number;
}

export interface RevenueByTypeReport {
  rows: RevenueByTypeRow[];
  totals: RevenueByTypeTotals;
}

export interface ExpenseByTypeRow {
  expenseHeadId: string;
  code: string;
  name: string;
  count: number;
  amountPoisha: bigint;
  vatPoisha: bigint;
  chargePoisha: bigint;
  totalOutflowPoisha: bigint;
}

export interface ExpenseByTypeTotals {
  count: number;
  amountPoisha: bigint;
  vatPoisha: bigint;
  chargePoisha: bigint;
  totalOutflowPoisha: bigint;
}

export interface StatutoryDeductions {
  vatAccruedPoisha: bigint;
  commissionAccruedPoisha: bigint;
  businessChargeAccruedPoisha: bigint;
}

export interface ExpenseByTypeReport {
  rows: ExpenseByTypeRow[];
  totals: ExpenseByTypeTotals;
  deductions: StatutoryDeductions;
}

export interface MethodInflowRow {
  methodId: string;
  methodCode: string;
  methodName: string;
  amountPoisha: bigint;
}

export interface CashFlowMonthRow {
  month: string;
  byMethod: MethodInflowRow[];
  totalInflowPoisha: bigint;
  expenseOutflowPoisha: bigint;
  vatPaidPoisha: bigint;
  methodChargePaidPoisha: bigint;
  commissionPaidPoisha: bigint;
  otherPaidPoisha: bigint;
  totalOutflowPoisha: bigint;
  netCashFlowPoisha: bigint;
}

export interface CashFlowTotals {
  byMethod: MethodInflowRow[];
  totalInflowPoisha: bigint;
  expenseOutflowPoisha: bigint;
  vatPaidPoisha: bigint;
  methodChargePaidPoisha: bigint;
  commissionPaidPoisha: bigint;
  otherPaidPoisha: bigint;
  totalOutflowPoisha: bigint;
  netCashFlowPoisha: bigint;
}

export interface CashFlowSeries {
  months: CashFlowMonthRow[];
  totals: CashFlowTotals;
}

export interface BankReconMethodRow {
  methodId: string;
  methodCode: string;
  methodName: string;
  collectedPoisha: bigint;
  methodChargesPoisha: bigint;
  expectedNetDepositPoisha: bigint;
}

export interface BankReconTotals {
  collectedPoisha: bigint;
  methodChargesPoisha: bigint;
  expectedNetDepositPoisha: bigint;
}

export interface StatementReconCounts {
  total: number;
  open: number;
  reconciled: number;
  superseded: number;
}

export interface PayableSettlementCounts {
  total: number;
  due: number;
  partly_paid: number;
  paid: number;
  overpaid: number;
  not_applicable: number;
}

export interface BankReconSummary {
  byMethod: BankReconMethodRow[];
  totals: BankReconTotals;
  statements: StatementReconCounts;
  settlements: PayableSettlementCounts;
}

function uniqueSortedMonths(months: string[]): string[] {
  return [...new Set(months)].sort();
}

function isActiveEntry(entry: LocalEntry): boolean {
  return entry.status === 'active' && entry.sync_status !== 'rejected';
}

function isActiveExpense(expense: LocalExpenseEntry): boolean {
  return expense.status === 'active' && expense.sync_status !== 'rejected';
}

function emptyRevenueTotals(): RevenueByTypeTotals {
  return {
    count: 0,
    grossPoisha: 0n,
    vatPoisha: 0n,
    commissionPoisha: 0n,
    businessChargePoisha: 0n,
    customerChargePoisha: 0n,
    netPoisha: 0n,
    overrideCount: 0,
  };
}

/**
 * Groups active entries across `months` by `fee_head_id`, with one
 * `'free_text'` bucket for entries that have no fee head.
 */
export function computeRevenueByType(
  entries: LocalEntry[],
  feeHeadsMap: Record<string, FeeHeadLookup>,
  months: string[],
): RevenueByTypeReport {
  const monthSet = new Set(uniqueSortedMonths(months));
  const totals = emptyRevenueTotals();
  const buckets = new Map<
    string,
    {
      feeHeadId: string | null;
      code: string;
      name: string;
      sortOrder: number;
    } & RevenueByTypeTotals
  >();

  for (const entry of entries) {
    if (!isActiveEntry(entry)) continue;
    if (!monthSet.has(entry.entry_date.slice(0, 7))) continue;

    const feeHeadId = entry.fee_head_id ?? null;
    const key = feeHeadId ?? 'free_text';
    let bucket = buckets.get(key);
    if (!bucket) {
      const head = feeHeadId ? feeHeadsMap[feeHeadId] : undefined;
      bucket = {
        feeHeadId,
        code: feeHeadId ? (head?.code ?? feeHeadId) : 'free_text',
        name: feeHeadId ? (head?.name ?? feeHeadId) : 'Free-text / Other',
        sortOrder: feeHeadId ? (head?.sort_order ?? 1000) : 2000,
        ...emptyRevenueTotals(),
      };
      buckets.set(key, bucket);
    }

    const gross = BigInt(entry.gross_poisha);
    const vat = BigInt(entry.vat_poisha);
    const commission = BigInt(entry.commission_poisha);
    const businessCharge = BigInt(entry.business_charge_poisha);
    const customerCharge = BigInt(entry.customer_charge_poisha);
    const net = BigInt(entry.net_poisha);
    const override = entry.fee_amount_override_reason ? 1 : 0;

    bucket.count += 1;
    bucket.grossPoisha += gross;
    bucket.vatPoisha += vat;
    bucket.commissionPoisha += commission;
    bucket.businessChargePoisha += businessCharge;
    bucket.customerChargePoisha += customerCharge;
    bucket.netPoisha += net;
    bucket.overrideCount += override;

    totals.count += 1;
    totals.grossPoisha += gross;
    totals.vatPoisha += vat;
    totals.commissionPoisha += commission;
    totals.businessChargePoisha += businessCharge;
    totals.customerChargePoisha += customerCharge;
    totals.netPoisha += net;
    totals.overrideCount += override;
  }

  const rows: RevenueByTypeRow[] = [...buckets.entries()]
    .sort(
      ([, left], [, right]) =>
        left.sortOrder - right.sortOrder ||
        left.name.localeCompare(right.name) ||
        left.code.localeCompare(right.code),
    )
    .map(([key, bucket]) => ({
      key,
      feeHeadId: bucket.feeHeadId,
      code: bucket.code,
      name: bucket.name,
      count: bucket.count,
      grossPoisha: bucket.grossPoisha,
      vatPoisha: bucket.vatPoisha,
      commissionPoisha: bucket.commissionPoisha,
      businessChargePoisha: bucket.businessChargePoisha,
      customerChargePoisha: bucket.customerChargePoisha,
      netPoisha: bucket.netPoisha,
      overrideCount: bucket.overrideCount,
    }));

  return { rows, totals };
}

/**
 * Groups active expenses across `months` by `expense_head_id`, and computes
 * statutory/franchise deductions accrued in active `entries` over the same
 * months (VAT, BRAC Kumon commission and business-borne method charges).
 */
export function computeExpenseByType(
  expenses: LocalExpenseEntry[],
  expenseHeadsMap: Record<string, ExpenseHeadLookup>,
  entries: LocalEntry[],
  months: string[],
): ExpenseByTypeReport {
  const monthSet = new Set(uniqueSortedMonths(months));
  const totals: ExpenseByTypeTotals = {
    count: 0,
    amountPoisha: 0n,
    vatPoisha: 0n,
    chargePoisha: 0n,
    totalOutflowPoisha: 0n,
  };
  const deductions: StatutoryDeductions = {
    vatAccruedPoisha: 0n,
    commissionAccruedPoisha: 0n,
    businessChargeAccruedPoisha: 0n,
  };
  const buckets = new Map<
    string,
    { code: string; name: string; sortOrder: number } & ExpenseByTypeRow
  >();

  for (const expense of expenses) {
    if (!isActiveExpense(expense)) continue;
    if (!monthSet.has(expense.entry_date.slice(0, 7))) continue;

    const head = expenseHeadsMap[expense.expense_head_id];
    let bucket = buckets.get(expense.expense_head_id);
    if (!bucket) {
      bucket = {
        expenseHeadId: expense.expense_head_id,
        code: head?.code ?? expense.expense_head_id,
        name: head?.name ?? expense.expense_head_id,
        sortOrder: head?.sort_order ?? 1000,
        count: 0,
        amountPoisha: 0n,
        vatPoisha: 0n,
        chargePoisha: 0n,
        totalOutflowPoisha: 0n,
      };
      buckets.set(expense.expense_head_id, bucket);
    }

    const amount = BigInt(expense.amount_poisha);
    const vat = BigInt(expense.vat_poisha);
    const charge = BigInt(expense.charge_poisha);
    const outflow = BigInt(expense.total_outflow_poisha);

    bucket.count += 1;
    bucket.amountPoisha += amount;
    bucket.vatPoisha += vat;
    bucket.chargePoisha += charge;
    bucket.totalOutflowPoisha += outflow;

    totals.count += 1;
    totals.amountPoisha += amount;
    totals.vatPoisha += vat;
    totals.chargePoisha += charge;
    totals.totalOutflowPoisha += outflow;
  }

  for (const entry of entries) {
    if (!isActiveEntry(entry)) continue;
    if (!monthSet.has(entry.entry_date.slice(0, 7))) continue;
    deductions.vatAccruedPoisha += BigInt(entry.vat_poisha);
    deductions.commissionAccruedPoisha += BigInt(entry.commission_poisha);
    deductions.businessChargeAccruedPoisha += BigInt(entry.business_charge_poisha);
  }

  const rows: ExpenseByTypeRow[] = [...buckets.values()]
    .sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        left.name.localeCompare(right.name) ||
        left.code.localeCompare(right.code),
    )
    .map((bucket) => ({
      expenseHeadId: bucket.expenseHeadId,
      code: bucket.code,
      name: bucket.name,
      count: bucket.count,
      amountPoisha: bucket.amountPoisha,
      vatPoisha: bucket.vatPoisha,
      chargePoisha: bucket.chargePoisha,
      totalOutflowPoisha: bucket.totalOutflowPoisha,
    }));

  return { rows, totals, deductions };
}

function compareMethodRows(
  left: { methodId: string; methodCode: string; methodName: string },
  right: { methodId: string; methodCode: string; methodName: string },
  methodsMap: Record<string, MethodLookup>,
): number {
  const leftOrder = methodsMap[left.methodId]?.display_order ?? 1000;
  const rightOrder = methodsMap[right.methodId]?.display_order ?? 1000;
  return (
    leftOrder - rightOrder ||
    left.methodCode.localeCompare(right.methodCode) ||
    left.methodId.localeCompare(right.methodId)
  );
}

function methodMeta(methodsMap: Record<string, MethodLookup>, methodId: string) {
  const method = methodsMap[methodId];
  return {
    methodId,
    methodCode: method?.code ?? methodId,
    methodName: method?.name ?? methodId,
  };
}

/**
 * Monthly cash-flow series plus period totals.
 *
 * - Inflows: active `entries.gross_poisha`, grouped by payment method.
 * - Outflows: operating expenses (`amount_poisha + charge_poisha`) plus the
 *   net actual settlement payments (`is_reversal` subtracts), grouped by
 *   payable kind (`vat`, `method_charge`, `commission`).
 * - Net cash flow: `totalInflowPoisha - totalOutflowPoisha`, signed; opening
 *   cash balance is not tracked in v1 (Plan 026 §1).
 */
export function computeCashFlowSeries(
  entries: LocalEntry[],
  expenses: LocalExpenseEntry[],
  settlements: CachedSettlement[],
  settlementPayments: CachedSettlementPayment[],
  payablesMap: Record<string, PayableLookup>,
  methodsMap: Record<string, MethodLookup>,
  months: string[],
): CashFlowSeries {
  const orderedMonths = uniqueSortedMonths(months);
  const monthSet = new Set(orderedMonths);
  const settlementById = new Map(settlements.map((settlement) => [settlement.id, settlement]));

  interface MonthAccumulator {
    inflowByMethod: Map<string, bigint>;
    expenseOutflowPoisha: bigint;
    vatPaidPoisha: bigint;
    methodChargePaidPoisha: bigint;
    commissionPaidPoisha: bigint;
    otherPaidPoisha: bigint;
  }

  const makeAccumulator = (): MonthAccumulator => ({
    inflowByMethod: new Map<string, bigint>(),
    expenseOutflowPoisha: 0n,
    vatPaidPoisha: 0n,
    methodChargePaidPoisha: 0n,
    commissionPaidPoisha: 0n,
    otherPaidPoisha: 0n,
  });

  const byMonth = new Map<string, MonthAccumulator>();
  for (const month of orderedMonths) {
    byMonth.set(month, makeAccumulator());
  }

  for (const entry of entries) {
    if (!isActiveEntry(entry)) continue;
    const month = entry.entry_date.slice(0, 7);
    if (!monthSet.has(month)) continue;
    const acc = byMonth.get(month);
    if (!acc) continue;
    const current = acc.inflowByMethod.get(entry.method_id) ?? 0n;
    acc.inflowByMethod.set(entry.method_id, current + BigInt(entry.gross_poisha));
  }

  for (const expense of expenses) {
    if (!isActiveExpense(expense)) continue;
    const month = expense.entry_date.slice(0, 7);
    if (!monthSet.has(month)) continue;
    const acc = byMonth.get(month);
    if (!acc) continue;
    acc.expenseOutflowPoisha += BigInt(expense.amount_poisha) + BigInt(expense.charge_poisha);
  }

  for (const payment of settlementPayments) {
    const month = payment.paid_on.slice(0, 7);
    if (!monthSet.has(month)) continue;
    const acc = byMonth.get(month);
    if (!acc) continue;

    const settlement = settlementById.get(payment.settlement_id);
    // A payment in this month can settle an earlier month's liability, so the
    // caller must pass settlements beyond the report months. If the settlement
    // is still missing, count the outflow as other instead of dropping it.
    const payable = settlement ? payablesMap[settlement.payable_id] : undefined;
    const raw = BigInt(payment.amount_poisha);
    const abs = raw < 0n ? -raw : raw;
    const signed = payment.is_reversal ? -abs : raw;

    if (payable?.kind === 'vat') {
      acc.vatPaidPoisha += signed;
    } else if (payable?.kind === 'commission') {
      acc.commissionPaidPoisha += signed;
    } else if (payable?.kind === 'method_charge') {
      acc.methodChargePaidPoisha += signed;
    } else {
      acc.otherPaidPoisha += signed;
    }
  }

  const periodByMethod = new Map<string, bigint>();
  const totals: CashFlowTotals = {
    byMethod: [],
    totalInflowPoisha: 0n,
    expenseOutflowPoisha: 0n,
    vatPaidPoisha: 0n,
    methodChargePaidPoisha: 0n,
    commissionPaidPoisha: 0n,
    otherPaidPoisha: 0n,
    totalOutflowPoisha: 0n,
    netCashFlowPoisha: 0n,
  };

  const rows: CashFlowMonthRow[] = orderedMonths.map((month) => {
    const acc = byMonth.get(month) ?? makeAccumulator();
    const byMethod: MethodInflowRow[] = [...acc.inflowByMethod.entries()]
      .map(([methodId, amountPoisha]) => ({ ...methodMeta(methodsMap, methodId), amountPoisha }))
      .sort((left, right) => compareMethodRows(left, right, methodsMap));

    let totalInflowPoisha = 0n;
    for (const methodRow of byMethod) {
      totalInflowPoisha += methodRow.amountPoisha;
      periodByMethod.set(
        methodRow.methodId,
        (periodByMethod.get(methodRow.methodId) ?? 0n) + methodRow.amountPoisha,
      );
    }

    const settlementOutflow =
      acc.vatPaidPoisha +
      acc.methodChargePaidPoisha +
      acc.commissionPaidPoisha +
      acc.otherPaidPoisha;
    const totalOutflowPoisha = acc.expenseOutflowPoisha + settlementOutflow;

    totals.totalInflowPoisha += totalInflowPoisha;
    totals.expenseOutflowPoisha += acc.expenseOutflowPoisha;
    totals.vatPaidPoisha += acc.vatPaidPoisha;
    totals.methodChargePaidPoisha += acc.methodChargePaidPoisha;
    totals.commissionPaidPoisha += acc.commissionPaidPoisha;
    totals.otherPaidPoisha += acc.otherPaidPoisha;
    totals.totalOutflowPoisha += totalOutflowPoisha;

    return {
      month,
      byMethod,
      totalInflowPoisha,
      expenseOutflowPoisha: acc.expenseOutflowPoisha,
      vatPaidPoisha: acc.vatPaidPoisha,
      methodChargePaidPoisha: acc.methodChargePaidPoisha,
      commissionPaidPoisha: acc.commissionPaidPoisha,
      otherPaidPoisha: acc.otherPaidPoisha,
      totalOutflowPoisha,
      netCashFlowPoisha: totalInflowPoisha - totalOutflowPoisha,
    };
  });

  totals.byMethod = [...periodByMethod.entries()]
    .map(([methodId, amountPoisha]) => ({ ...methodMeta(methodsMap, methodId), amountPoisha }))
    .sort((left, right) => compareMethodRows(left, right, methodsMap));
  totals.netCashFlowPoisha = totals.totalInflowPoisha - totals.totalOutflowPoisha;

  return { months: rows, totals };
}

/**
 * Per-method bank/MFS reconciliation summary plus statement and payable
 * settlement status counts across the selected months.
 */
export function computeBankReconSummary(
  entries: LocalEntry[],
  settlements: CachedSettlement[],
  statements: CachedStatement[],
  _payables: PayableLookup[] | Record<string, PayableLookup>,
  methodsMap: Record<string, MethodLookup>,
  months: string[],
): BankReconSummary {
  const monthSet = new Set(uniqueSortedMonths(months));

  interface MethodBucket {
    methodId: string;
    methodCode: string;
    methodName: string;
    collectedPoisha: bigint;
    methodChargesPoisha: bigint;
  }

  const methodBuckets = new Map<string, MethodBucket>();
  for (const methodId of Object.keys(methodsMap)) {
    const meta = methodMeta(methodsMap, methodId);
    methodBuckets.set(methodId, {
      ...meta,
      collectedPoisha: 0n,
      methodChargesPoisha: 0n,
    });
  }

  for (const entry of entries) {
    if (!isActiveEntry(entry)) continue;
    if (!monthSet.has(entry.entry_date.slice(0, 7))) continue;
    let bucket = methodBuckets.get(entry.method_id);
    if (!bucket) {
      bucket = {
        ...methodMeta(methodsMap, entry.method_id),
        collectedPoisha: 0n,
        methodChargesPoisha: 0n,
      };
      methodBuckets.set(entry.method_id, bucket);
    }
    bucket.collectedPoisha += BigInt(entry.gross_poisha);
    bucket.methodChargesPoisha += BigInt(entry.business_charge_poisha);
  }

  const byMethod: BankReconMethodRow[] = [...methodBuckets.values()]
    .sort((left, right) => compareMethodRows(left, right, methodsMap))
    .map((bucket) => ({
      methodId: bucket.methodId,
      methodCode: bucket.methodCode,
      methodName: bucket.methodName,
      collectedPoisha: bucket.collectedPoisha,
      methodChargesPoisha: bucket.methodChargesPoisha,
      expectedNetDepositPoisha: bucket.collectedPoisha - bucket.methodChargesPoisha,
    }));

  const totals: BankReconTotals = {
    collectedPoisha: 0n,
    methodChargesPoisha: 0n,
    expectedNetDepositPoisha: 0n,
  };
  for (const row of byMethod) {
    totals.collectedPoisha += row.collectedPoisha;
    totals.methodChargesPoisha += row.methodChargesPoisha;
    totals.expectedNetDepositPoisha += row.expectedNetDepositPoisha;
  }

  const statementCounts: StatementReconCounts = {
    total: 0,
    open: 0,
    reconciled: 0,
    superseded: 0,
  };
  for (const statement of statements) {
    if (!monthSet.has(statement.month.slice(0, 7))) continue;
    statementCounts.total += 1;
    if (statement.status === 'open') statementCounts.open += 1;
    else if (statement.status === 'reconciled') statementCounts.reconciled += 1;
    else if (statement.status === 'superseded') statementCounts.superseded += 1;
  }

  const settlementCounts: PayableSettlementCounts = {
    total: 0,
    due: 0,
    partly_paid: 0,
    paid: 0,
    overpaid: 0,
    not_applicable: 0,
  };
  for (const settlement of settlements) {
    if (!monthSet.has(settlement.month.slice(0, 7))) continue;
    settlementCounts.total += 1;
    if (settlement.status === 'due') settlementCounts.due += 1;
    else if (settlement.status === 'partly_paid') settlementCounts.partly_paid += 1;
    else if (settlement.status === 'paid') settlementCounts.paid += 1;
    else if (settlement.status === 'overpaid') settlementCounts.overpaid += 1;
    else if (settlement.status === 'not_applicable') settlementCounts.not_applicable += 1;
  }

  return { byMethod, totals, statements: statementCounts, settlements: settlementCounts };
}
