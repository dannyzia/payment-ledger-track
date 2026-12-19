import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { calculateEntry, type RateSnapshot } from '@clt/calc';
import { formatPoishaToBdt } from '@clt/shared';
import {
  buildReceipt,
  hasBengali,
  monthLabel,
  PENDING_ROLL,
  stampsFor,
  type ReceiptInput,
} from '$lib/receipts/receipt';
import {
  buildReceiptPdf,
  planReceipt,
  receiptFileName,
  ReceiptFontUnavailableError,
} from '$lib/receipts/pdf';
import { messages } from '$lib/i18n/messages';

/**
 * CLT-T-105 (plan 024 §8.5, §11): the receipt says what the entry says, stamps only what
 * it should, and lays Bangla out through the shaped path.
 */

const labels = messages.receipt;

// The shipped font, so the embedded-font path is exercised for real.
const PDF_FONT = readFileSync(
  fileURLToPath(new URL('../../static/fonts/NotoSansBengali-Regular.ttf', import.meta.url)),
).toString('base64');

const SNAPSHOT: RateSnapshot = {
  rateProfileId: 'profile-1',
  version: 3,
  engineVersion: 1,
  vat: { mode: 'percent_of_gross', bp: 0 },
  commission: { bp: 4200, base: 'gross_minus_vat' },
  chargeBp: 115,
  chargesBorneBy: 'business',
  rounding: 'half_up',
};

const ADMISSION: ReceiptInput = {
  centerName: 'Bansree 2',
  legalName: 'Bansree 2 Kumon Centre',
  address: 'House 12, Road 5, Bansree, Dhaka',
  phone: '+880 1711 000000',
  entryNumber: 'E-202612-000012',
  localId: '#LOCAL-8f21',
  entryDate: '2026-12-14',
  customerName: 'রহিম উদ্দিন',
  studentName: 'রহিম উদ্দিন',
  guardianName: 'করিম উদ্দিন',
  rollNo: 'BANS2261214001',
  headName: 'Admission Fee',
  periodMonth: null,
  amountPoisha: '250000',
  vatPoisha: '0',
  methodName: 'bKash',
  txnRef: 'TRX99881',
  issuedBy: 'MHK Owner',
  footer: 'Thank you. Fees are not refundable.',
  status: 'active',
  priorPrints: 0,
};

describe('receipt totals come from the entry, not from the screen', () => {
  it('prints the amount the calculation engine produced', () => {
    const calc = calculateEntry({ grossPoisha: 250000n, snapshot: SNAPSHOT });
    const model = buildReceipt({
      ...ADMISSION,
      amountPoisha: calc.grossPoisha.toString(),
      vatPoisha: calc.vatPoisha.toString(),
    });

    const amount = model.rows.find((row) => row.key === 'amount');
    expect(amount?.value).toBe(formatPoishaToBdt(calc.grossPoisha));
    expect(amount?.emphasis).toBe(true);
    // VAT is zero here, so the row is left out rather than printed as ৳0.00.
    expect(model.rows.some((row) => row.key === 'vat')).toBe(false);
  });

  it('keeps the row order the plan names', () => {
    const model = buildReceipt(ADMISSION);
    expect(model.rows.map((row) => row.key)).toEqual([
      'receiptNo',
      'date',
      'student',
      'roll',
      'guardian',
      'head',
      'method',
      'issuedBy',
      'amount',
    ]);
  });

  it('prints #PENDING for a roll that has not synced, and the local id before sync', () => {
    const model = buildReceipt({
      ...ADMISSION,
      entryNumber: null,
      rollNo: null,
    });
    expect(model.pendingNumber).toBe(true);
    expect(model.rows[0]?.value).toBe('#LOCAL-8f21');
    expect(model.rows.find((row) => row.key === 'roll')?.value).toBe(PENDING_ROLL);
    // CLT-T-150 (CLT-D-056): customer receipts show no VAT row; the amount is all-inclusive.
    expect(model.rows.some((row) => row.key === 'vat')).toBe(false);
  });
});

describe('receipt stamps', () => {
  it('stamps a second print Duplicate, and never the first', () => {
    expect(stampsFor('active', 0)).toEqual([]);
    expect(stampsFor('active', 1)).toEqual(['duplicate']);
    expect(buildReceipt({ ...ADMISSION, priorPrints: 1 }).stamps).toContain('duplicate');
  });

  it('stamps a voided entry Void and flags it, so it cannot print as valid', () => {
    const model = buildReceipt({ ...ADMISSION, status: 'voided' });
    expect(model.stamps).toContain('void');
    expect(model.voided).toBe(true);
    expect(buildReceipt({ ...ADMISSION, status: 'voided', priorPrints: 2 }).stamps).toEqual([
      'void',
      'duplicate',
    ]);
  });
});

