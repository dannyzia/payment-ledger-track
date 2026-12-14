import { describe, expect, it } from 'vitest';
import {
  formatStudentId,
  parseStudentId,
  STUDENT_ID_PATTERN,
  centerIdSchema,
} from '../src/students.js';

describe('student IDs (plan 024 §5)', () => {
  it('builds the owner example', () => {
    expect(formatStudentId('BANS2', '2026-12-13', 1)).toBe('BANS2261213001');
  });

  it('pads the roll to three digits', () => {
    expect(formatStudentId('MOHK1', '2026-01-02', 42)).toBe('MOHK1260102042');
    expect(formatStudentId('RAMP1', '2026-01-02', 999)).toBe('RAMP1260102999');
  });

  it('refuses a wrong center ID and a short counter', () => {
    expect(() => formatStudentId('BANS', '2026-12-13', 1)).toThrow(/Invalid center ID/);
    expect(() => formatStudentId('bans2', '2026-12-13', 1)).toThrow(/Invalid center ID/);
    expect(() => formatStudentId('BANS2', '2026-12-13', 0)).toThrow(/out of range/);
    expect(() => formatStudentId('BANS2', '2026-12-13', 1000)).toThrow(/out of range/);
  });

  it('parses a valid id and rejects a malformed one', () => {
    expect(parseStudentId('BANS2261213001')).toEqual({
      centerId: 'BANS2',
      day: '261213',
      seq: 1,
    });
    expect(parseStudentId('BANS226121300')).toBeNull();
    expect(parseStudentId('BANS22612130011')).toBeNull();
  });

  it('accepts only four letters and one digit as a center ID', () => {
    expect(centerIdSchema.safeParse('BANS2').success).toBe(true);
    expect(centerIdSchema.safeParse('BANS22').success).toBe(false);
    expect(centerIdSchema.safeParse('BANSE').success).toBe(false);
    expect(STUDENT_ID_PATTERN.test('BANS2261213001')).toBe(true);
  });
});
