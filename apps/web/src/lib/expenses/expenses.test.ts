import { describe, it, expect } from 'vitest';
import { mulBp } from '@clt/calc';
import { computeExpenseCharge, formatExpenseNumber, resolveFiscalPeriodRange } from './calc';

describe('computeExpenseCharge (Plan 026 half-up method charges)', () => {
  it('matches @clt/calc mulBp for representative amounts and rates', () => {
    const cases: Array<[bigint, number]> = [
      [0n, 115],
      [1000n, 115],
      [100000n, 115],
      [12345n, 150],
      [999999n, 4200],
      [1n, 5000],
    ];
    for (const [amount, bp] of cases) {
      const result = computeExpenseCharge(amount, bp);
      expect(result.chargePoisha).toBe(mulBp(amount, bp));
      expect(result.totalOutflowPoisha).toBe(amount + result.chargePoisha);
    }
  });

  it('rounds half up (1000 * 115 bp = 12 poisha)', () => {
    expect(computeExpenseCharge(1000n, 115)).toEqual({
      chargePoisha: 12n,
      totalOutflowPoisha: 1012n,
    });
  });

  it('guards negative amounts and invalid basis points', () => {
    expect(() => computeExpenseCharge(-1n, 0)).toThrow(RangeError);
    expect(() => computeExpenseCharge(100n, -1)).toThrow(RangeError);
    expect(() => computeExpenseCharge(100n, 10001)).toThrow(RangeError);
    expect(() => computeExpenseCharge(100n, 1.5)).toThrow(RangeError);
    expect(() => computeExpenseCharge(100n, Number.NaN)).toThrow(RangeError);
  });
});

describe('formatExpenseNumber', () => {
  it('formats bigint, number and string numbers as X-YYYYMM-NNNNNN', () => {
    expect(formatExpenseNumber(1n, '2026-12-10')).toBe('X-202612-000001');
    expect(formatExpenseNumber(42, '2027-01-01')).toBe('X-202701-000042');
    expect(formatExpenseNumber('7', '2026-03-05')).toBe('X-202603-000007');
    expect(formatExpenseNumber('1234567', '2026-03-05')).toBe('X-202603-1234567');
  });

  it('rejects malformed dates and numbers', () => {
    expect(() => formatExpenseNumber(1n, '2026-1-01')).toThrow(RangeError);
    expect(() => formatExpenseNumber('abc', '2026-03-05')).toThrow(RangeError);
    expect(() => formatExpenseNumber(-1, '2026-03-05')).toThrow(RangeError);
  });
});

describe('resolveFiscalPeriodRange', () => {
  it('resolves month presets relative to the reference month', () => {
    expect(resolveFiscalPeriodRange('this_month', '2026-12')).toEqual({
      fromMonth: '2026-12',
      toMonth: '2026-12',
      months: ['2026-12'],
    });
    expect(resolveFiscalPeriodRange('last_month', '2027-01')).toEqual({
      fromMonth: '2026-12',
      toMonth: '2026-12',
      months: ['2026-12'],
    });
    expect(resolveFiscalPeriodRange('last_3_months', '2027-01')).toEqual({
      fromMonth: '2026-11',
      toMonth: '2027-01',
      months: ['2026-11', '2026-12', '2027-01'],
    });
    expect(resolveFiscalPeriodRange('last_6_months', '2026-12')).toEqual({
      fromMonth: '2026-07',
      toMonth: '2026-12',
      months: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
    });
  });

  it('resolves calendar YTD from January through the reference month', () => {
    expect(resolveFiscalPeriodRange('this_year', '2026-03', 'calendar')).toEqual({
      fromMonth: '2026-01',
      toMonth: '2026-03',
      months: ['2026-01', '2026-02', '2026-03'],
    });
    const fullYear = resolveFiscalPeriodRange('this_year', '2026-12', 'calendar');
    expect(fullYear.fromMonth).toBe('2026-01');
    expect(fullYear.toMonth).toBe('2026-12');
    expect(fullYear.months).toHaveLength(12);
  });

  it('resolves bd_fiscal July-June YTD across the Jan-Jun boundary', () => {
    expect(resolveFiscalPeriodRange('this_year', '2026-01', 'bd_fiscal')).toEqual({
      fromMonth: '2025-07',
      toMonth: '2026-01',
      months: ['2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01'],
    });
    expect(resolveFiscalPeriodRange('this_year', '2026-06', 'bd_fiscal')).toEqual({
      fromMonth: '2025-07',
      toMonth: '2026-06',
      months: [
        '2025-07',
        '2025-08',
        '2025-09',
        '2025-10',
        '2025-11',
        '2025-12',
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
      ],
    });
  });

  it('resolves bd_fiscal from July of the reference year for Jul-Dec', () => {
    expect(resolveFiscalPeriodRange('this_year', '2026-07', 'bd_fiscal')).toEqual({
      fromMonth: '2026-07',
      toMonth: '2026-07',
      months: ['2026-07'],
    });
    expect(resolveFiscalPeriodRange('this_year', '2026-12', 'bd_fiscal')).toEqual({
      fromMonth: '2026-07',
      toMonth: '2026-12',
      months: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
    });
    expect(resolveFiscalPeriodRange('this_year', '2027-02', 'bd_fiscal')).toEqual({
      fromMonth: '2026-07',
      toMonth: '2027-02',
      months: [
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
        '2026-12',
        '2027-01',
        '2027-02',
      ],
    });
  });

  it('defaults to calendar mode and rejects a malformed reference month', () => {
    expect(resolveFiscalPeriodRange('this_year', '2026-02')).toEqual(
      resolveFiscalPeriodRange('this_year', '2026-02', 'calendar'),
    );
    expect(() => resolveFiscalPeriodRange('this_month', '2026-13')).toThrow(RangeError);
    expect(() => resolveFiscalPeriodRange('this_month', '2026-1')).toThrow(RangeError);
  });
});
