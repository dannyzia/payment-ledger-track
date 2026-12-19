import { describe, expect, it } from 'vitest';
import { calculateEntry } from '@clt/calc';
import { formatPoishaToBdt } from '@clt/shared';
import {
  buildReceipt,
  PENDING_ROLL,
  periodLabelFor,
  type ReceiptInput,
} from '$lib/receipts/receipt';
import {
  headRequiresPeriodMonth,
  resolveFeeSnapshot,
  type FeeHeadRate,
} from '$lib/fees/fee-snapshot';
import { messages } from '$lib/i18n/messages';

/**
 * CLT-T-105 (plan 024 §8.5, §11): a fee receipt prints the student, the roll number (or
 * `#PENDING`), the head and the month, and its amount is the amount the fee engine
 * calculated — the receipt never recalculates a total of its own.
 */

const TUITION: FeeHeadRate = {
  fee_head_id: 'head-tuition-2',
  amount_poisha: '250000',
  vat_mode: 'manual',
  vat_bp: 0,
  vat_poisha: '0',
  commission_bp: 4200,
};

const PROFILE = { id: 'profile-1', version: 2, commission_base: 'gross_minus_vat' as const };
const BKASH = { fee_bp: 115, charges_borne_by: 'business' as const };

function feeInput(overrides: Partial<ReceiptInput> = {}): ReceiptInput {
  const resolved = resolveFeeSnapshot({
    profile: PROFILE,
    headRate: TUITION,
    methodRate: BKASH,
  });
  const result = calculateEntry({
    grossPoisha: resolved.grossPoisha,
    snapshot: resolved.snapshot,
    vatInputPoisha: resolved.vatInputPoisha,
  });

  return {
    centerName: 'Demo Center',
    legalName: 'Demo Center Ltd',
    address: 'House 1, Dhanmondi, Dhaka',
    entryNumber: 'E-DEMO-202612-000013',
    localId: '#LOCAL-abc123',
    entryDate: '2026-12-14',
    customerName: 'Ayesha Rahman',
    studentName: 'Ayesha Rahman',
    guardianName: 'Kamal Rahman',
    rollNo: 'DEMO1261214001',
    headName: 'Monthly Tuition Fee for 2 Sub',
    periodMonth: '2026-12-01',
    amountPoisha: result.grossPoisha.toString(),
    methodName: 'bKash',
    txnRef: 'BK7A91C2',
    issuedBy: 'Demo Owner',
    status: 'active',
    priorPrints: 0,
    ...overrides,
  };
}

describe('fee receipt', () => {
  it('prints the student, roll, head and month', () => {
    const model = buildReceipt(feeInput());
    const values = Object.fromEntries(model.rows.map((row) => [row.key, row.value]));

    expect(values.student).toBe('Ayesha Rahman');
    expect(values.roll).toBe('DEMO1261214001');
    expect(values.guardian).toBe('Kamal Rahman');
    expect(values.head).toBe('Monthly Tuition Fee for 2 Sub');
    expect(values.month).toBe('December 2026');
    expect(values.receiptNo).toBe('E-DEMO-202612-000013');
  });

  it('prints the amount the fee engine calculated', () => {
    const model = buildReceipt(feeInput());
    const amount = model.rows.find((row) => row.key === 'amount');
    expect(amount?.value).toBe(formatPoishaToBdt(250000n));
    expect(amount?.emphasis).toBe(true);
  });

  it('shows #PENDING until the roll number syncs', () => {
    const model = buildReceipt(feeInput({ rollNo: null }));
    const roll = model.rows.find((row) => row.key === 'roll');
    expect(roll?.value).toBe(PENDING_ROLL);
  });

  it('keeps the duplicate and void stamps', () => {
    expect(buildReceipt(feeInput({ priorPrints: 1 })).stamps).toEqual(['duplicate']);
    expect(buildReceipt(feeInput({ status: 'voided' })).stamps).toEqual(['void']);
  });

  it('requires a period month on tuition and half heads only', () => {
    expect(headRequiresPeriodMonth('tuition')).toBe(true);
    expect(headRequiresPeriodMonth('half')).toBe(true);
    expect(headRequiresPeriodMonth('admission')).toBe(false);
  });

  it('names the half of the month on a half-monthly receipt', () => {
    expect(periodLabelFor('2026-12-01', 'half')).toBe('1–15 December 2026');
    expect(periodLabelFor('2026-12-16', 'half')).toBe('16–31 December 2026');
    expect(periodLabelFor('2026-02-16', 'half')).toBe('16–28 February 2026');
    expect(periodLabelFor('2026-12-01', 'tuition')).toBe('December 2026');
    expect(periodLabelFor(null, 'admission')).toBeNull();
  });

  it('prints the half label instead of the plain month', () => {
    const model = buildReceipt(
      feeInput({ periodMonth: '2026-12-16', periodLabel: '16–31 December 2026' }),
    );
    expect(model.rows.find((row) => row.key === 'month')?.value).toBe('16–31 December 2026');
  });

  it('prints no VAT row, because the receipt is all-inclusive', () => {
    const keys = buildReceipt(feeInput()).rows.map((row) => row.key);
    expect(keys).not.toContain('vat');
  });

  it('has the same receipt labels in Bangla and English', () => {
    expect(Object.keys(messages.receipt.bn.labels).sort()).toEqual(
      Object.keys(messages.receipt.labels).sort(),
    );
  });
});
