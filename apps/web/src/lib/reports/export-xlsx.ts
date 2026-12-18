import type { LocalEntry, CachedPaymentMethod } from '$lib/db';
import { formatPoishaForCsv, type Phase3ReportExportData } from './export-csv';

/**
 * Generates an XML Spreadsheet 2003 (.xlsx/.xls) document compatible with Excel,
 * LibreOffice, and Google Sheets without external binary library baggage.
 * Preserves UTF-8 encoding, exact decimal types, and includes full entry list with totals row.
 */
export function formatMonthlyReportXmlSpreadsheet(
  entries: LocalEntry[],
  month: string,
  methodsMap: Record<string, CachedPaymentMethod> = {},
): string {
  let sumQty = 0;
  let sumGross = 0n;
  let sumVat = 0n;
  let sumComm = 0n;
  let sumBizFee = 0n;
  let sumCustFee = 0n;
  let sumNet = 0n;

  const escapeXml = (str: string) =>
    str
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const entryRows = entries
    .map((e) => {
      sumQty += e.sub_qty;
      sumGross += BigInt(e.gross_poisha);
      sumVat += BigInt(e.vat_poisha);
      sumComm += BigInt(e.commission_poisha);
      sumBizFee += BigInt(e.business_charge_poisha);
      sumCustFee += BigInt(e.customer_charge_poisha);
      sumNet += BigInt(e.net_poisha);

      const methodName = methodsMap[e.method_id]?.name ?? e.method_id;
      return `    <Row>
      <Cell><Data ss:Type="String">${escapeXml(e.entry_number ?? e.local_id)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(e.entry_date)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(e.customer_name)}</Data></Cell>
      <Cell><Data ss:Type="Number">${e.sub_qty}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(methodName)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.gross_poisha)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.vat_poisha)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.commission_poisha)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.business_charge_poisha)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.customer_charge_poisha)}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(e.net_poisha)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(e.txn_ref ?? '')}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(e.notes ?? '')}</Data></Cell>
    </Row>`;
    })
    .join('\n');

  const totalsRow = `    <Row ss:StyleID="BoldHeader">
      <Cell><Data ss:Type="String">TOTALS</Data></Cell>
      <Cell><Data ss:Type="String"></Data></Cell>
      <Cell><Data ss:Type="String"></Data></Cell>
      <Cell><Data ss:Type="Number">${sumQty}</Data></Cell>
      <Cell><Data ss:Type="String"></Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumGross.toString())}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumVat.toString())}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumComm.toString())}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumBizFee.toString())}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumCustFee.toString())}</Data></Cell>
      <Cell><Data ss:Type="Number">${formatPoishaForCsv(sumNet.toString())}</Data></Cell>
      <Cell><Data ss:Type="String"></Data></Cell>
      <Cell><Data ss:Type="String"></Data></Cell>
    </Row>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="BoldHeader">
      <Font ss:Bold="1"/>
      <Interior ss:Color="#F0F0F0" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Statement-${month}">
    <Table>
      <Row ss:StyleID="BoldHeader">
        <Cell><Data ss:Type="String">Entry Number</Data></Cell>
        <Cell><Data ss:Type="String">Date</Data></Cell>
        <Cell><Data ss:Type="String">Customer</Data></Cell>
        <Cell><Data ss:Type="String">Sub Qty</Data></Cell>
        <Cell><Data ss:Type="String">Method</Data></Cell>
        <Cell><Data ss:Type="String">Gross (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">VAT (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">Commission (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">Merchant Fee (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">Customer Fee (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">Net (BDT)</Data></Cell>
        <Cell><Data ss:Type="String">Txn Ref</Data></Cell>
        <Cell><Data ss:Type="String">Notes</Data></Cell>
      </Row>
${entryRows}
${totalsRow}
    </Table>
  </Worksheet>
</Workbook>`;
}

/**
 * Minimal structural contract for the Capacitor global (no `any` casts, CLT-D-015 pattern).
 */
interface CapacitorWindow {
  Capacitor?: { isNativePlatform?: () => boolean } | undefined;
}

