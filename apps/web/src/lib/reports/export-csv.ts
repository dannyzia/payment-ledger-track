import type { LocalEntry, CachedPaymentMethod } from '$lib/db';
import type {
  RevenueByTypeReport,
  ExpenseByTypeReport,
  CashFlowSeries,
  BankReconSummary,
} from './phase3';

/**
 * Escapes CSV field per RFC 4180 and protects against CSV formula injection.
 * If value begins with =, +, -, @, \t, or \r, prepends a single quote (').
 * Wraps in double quotes if the field contains comma, quote, newline, or carriage return,
 * escaping internal quotes as "".
 */
export function escapeCsvField(val: string): string {
  let sanitized = val;
  if (/^[=+\-@\t\r]/.test(sanitized)) {
    sanitized = `'${sanitized}`;
  }
  if (
    sanitized.includes(',') ||
    sanitized.includes('"') ||
    sanitized.includes('\n') ||
    sanitized.includes('\r')
  ) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

/**
 * Formats integer poisha decimal string into an exact 2-decimal fixed point string
 * (e.g. '6795' -> '67.95', '306405' -> '3064.05') without integer truncation or grouping commas.
 */
export function formatPoishaForCsv(poishaStr: string): string {
  const p = BigInt(poishaStr);
  const sign = p < 0n ? '-' : '';
  const abs = p < 0n ? -p : p;
  const taka = abs / 100n;
  const rem = abs % 100n;
  return `${sign}${taka.toString()}.${rem.toString().padStart(2, '0')}`;
}

/**
 * Generates RFC 4180 compliant CSV string from entry records.
 * Prepends UTF-8 BOM (\uFEFF) to prevent Excel Bangla mojibake.
 * Formats full accountant columns and appends a fixed Totals row matching summary cards.
 */
export function formatMonthlyReportCsv(
  entries: LocalEntry[],
  methodsMap: Record<string, CachedPaymentMethod> = {},
): string {
  const headers = [
    'Entry Number',
    'Date',
    'Status',
    'Customer',
    'Sub Qty',
    'Method',
    'Gross (BDT)',
    'VAT Mode',
    'VAT (BDT)',
    'Commission (BDT)',
    'Merchant Fee (BDT)',
    'Customer Fee (BDT)',
    'Net (BDT)',
    'Rate Version',
    'Txn Ref',
    'Notes',
  ];

  let sumQty = 0;
  let sumGross = 0n;
  let sumVat = 0n;
  let sumComm = 0n;
  let sumBizFee = 0n;
  let sumCustFee = 0n;
  let sumNet = 0n;

  const rows = entries.map((e) => {
    const methodName = methodsMap[e.method_id]?.name ?? e.method_id;
    // Authoritative RateSnapshot fields (packages/calc): vat.mode, version (CLT-D-016 alignment)
    const vatMode = e.snapshot?.vat?.mode ?? 'manual';
    const rateVer = e.snapshot?.version !== undefined ? `v${e.snapshot.version}` : 'v1';

    sumQty += e.sub_qty;
    sumGross += BigInt(e.gross_poisha);
    sumVat += BigInt(e.vat_poisha);
    sumComm += BigInt(e.commission_poisha);
    sumBizFee += BigInt(e.business_charge_poisha);
    sumCustFee += BigInt(e.customer_charge_poisha);
    sumNet += BigInt(e.net_poisha);

    return [
      escapeCsvField(e.entry_number ?? e.local_id),
      e.entry_date,
      e.status,
      escapeCsvField(e.customer_name),
      e.sub_qty.toString(),
      escapeCsvField(methodName),
      formatPoishaForCsv(e.gross_poisha),
      vatMode,
      formatPoishaForCsv(e.vat_poisha),
      formatPoishaForCsv(e.commission_poisha),
      formatPoishaForCsv(e.business_charge_poisha),
      formatPoishaForCsv(e.customer_charge_poisha),
      formatPoishaForCsv(e.net_poisha),
      rateVer,
      escapeCsvField(e.txn_ref ?? ''),
      escapeCsvField(e.notes ?? ''),
    ].join(',');
  });

  // Sticky / fixed Totals row matching summary cards exactly (PRD §8.3, §16.3 #2)
  const totalsRow = [
    'TOTALS',
    '',
    '',
    '',
    sumQty.toString(),
    '',
    formatPoishaForCsv(sumGross.toString()),
    '',
    formatPoishaForCsv(sumVat.toString()),
    formatPoishaForCsv(sumComm.toString()),
    formatPoishaForCsv(sumBizFee.toString()),
    formatPoishaForCsv(sumCustFee.toString()),
    formatPoishaForCsv(sumNet.toString()),
    '',
    '',
    '',
  ].join(',');

  // \uFEFF Byte Order Mark for Excel UTF-8 recognition
  return '\uFEFF' + [headers.join(','), ...rows, totalsRow].join('\r\n');
}

/**
 * Minimal structural contract for the Capacitor global (no `any` casts, CLT-D-015 pattern).
 */
interface CapacitorWindow {
  Capacitor?: { isNativePlatform?: () => boolean } | undefined;
}

/**
 * Triggers browser download of monthly report CSV file with delayed URL revocation
 * and mobile platform branch.
 */
export function exportMonthlyReportCsv(
  entries: LocalEntry[],
  month: string,
  methodsMap: Record<string, CachedPaymentMethod> = {},
): void {
  // Mobile / Capacitor platform branch (Plan 019 handoff)
  if (
    typeof window !== 'undefined' &&
    (window as unknown as CapacitorWindow).Capacitor?.isNativePlatform?.()
  ) {
    console.info('[Export CSV] Delegating to Capacitor Filesystem/Share plugin in Plan 019');
  }

  const csvContent = formatMonthlyReportCsv(entries, methodsMap);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `monthly-statement-${month}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Delayed revocation ensures Safari and WebKit complete download before memory release
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Plan 026 Step 3 (CLT-T-130): data needed by the multi-section report exports. */
export interface Phase3ReportExportData {
  periodLabel: string;
  revenue: RevenueByTypeReport;
  expenses: ExpenseByTypeReport;
  cashFlow: CashFlowSeries;
  bankRecon: BankReconSummary;
}

function row(cells: string[]): string {
  return cells.map((cell) => escapeCsvField(cell)).join(',');
}

function money(value: bigint): string {
  return formatPoishaForCsv(value.toString());
}

/**
 * Generates a multi-section Phase 3 CSV with the same UTF-8 BOM and CSV
 * formula-injection neutralization as the monthly report export.
 */
export function formatPhase3ReportCsv(data: Phase3ReportExportData): string {
  const lines: string[] = [];

  lines.push(row(['Period', data.periodLabel]));
  lines.push('');

  lines.push('REVENUE BY TYPE');
  lines.push(
    row([
      'Fee Head',
      'Code',
      'Txn Count',
      'Gross (BDT)',
      'VAT (BDT)',
      'Commission (BDT)',
      'Business Charge (BDT)',
      'Customer Charge (BDT)',
      'Net (BDT)',
      'Overrides',
    ]),
  );
  for (const item of data.revenue.rows) {
    lines.push(
      row([
        item.name,
        item.code,
        item.count.toString(),
        money(item.grossPoisha),
        money(item.vatPoisha),
        money(item.commissionPoisha),
        money(item.businessChargePoisha),
        money(item.customerChargePoisha),
        money(item.netPoisha),
        item.overrideCount.toString(),
      ]),
    );
  }
  lines.push(
    row([
      'TOTALS',
      '',
      data.revenue.totals.count.toString(),
      money(data.revenue.totals.grossPoisha),
      money(data.revenue.totals.vatPoisha),
      money(data.revenue.totals.commissionPoisha),
      money(data.revenue.totals.businessChargePoisha),
      money(data.revenue.totals.customerChargePoisha),
      money(data.revenue.totals.netPoisha),
      data.revenue.totals.overrideCount.toString(),
    ]),
  );
  lines.push('');

  lines.push('EXPENSE BY TYPE');
  lines.push(
    row([
      'Expense Head',
      'Code',
      'Count',
      'Amount (BDT)',
      'VAT Memo (BDT)',
      'Method Charge (BDT)',
      'Total Outflow (BDT)',
    ]),
  );
  for (const item of data.expenses.rows) {
    lines.push(
      row([
        item.name,
        item.code,
        item.count.toString(),
        money(item.amountPoisha),
        money(item.vatPoisha),
        money(item.chargePoisha),
        money(item.totalOutflowPoisha),
      ]),
    );
  }
  lines.push(
    row([
      'TOTALS',
      '',
      data.expenses.totals.count.toString(),
      money(data.expenses.totals.amountPoisha),
      money(data.expenses.totals.vatPoisha),
      money(data.expenses.totals.chargePoisha),
      money(data.expenses.totals.totalOutflowPoisha),
    ]),
  );
  lines.push('');
  lines.push('STATUTORY & FRANCHISE DEDUCTIONS (ACCRUED)');
  lines.push(row(['Deduction', 'Amount (BDT)']));
  lines.push(row(['VAT Accrued', money(data.expenses.deductions.vatAccruedPoisha)]));
  lines.push(row(['Commission Accrued', money(data.expenses.deductions.commissionAccruedPoisha)]));
  lines.push(
    row(['Method Charges Accrued', money(data.expenses.deductions.businessChargeAccruedPoisha)]),
  );
  lines.push('');

  lines.push('CASH FLOW SERIES');
  lines.push(
    row([
      'Month',
      'Total Inflow (BDT)',
      'Expense Outflow (BDT)',
      'VAT Paid (BDT)',
      'Method Charges Paid (BDT)',
      'Commission Paid (BDT)',
      'Total Outflow (BDT)',
      'Net Cash Flow (BDT)',
    ]),
  );
  for (const item of data.cashFlow.months) {
    lines.push(
      row([
        item.month,
        money(item.totalInflowPoisha),
        money(item.expenseOutflowPoisha),
        money(item.vatPaidPoisha),
        money(item.methodChargePaidPoisha),
        money(item.commissionPaidPoisha),
        money(item.totalOutflowPoisha),
        money(item.netCashFlowPoisha),
      ]),
    );
  }
  lines.push(
    row([
      'TOTALS',
      money(data.cashFlow.totals.totalInflowPoisha),
      money(data.cashFlow.totals.expenseOutflowPoisha),
      money(data.cashFlow.totals.vatPaidPoisha),
      money(data.cashFlow.totals.methodChargePaidPoisha),
      money(data.cashFlow.totals.commissionPaidPoisha),
      money(data.cashFlow.totals.totalOutflowPoisha),
      money(data.cashFlow.totals.netCashFlowPoisha),
    ]),
  );
  lines.push('');
  lines.push('CASH FLOW INFLOWS BY METHOD');
  lines.push(row(['Month', 'Method Code', 'Method Name', 'Inflow (BDT)']));
  for (const monthRow of data.cashFlow.months) {
    for (const methodRow of monthRow.byMethod) {
      lines.push(
        row([
          monthRow.month,
          methodRow.methodCode,
          methodRow.methodName,
          money(methodRow.amountPoisha),
        ]),
      );
    }
  }
  for (const methodRow of data.cashFlow.totals.byMethod) {
    lines.push(
      row(['TOTAL', methodRow.methodCode, methodRow.methodName, money(methodRow.amountPoisha)]),
    );
  }
  lines.push('');

  lines.push('BANK & STATEMENT RECONCILIATION');
  lines.push(
    row([
      'Method',
      'Code',
      'Collected (BDT)',
      'Method Charges (BDT)',
      'Expected Net Deposit (BDT)',
    ]),
  );
  for (const item of data.bankRecon.byMethod) {
    lines.push(
      row([
        item.methodName,
        item.methodCode,
        money(item.collectedPoisha),
        money(item.methodChargesPoisha),
        money(item.expectedNetDepositPoisha),
      ]),
    );
  }
  lines.push(
    row([
      'TOTALS',
      '',
      money(data.bankRecon.totals.collectedPoisha),
      money(data.bankRecon.totals.methodChargesPoisha),
      money(data.bankRecon.totals.expectedNetDepositPoisha),
    ]),
  );
  lines.push('');
  lines.push('STATEMENT RECONCILIATION STATUS');
  lines.push(row(['Status', 'Count']));
  lines.push(row(['Open', data.bankRecon.statements.open.toString()]));
  lines.push(row(['Reconciled', data.bankRecon.statements.reconciled.toString()]));
  lines.push(row(['Superseded', data.bankRecon.statements.superseded.toString()]));
  lines.push(row(['Total', data.bankRecon.statements.total.toString()]));
  lines.push('');
  lines.push('PAYABLE SETTLEMENT STATUS');
  lines.push(row(['Status', 'Count']));
  lines.push(row(['Due', data.bankRecon.settlements.due.toString()]));
  lines.push(row(['Partly Paid', data.bankRecon.settlements.partly_paid.toString()]));
  lines.push(row(['Paid', data.bankRecon.settlements.paid.toString()]));
  lines.push(row(['Overpaid', data.bankRecon.settlements.overpaid.toString()]));
  lines.push(row(['Not Applicable', data.bankRecon.settlements.not_applicable.toString()]));
  lines.push(row(['Total', data.bankRecon.settlements.total.toString()]));

  return '\uFEFF' + lines.join('\r\n');
}

function fileSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'period';
}

/** Downloads the Phase 3 multi-section CSV report. */
export function exportPhase3ReportCsv(data: Phase3ReportExportData): void {
  if (
    typeof window !== 'undefined' &&
    (window as unknown as CapacitorWindow).Capacitor?.isNativePlatform?.()
  ) {
    console.info('[Export CSV] Delegating to Capacitor Filesystem/Share plugin in Plan 019');
  }

  const csvContent = formatPhase3ReportCsv(data);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `financial-report-${fileSlug(data.periodLabel)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
