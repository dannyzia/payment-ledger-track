import { z } from 'zod';

/**
 * Student IDs (plan 024 §5, owner answer CLT-D-041):
 * the center ID (four letters and one digit, e.g. `BANS2`), then the enrolment
 * day as YYMMDD, then the three-digit roll of that day.
 *
 * Example: `BANS2` + `261213` + `001` = `BANS2261213001`.
 */
export const CENTER_ID_PATTERN = /^[A-Z]{4}[0-9]$/;
export const STUDENT_ID_PATTERN = /^[A-Z]{4}[0-9][0-9]{6}[0-9]{3}$/;

export const centerIdSchema = z
  .string()
  .regex(CENTER_ID_PATTERN, 'A center ID is four capital letters and one digit, for example BANS2');

export const studentIdSchema = z
  .string()
  .regex(STUDENT_ID_PATTERN, 'A student ID is the center ID, then YYMMDD, then three digits');

/** The five fee heads of every center, in the owner's order. */
export const FEE_HEAD_CODES = ['ADMISSION', 'TUITION_1', 'TUITION_2', 'HALF_1', 'HALF_2'] as const;

export type FeeHeadCode = (typeof FEE_HEAD_CODES)[number];
export type FeeHeadKind = 'admission' | 'tuition' | 'half';
export type StudentStatus = 'active' | 'inactive' | 'withdrawn';

export interface StudentIdParts {
  centerId: string;
  /** YYMMDD, the day the roll was allocated. */
  day: string;
  /** The three-digit roll of that day. */
  seq: number;
}

/**
 * Builds a student ID. `day` is a `YYYY-MM-DD` date.
 * Throws when the center ID or the counter is out of range, so a bad value can
 * never reach a printed receipt.
 */
export function formatStudentId(centerId: string, day: string, seq: number): string {
  if (!CENTER_ID_PATTERN.test(centerId)) {
    throw new TypeError(`Invalid center ID: "${centerId}"`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new TypeError(`Invalid day: "${day}"`);
  }
  if (!Number.isInteger(seq) || seq < 1 || seq > 999) {
    throw new RangeError(`Roll counter out of range: ${seq}`);
  }
  const yy = day.slice(2, 4);
  const mm = day.slice(5, 7);
  const dd = day.slice(8, 10);
  return `${centerId}${yy}${mm}${dd}${String(seq).padStart(3, '0')}`;
}

/** Reads a student ID back into its parts, or returns null when the shape is wrong. */
export function parseStudentId(id: string): StudentIdParts | null {
  if (!STUDENT_ID_PATTERN.test(id)) return null;
  return {
    centerId: id.slice(0, 5),
    day: id.slice(5, 11),
    seq: Number(id.slice(11)),
  };
}