describe('receipt layout', () => {
  it('prints the all-charges-inclusive note in English and Bangla, with no VAT row', () => {
    const model = buildReceipt(ADMISSION);
    expect(model.rows.some((row) => row.key === 'vat')).toBe(false);
    const ops = planReceipt(model, labels);
    expect(
      ops.some((op) => op.kind === 'text' && op.text === labels.inclusiveNote),
    ).toBe(true);
    expect(
      ops.some((op) => op.kind === 'bangla' && op.text === labels.bn.inclusiveNote),
    ).toBe(true);
  });

  it('draws Bangla labels and Bangla values through the shaped path', () => {
    const ops = planReceipt(buildReceipt(ADMISSION), labels);
    const bangla = ops.filter((op) => op.kind === 'bangla');
    // Title, one Bangla label per row, plus the Bangla student and guardian values.
    expect(bangla.length).toBeGreaterThan(8);
    expect(bangla.some((op) => op.text === labels.bn.title)).toBe(true);
    expect(bangla.some((op) => op.text === 'রহিম উদ্দিন')).toBe(true);
    // The amount is digits, so it stays a real text run with the embedded font.
    expect(ops.some((op) => op.kind === 'text' && op.text === '৳2,500.00')).toBe(true);
    expect(hasBengali('৳2,500.00')).toBe(false);
    expect(hasBengali('শিক্ষার্থীর নাম')).toBe(true);
  });

  it('places every op on the A5 page', () => {
    const ops = planReceipt(
      buildReceipt({ ...ADMISSION, status: 'voided', priorPrints: 1 }),
      labels,
    );
    for (const op of ops) {
      if (op.kind === 'text' || op.kind === 'bangla') {
        expect(op.y).toBeGreaterThan(0);
        expect(op.y).toBeLessThan(210);
      }
      if (op.kind === 'box') {
        expect(op.x + op.w).toBeLessThanOrEqual(148);
      }
    }
  });

  it('does not print the same name twice in the header', () => {
    const print = (legalName: string) =>
      planReceipt(
        buildReceipt({ ...ADMISSION, legalName, centerName: 'Bansree 2' }),
        labels,
      ).filter((op) => (op.kind === 'text' || op.kind === 'bangla') && op.text === legalName)
        .length;
    expect(print('Bansree 2')).toBe(1);
    expect(print('Bansree 2 Kumon Centre')).toBe(1);
  });

  it('keeps the amount box clear of the row above it', () => {
    const ops = planReceipt(buildReceipt(ADMISSION), labels);
    const box = ops.find((op) => op.kind === 'box');
    const rules = ops.filter(
      (op): op is Extract<(typeof ops)[number], { kind: 'rule' }> => op.kind === 'rule',
    );
    const previousRule = rules.filter((rule) => box && rule.y1 < box.y).at(-1);
    expect(box).toBeDefined();
    expect(previousRule).toBeDefined();
    if (box && previousRule) expect(box.y).toBeGreaterThan(previousRule.y1 + 1);
  });

  it('builds a one-page PDF, with or without the embedded font', () => {
    const model = buildReceipt(ADMISSION);
    const raster = () => ({
      dataUrl:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      widthMm: 10,
      heightMm: 3,
      baselineMm: 2.2,
    });

    const plain = buildReceiptPdf(model, labels, { rasterize: raster, fontBase64: null });
    expect(plain.getNumberOfPages()).toBe(1);
    expect(plain.output('arraybuffer').byteLength).toBeGreaterThan(1000);

    const withFont = buildReceiptPdf(model, labels, { rasterize: raster, fontBase64: PDF_FONT });
    expect(withFont.getNumberOfPages()).toBe(1);
    expect(withFont.output('arraybuffer').byteLength).toBeGreaterThan(
      plain.output('arraybuffer').byteLength,
    );
  });

  it('refuses to print a Bangla run when there is no canvas', () => {
    // A receipt with broken conjuncts is worse than a clear message (plan 024 §14.3).
    expect(() =>
      buildReceiptPdf(buildReceipt(ADMISSION), labels, {
        rasterize: () => null,
        fontBase64: null,
      }),
    ).toThrow(ReceiptFontUnavailableError);
  });
});

describe('receipt helpers', () => {
  it('names the file after the entry number, and falls back to the local id', () => {
    expect(receiptFileName('E-202612-000012', '#LOCAL-8f21')).toBe('receipt-E-202612-000012.pdf');
    expect(receiptFileName(null, '#LOCAL-8f21')).toBe('receipt-LOCAL-8f21.pdf');
  });

  it('prints the month paid for in words', () => {
    expect(monthLabel('2026-12-01')).toBe('December 2026');
    expect(monthLabel(null)).toBeNull();
  });
});
