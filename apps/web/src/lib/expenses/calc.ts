import { mulBp } from '@clt/calc';
import type { FiscalYearMode } from '@clt/shared';

/**
 * Plan 026 pure expense and reporting-period helpers.
 *
 * Every money helper keeps the integer-poisha rule (Rule 2): money is `bigint`
 * poisha and rounding comes from `@clt/calc`'s half-up `mulBp`.
 */

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface ExpenseChargeResult {
  chargePoisha: bigint;
  totalOutflowPoisha: bigint;
}

/**
 * Computes the center-borne method charge for an expense amount using the same
 * half-up basis-point rounding as the calculation engine and SQL checks.
 */
export function computeExpenseCharge(amountPoisha: bigint, chargeBp: number): ExpenseChargeResult {
  if (amountPoisha < 0n) {
    throw new RangeError('amountPoisha must be non-negative');
  }
  if (!Number.isInteger(chargeBp) || chargeBp < 0 || chargeBp > 10000) {
    throw new RangeError('chargeBp must be an integer between 0 and 10000');
  }
  const chargePoisha = mulBp(amountPoisha, chargeBp);
  return { chargePoisha, totalOutflowPoisha: amountPoisha + chargePoisha };
}

/**
 * Formats an expense number in the entry-id style: `X-YYYYMM-NNNNNN`, where the
 * number is zero-padded to six digits and `YYYYMM` comes from `entryDate`.
 */
export function formatExpenseNumber(
  expenseNumber: bigint | number | string,
  entryDate: string,
): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(entryDate);
  if (!match) {
    throw new RangeError('entryDate must be YYYY-MM-DD');
  }
  const raw = typeof expenseNumber === 'bigint' ? expenseNumber.toString() : String(expenseNumber);
  if (!/^\d+$/.test(raw)) {
    throw new RangeError('expenseNumber must be a non-negative integer');
  }
  const padded = raw.replace(/^0+(?=\d)/, '').padStart(6, '0');
  return `X-${match[1]}${match[2]}-${padded}`;
}

export type ReportPeriodPreset =
  'this_month' | 'last_month' | 'last_3_months' | 'last_6_months' | 'this_year';

export interface FiscalPeriodRange {
  fromMonth: string;
  toMonth: string;
  months: string[];
}

function parseMonth(referenceMonth: string): { year: number; month: number } {
  const match = MONTH_RE.exec(referenceMonth);
  if (!match) {
    throw new RangeError('referenceMonth must be YYYY-MM');
  }
  return { year: Number(match[1]), month: Number(match[2]) };
}

