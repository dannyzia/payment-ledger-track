import { formatPoishaToBdt } from '@clt/shared';

/**
 * CLT-T-105 (plan 024 §8.5) — the receipt model.
 *
 * The receipt is built from the stored entry alone, so it prints offline and never
 * recalculates: the amounts on it are the amounts that were saved with the entry's rate
 * snapshot. This module is pure — it holds the rows, their order and the stamps; the
 * PDF (./pdf.ts) and the on-screen A5 preview only lay them out.
 */

/** A row of the A5 receipt, in the order it prints. */
export type ReceiptRowKey =
  | 'receiptNo'
  | 'date'
  | 'student'
  | 'roll'
  | 'guardian'
  | 'head'
  | 'month'
  | 'method'
  | 'issuedBy'
  | 'amount'
  | 'vat';

export type ReceiptStamp = 'duplicate' | 'void';

export interface ReceiptRow {
  key: ReceiptRowKey;
  value: string;
  /** The amount row prints larger and boxed. */
  emphasis?: boolean | undefined;
}

export interface ReceiptModel {
  centerName: string;
  legalName: string | null;
  address: string | null;
  phone: string | null;
  rows: ReceiptRow[];
  stamps: ReceiptStamp[];
  footer: string | null;
  /** True when the entry has no server number yet (`#LOCAL-…`). */
  pendingNumber: boolean;
  voided: boolean;
}

/** The student-id placeholder plan 024 §8.5 asks for on an unsynced roll number. */
export const PENDING_ROLL = '#PENDING';

export interface ReceiptInput {
  centerName: string;
  legalName?: string | null | undefined;
  address?: string | null | undefined;
  phone?: string | null | undefined;
  /** The server entry number; absent until the entry has synced. */
  entryNumber?: string | null | undefined;
  localId: string;
  entryDate: string;
  /** The entry's customer name. A fee entry stores the student name here. */
  customerName: string;
  studentName?: string | null | undefined;
  guardianName?: string | null | undefined;
  rollNo?: string | null | undefined;
  headName?: string | null | undefined;
  periodMonth?: string | null | undefined;
  /** A half-month label ("1–15 December 2026"); overrides the plain month. */
  periodLabel?: string | null | undefined;
  amountPoisha: string;
  vatPoisha?: string | undefined;
  methodName: string;
  txnRef?: string | null | undefined;
  issuedBy: string;
  footer?: string | null | undefined;
  status: 'active' | 'voided' | 'superseded';
  /** Prints already recorded on this device for this entry, before this one. */
  priorPrints: number;
}

/** `2026-12-01` → `December 2026`; anything else is returned unchanged. */
export function monthLabel(periodMonth: string | null | undefined): string | null {
  if (!periodMonth) return null;
  const match = /^(\d{4})-(\d{2})/.exec(periodMonth);
  if (!match) return periodMonth;
  const month = Number(match[2]);
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const name = names[month - 1];
  return name ? `${name} ${match[1]}` : periodMonth;
}

/**
 * The period as it prints. A half-monthly fee names its half, so the receipt cannot be
 * mistaken for the whole month (CLT-D-044): `period_month` holds the 1st or the 16th.
 */
export function periodLabelFor(
  periodMonth: string | null | undefined,
  kind: 'admission' | 'tuition' | 'half' | null | undefined,
): string | null {
  if (!periodMonth) return null;
  const month = monthLabel(periodMonth);
  if (!month) return null;
  if (kind !== 'half') return month;

  const [year, monthNumber] = periodMonth.split('-').map(Number);
  if (!year || !monthNumber) return month;

  if (Number(periodMonth.slice(8, 10)) === 16) {
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    return `16–${lastDay} ${month}`;
  }
  return `1–15 ${month}`;
}

/**
 * A voided entry always prints `Void`. A second print on the same device prints
 * `Duplicate` (plan 024 §5 decision 6 and §9 gap 1: the record is local).
 */
export function stampsFor(status: ReceiptInput['status'], priorPrints: number): ReceiptStamp[] {
  const stamps: ReceiptStamp[] = [];
  if (status === 'voided') stamps.push('void');
  if (priorPrints > 0) stamps.push('duplicate');
  return stamps;
}

const isBlank = (value: string | null | undefined): boolean => !value || value.trim() === '';

export function buildReceipt(input: ReceiptInput): ReceiptModel {
  const number =
    input.entryNumber && input.entryNumber.trim() !== '' ? input.entryNumber : input.localId;
  const pendingNumber = number === input.localId;

  const rows: ReceiptRow[] = [
    { key: 'receiptNo', value: number },
    { key: 'date', value: input.entryDate },
  ];

  const student = !isBlank(input.studentName) ? input.studentName! : input.customerName;
  if (!isBlank(student)) rows.push({ key: 'student', value: student });
  rows.push({ key: 'roll', value: isBlank(input.rollNo) ? PENDING_ROLL : input.rollNo! });
  if (!isBlank(input.guardianName)) rows.push({ key: 'guardian', value: input.guardianName! });
  if (!isBlank(input.headName)) rows.push({ key: 'head', value: input.headName! });

  const month = isBlank(input.periodLabel) ? monthLabel(input.periodMonth) : input.periodLabel!;
  if (month) rows.push({ key: 'month', value: month });

  const method = isBlank(input.txnRef)
    ? input.methodName
    : `${input.methodName} · ${input.txnRef!}`;
  rows.push({ key: 'method', value: method });
  rows.push({ key: 'issuedBy', value: input.issuedBy });
  rows.push({
    key: 'amount',
    value: formatPoishaToBdt(BigInt(input.amountPoisha)),
    emphasis: true,
  });

  const vat = input.vatPoisha ? BigInt(input.vatPoisha) : 0n;
  if (vat > 0n) rows.push({ key: 'vat', value: formatPoishaToBdt(vat) });

  return {
    centerName: input.centerName,
    legalName: isBlank(input.legalName) ? null : input.legalName!,
    address: isBlank(input.address) ? null : input.address!,
    phone: isBlank(input.phone) ? null : input.phone!,
    rows,
    stamps: stampsFor(input.status, input.priorPrints),
    footer: isBlank(input.footer) ? null : input.footer!,
    pendingNumber,
    voided: input.status === 'voided',
  };
}

/** The receipt copy, in English and in Bangla (plan 024 §8.6). */
export interface ReceiptLabels {
  title: string;
  duplicate: string;
  void: string;
  pendingNumber: string;
  labels: Record<ReceiptRowKey, string>;
  bn: {
    title: string;
    duplicate: string;
    void: string;
    pendingNumber: string;
    labels: Record<ReceiptRowKey, string>;
  };
}

/**
 * True when the text needs the Bengali font to shape it. The Taka sign `৳` (U+09F3) sits
 * inside the Bengali block but needs no shaping, so it is stripped first: an amount stays
 * real PDF text instead of becoming a picture.
 */
export function hasBengali(text: string): boolean {
  return /[\u0980-\u09FF]/.test(text.replace(/[\u09F2-\u09FB]/g, ''));
}
