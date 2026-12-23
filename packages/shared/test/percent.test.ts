import { describe, it, expect } from 'vitest';
import { parsePercentToBp, formatBpToPercent } from '../src/index.js';

describe('CLT-D-062 percentage string conversion helpers', () => {
  it('parses valid percentage strings to integer basis points', () => {
    expect(parsePercentToBp('0')).toBe(0);
    expect(parsePercentToBp('0.01')).toBe(1);
    expect(parsePercentToBp('1.15')).toBe(115);
    expect(parsePercentToBp('1.5')).toBe(150);
    expect(parsePercentToBp('42')).toBe(4200);
    expect(parsePercentToBp('42.5')).toBe(4250);
    expect(parsePercentToBp('100')).toBe(10000);
    expect(parsePercentToBp('100.00')).toBe(10000);
    expect(parsePercentToBp('15%')).toBe(1500);
    expect(parsePercentToBp('  15 %  ')).toBe(1500);
  });

  it('rejects invalid percentage strings', () => {
    const invalid = [
      '',
      '   ',
      '-1',
      '-0.01',
      '100.01',
      '101',
      '1.155',
      '1.2.3',
      'abc',
      '1e2',
      '%',
      '15%%',
      '.5',
      '1.',
    ];
    for (const input of invalid) {
      expect(() => parsePercentToBp(input), input).toThrow(Error);
    }
  });

  it('formats integer basis points to percentage strings', () => {
    expect(formatBpToPercent(0)).toBe('0');
    expect(formatBpToPercent(1)).toBe('0.01');
    expect(formatBpToPercent(10)).toBe('0.1');
    expect(formatBpToPercent(115)).toBe('1.15');
    expect(formatBpToPercent(150)).toBe('1.5');
    expect(formatBpToPercent(4200)).toBe('42');
    expect(formatBpToPercent(4250)).toBe('42.5');
    expect(formatBpToPercent(10000)).toBe('100');
  });

  it('throws RangeError for non-integer or out-of-range basis points', () => {
    for (const bp of [-1, 10001, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatBpToPercent(bp), String(bp)).toThrow(RangeError);
    }
  });

  it('round-trips every integer basis point from 0 to 10000', () => {
    for (let bp = 0; bp <= 10000; bp += 1) {
      expect(parsePercentToBp(formatBpToPercent(bp))).toBe(bp);
    }
  });
});