function monthKey(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function inclusiveMonths(
  from: { year: number; month: number },
  to: { year: number; month: number },
) {
  const months: string[] = [];
  let cursor = from.year * 12 + (from.month - 1);
  const end = to.year * 12 + (to.month - 1);
  while (cursor <= end) {
    const year = Math.floor(cursor / 12);
    const month = (cursor % 12) + 1;
    months.push(monthKey(year, month));
    cursor += 1;
  }
  return months;
}

/**
 * Resolves a report period preset into an inclusive month range ending at or
 * before `referenceMonth`.
 *
 * For `this_year`:
 * - `calendar`: January of the reference year through `referenceMonth` (YTD).
 * - `bd_fiscal`: July-June fiscal year. A reference month of Jan-Jun belongs to
 *   the fiscal year that started in July of `referenceYear - 1`; a reference
 *   month of Jul-Dec belongs to the fiscal year that started in July of
 *   `referenceYear`. The range runs from that July through `referenceMonth`.
 */
export function resolveFiscalPeriodRange(
  preset: ReportPeriodPreset,
  referenceMonth: string,
  fiscalYearMode: FiscalYearMode = 'calendar',
): FiscalPeriodRange {
  const ref = parseMonth(referenceMonth);

  let from = ref;
  let to = ref;

  switch (preset) {
    case 'this_month':
      break;
    case 'last_month':
      from = shiftMonth(ref.year, ref.month, -1);
      to = from;
      break;
    case 'last_3_months':
      from = shiftMonth(ref.year, ref.month, -2);
      break;
    case 'last_6_months':
      from = shiftMonth(ref.year, ref.month, -5);
      break;
    case 'this_year':
      if (fiscalYearMode === 'bd_fiscal') {
        const startYear = ref.month >= 7 ? ref.year : ref.year - 1;
        from = { year: startYear, month: 7 };
      } else {
        from = { year: ref.year, month: 1 };
      }
      break;
  }

  const months = inclusiveMonths(from, to);
  return {
    fromMonth: months[0]!,
    toMonth: months[months.length - 1]!,
    months,
  };
}

/**
 * Converts a snake_case expense row or camelCase API object into the shared
 * camelCase DTO. Every poisha field and the expense number is serialized as a
 * decimal string so raw bigint/numeric values never reach JSON responses.
 */
export function serializeExpenseRow(row: Record<string, unknown>): Record<string, unknown> {
  const field = (snake: string, camel: string): unknown => row[snake] ?? row[camel];
  const poisha = (snake: string, camel: string): string => String(field(snake, camel) ?? '0');
  const nullableString = (snake: string, camel: string): string | null => {
    const value = field(snake, camel);
    return value === undefined || value === null ? null : String(value);
  };

  return {
    id: String(row.id),
    centerId: String(field('center_id', 'centerId') ?? ''),
    expenseNumber: String(field('expense_number', 'expenseNumber') ?? '0'),
    expenseHeadId: String(field('expense_head_id', 'expenseHeadId') ?? ''),
    entryDate: String(field('entry_date', 'entryDate') ?? ''),
    amountPoisha: poisha('amount_poisha', 'amountPoisha'),
    vatPoisha: poisha('vat_poisha', 'vatPoisha'),
    methodId: String(field('method_id', 'methodId') ?? ''),
    rateProfileId: String(field('rate_profile_id', 'rateProfileId') ?? ''),
    chargeBp: Number(field('charge_bp', 'chargeBp') ?? 0),
    chargePoisha: poisha('charge_poisha', 'chargePoisha'),
    totalOutflowPoisha: poisha('total_outflow_poisha', 'totalOutflowPoisha'),
    remark: String(field('remark', 'remark') ?? ''),
    txnRef: nullableString('txn_ref', 'txnRef'),
    status: String(field('status', 'status') ?? 'active'),
    voidRequestedBy: nullableString('void_requested_by', 'voidRequestedBy'),
    voidRequestedAt: nullableString('void_requested_at', 'voidRequestedAt'),
    voidRequestReason: nullableString('void_request_reason', 'voidRequestReason'),
    voidedBy: nullableString('voided_by', 'voidedBy'),
    voidedAt: nullableString('voided_at', 'voidedAt'),
    voidReason: nullableString('void_reason', 'voidReason'),
    supersedesId: nullableString('supersedes_id', 'supersedesId'),
    supersededAt: nullableString('superseded_at', 'supersededAt'),
    createdBy: String(field('created_by', 'createdBy') ?? ''),
    createdAt: String(field('created_at', 'createdAt') ?? ''),
    updatedAt: String(field('updated_at', 'updatedAt') ?? ''),
  };
}

/** Serializes a snake_case expense_heads row into the camelCase head DTO. */
export function serializeExpenseHeadRow(row: Record<string, unknown>): Record<string, unknown> {
  const field = (snake: string, camel: string): unknown => row[snake] ?? row[camel];
  return {
    id: String(row.id),
    centerId: String(field('center_id', 'centerId') ?? ''),
    code: String(field('code', 'code') ?? ''),
    name: String(field('name', 'name') ?? ''),
    sortOrder: Number(field('sort_order', 'sortOrder') ?? 0),
    active: Boolean(field('active', 'active')),
  };
}