export function exportMonthlyReportXlsx(
  entries: LocalEntry[],
  month: string,
  methodsMap: Record<string, CachedPaymentMethod> = {},
): void {
  // Mobile / Capacitor platform branch (Plan 019 handoff)
  if (
    typeof window !== 'undefined' &&
    (window as unknown as CapacitorWindow).Capacitor?.isNativePlatform?.()
  ) {
    console.info('[Export XLSX] Delegating to Capacitor Filesystem/Share plugin in Plan 019');
  }

  const xmlContent = formatMonthlyReportXmlSpreadsheet(entries, month, methodsMap);
  const blob = new Blob([xmlContent], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `monthly-statement-${month}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeXmlValue(str: string): string {
  return str
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

type XmlCell = { type: 'String' | 'Number'; value: string };
interface XmlRow {
  bold?: boolean;
  cells: XmlCell[];
}

function stringCell(value: string): XmlCell {
  return { type: 'String', value };
}

function numberCell(value: bigint | number | string): XmlCell {
  return { type: 'Number', value: typeof value === 'bigint' ? value.toString() : String(value) };
}

function moneyCell(value: bigint): XmlCell {
  return { type: 'Number', value: formatPoishaForCsv(value.toString()) };
}

function xmlWorksheet(name: string, rows: XmlRow[]): string {
  const body = rows
    .map((item) => {
      const style = item.bold ? ' ss:StyleID="BoldHeader"' : '';
      const cells = item.cells
        .map(
          (cell) =>
            `      <Cell><Data ss:Type="${cell.type}">${escapeXmlValue(cell.value)}</Data></Cell>`,
        )
        .join('\n');
      return `    <Row${style}>\n${cells}\n    </Row>`;
    })
    .join('\n');
  return `  <Worksheet ss:Name="${escapeXmlValue(name)}">\n    <Table>\n${body}\n    </Table>\n  </Worksheet>`;
}

/**
 * Generates a multi-worksheet XML Spreadsheet 2003 document for the Phase 3
 * reports: Revenue by Type, Expense by Type, Cash Flow and Bank Reconciliation.
 */
export function formatPhase3ReportXmlSpreadsheet(data: Phase3ReportExportData): string {
  const revenueRows: XmlRow[] = [
    {
      bold: true,
      cells: [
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
      ].map(stringCell),
    },
    ...data.revenue.rows.map((item) => ({
      cells: [
        stringCell(item.name),
        stringCell(item.code),
        numberCell(item.count),
        moneyCell(item.grossPoisha),
        moneyCell(item.vatPoisha),
        moneyCell(item.commissionPoisha),
        moneyCell(item.businessChargePoisha),
        moneyCell(item.customerChargePoisha),
        moneyCell(item.netPoisha),
        numberCell(item.overrideCount),
      ],
    })),
    {
      bold: true,
      cells: [
        stringCell('TOTALS'),
        stringCell(''),
        numberCell(data.revenue.totals.count),
        moneyCell(data.revenue.totals.grossPoisha),
        moneyCell(data.revenue.totals.vatPoisha),
        moneyCell(data.revenue.totals.commissionPoisha),
        moneyCell(data.revenue.totals.businessChargePoisha),
        moneyCell(data.revenue.totals.customerChargePoisha),
        moneyCell(data.revenue.totals.netPoisha),
        numberCell(data.revenue.totals.overrideCount),
      ],
    },
  ];

  const expenseRows: XmlRow[] = [
    {
      bold: true,
      cells: [
        'Expense Head',
        'Code',
        'Count',
        'Amount (BDT)',
        'VAT Memo (BDT)',
        'Method Charge (BDT)',
        'Total Outflow (BDT)',
      ].map(stringCell),
    },
    ...data.expenses.rows.map((item) => ({
      cells: [
        stringCell(item.name),
        stringCell(item.code),
        numberCell(item.count),
        moneyCell(item.amountPoisha),
        moneyCell(item.vatPoisha),
        moneyCell(item.chargePoisha),
        moneyCell(item.totalOutflowPoisha),
      ],
    })),
    {
      bold: true,
      cells: [
        stringCell('TOTALS'),
        stringCell(''),
        numberCell(data.expenses.totals.count),
        moneyCell(data.expenses.totals.amountPoisha),
        moneyCell(data.expenses.totals.vatPoisha),
        moneyCell(data.expenses.totals.chargePoisha),
        moneyCell(data.expenses.totals.totalOutflowPoisha),
      ],
    },
    { cells: [] },
    {
      bold: true,
      cells: [stringCell('Statutory & Franchise Deductions (Accrued)'), stringCell('Amount (BDT)')],
    },
    {
      cells: [stringCell('VAT Accrued'), moneyCell(data.expenses.deductions.vatAccruedPoisha)],
    },
    {
      cells: [
        stringCell('Commission Accrued'),
        moneyCell(data.expenses.deductions.commissionAccruedPoisha),
      ],
    },
    {
      cells: [
        stringCell('Method Charges Accrued'),
        moneyCell(data.expenses.deductions.businessChargeAccruedPoisha),
      ],
    },
  ];

  const cashFlowRows: XmlRow[] = [
    {
      bold: true,
      cells: [
        'Month',
        'Total Inflow (BDT)',
        'Expense Outflow (BDT)',
        'VAT Paid (BDT)',
        'Method Charges Paid (BDT)',
        'Commission Paid (BDT)',
        'Total Outflow (BDT)',
        'Net Cash Flow (BDT)',
      ].map(stringCell),
    },
    ...data.cashFlow.months.map((item) => ({
      cells: [
        stringCell(item.month),
        moneyCell(item.totalInflowPoisha),
        moneyCell(item.expenseOutflowPoisha),
        moneyCell(item.vatPaidPoisha),
        moneyCell(item.methodChargePaidPoisha),
        moneyCell(item.commissionPaidPoisha),
        moneyCell(item.totalOutflowPoisha),
        moneyCell(item.netCashFlowPoisha),
      ],
    })),
    {
      bold: true,
      cells: [
        stringCell('TOTALS'),
        moneyCell(data.cashFlow.totals.totalInflowPoisha),
        moneyCell(data.cashFlow.totals.expenseOutflowPoisha),
        moneyCell(data.cashFlow.totals.vatPaidPoisha),
        moneyCell(data.cashFlow.totals.methodChargePaidPoisha),
        moneyCell(data.cashFlow.totals.commissionPaidPoisha),
        moneyCell(data.cashFlow.totals.totalOutflowPoisha),
        moneyCell(data.cashFlow.totals.netCashFlowPoisha),
      ],
    },
    { cells: [] },
    { bold: true, cells: [stringCell('Inflows by Method')] },
    {
      bold: true,
      cells: [
        stringCell('Month'),
        stringCell('Method Code'),
        stringCell('Method Name'),
        stringCell('Inflow (BDT)'),
      ],
    },
    ...data.cashFlow.months.flatMap((monthRow) =>
      monthRow.byMethod.map((methodRow) => ({
        cells: [
          stringCell(monthRow.month),
          stringCell(methodRow.methodCode),
          stringCell(methodRow.methodName),
          moneyCell(methodRow.amountPoisha),
        ],
      })),
    ),
    ...data.cashFlow.totals.byMethod.map((methodRow) => ({
      cells: [
        stringCell('TOTAL'),
        stringCell(methodRow.methodCode),
        stringCell(methodRow.methodName),
        moneyCell(methodRow.amountPoisha),
      ],
    })),
  ];

  const bankRows: XmlRow[] = [
    {
      bold: true,
      cells: [
        'Method',
        'Code',
        'Collected (BDT)',
        'Method Charges (BDT)',
        'Expected Net Deposit (BDT)',
      ].map(stringCell),
    },
    ...data.bankRecon.byMethod.map((item) => ({
      cells: [
        stringCell(item.methodName),
        stringCell(item.methodCode),
        moneyCell(item.collectedPoisha),
        moneyCell(item.methodChargesPoisha),
        moneyCell(item.expectedNetDepositPoisha),
      ],
    })),
    {
      bold: true,
      cells: [
        stringCell('TOTALS'),
        stringCell(''),
        moneyCell(data.bankRecon.totals.collectedPoisha),
        moneyCell(data.bankRecon.totals.methodChargesPoisha),
        moneyCell(data.bankRecon.totals.expectedNetDepositPoisha),
      ],
    },
    { cells: [] },
    { bold: true, cells: [stringCell('Statement Reconciliation Status'), stringCell('Count')] },
    { cells: [stringCell('Open'), numberCell(data.bankRecon.statements.open)] },
    { cells: [stringCell('Reconciled'), numberCell(data.bankRecon.statements.reconciled)] },
    { cells: [stringCell('Superseded'), numberCell(data.bankRecon.statements.superseded)] },
    { cells: [stringCell('Total'), numberCell(data.bankRecon.statements.total)] },
    { cells: [] },
    { bold: true, cells: [stringCell('Payable Settlement Status'), stringCell('Count')] },
    { cells: [stringCell('Due'), numberCell(data.bankRecon.settlements.due)] },
    { cells: [stringCell('Partly Paid'), numberCell(data.bankRecon.settlements.partly_paid)] },
    { cells: [stringCell('Paid'), numberCell(data.bankRecon.settlements.paid)] },
    { cells: [stringCell('Overpaid'), numberCell(data.bankRecon.settlements.overpaid)] },
    {
      cells: [stringCell('Not Applicable'), numberCell(data.bankRecon.settlements.not_applicable)],
    },
    { cells: [stringCell('Total'), numberCell(data.bankRecon.settlements.total)] },
  ];

  const worksheets = [
    xmlWorksheet('Revenue by Type', revenueRows),
    xmlWorksheet('Expense by Type', expenseRows),
    xmlWorksheet('Cash Flow', cashFlowRows),
    xmlWorksheet('Bank Recon', bankRows),
  ].join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"\n xmlns:o="urn:schemas-microsoft-com:office:office"\n xmlns:x="urn:schemas-microsoft-com:office:excel"\n xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n  <Styles>\n    <Style ss:ID="BoldHeader">\n      <Font ss:Bold="1"/>\n      <Interior ss:Color="#F0F0F0" ss:Pattern="Solid"/>\n    </Style>\n  </Styles>\n${worksheets}\n</Workbook>`;
}

/** Downloads the Phase 3 multi-worksheet spreadsheet report. */
export function exportPhase3ReportXlsx(data: Phase3ReportExportData): void {
  if (
    typeof window !== 'undefined' &&
    (window as unknown as CapacitorWindow).Capacitor?.isNativePlatform?.()
  ) {
    console.info('[Export XLSX] Delegating to Capacitor Filesystem/Share plugin in Plan 019');
  }

  const xmlContent = formatPhase3ReportXmlSpreadsheet(data);
  const blob = new Blob([xmlContent], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  const slug =
    data.periodLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'period';
  link.setAttribute('download', `financial-report-${slug}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
