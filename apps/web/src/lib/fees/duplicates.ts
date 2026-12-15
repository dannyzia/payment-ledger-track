import type { LocalEntry } from '$lib/db';

/**
 * CLT-T-105 (plan 024 §8.3, CLT-D-044): the client half of the duplicate-fee rule.
 *
 * The database is authoritative (`fn_entries_fee_guard`). This function exists so the
 * counter sees the clash before the save, and so the same rule is testable without a
 * database. It must agree with the trigger:
 *
 *  - an admission head is one charge per student, and a voided admission still counts;
 *  - a tuition or half head is one *active* charge per student, head and period, so a
 *    voided charge may be taken again;
 *  - a superseded entry is not a duplicate, because its replacement is the live charge.
 */

export type FeeHeadKind = 'admission' | 'tuition' | 'half';

export interface FeeIdentity {
  studentId: string;
  headId: string;
  headKind: FeeHeadKind;
  /** `YYYY-MM-01` or `YYYY-MM-16`; null for an admission head. */
  periodMonth: string | null;
}

export function findDuplicateFeeEntry(
  entries: readonly LocalEntry[],
  fee: FeeIdentity,
): LocalEntry | null {
  const match = entries.find((entry) => {
    if (entry.student_id !== fee.studentId) return false;
    if (entry.fee_head_id !== fee.headId) return false;

    if (fee.headKind === 'admission') {
      // No period on an admission fee. A voided one still blocks a second charge.
      return entry.period_month === undefined && entry.status !== 'superseded';
    }

    return entry.status === 'active' && entry.period_month === (fee.periodMonth ?? undefined);
  });

  return match ?? null;
}

/** The period start a head needs: none for admission, the 1st or 16th otherwise. */
export function periodStartFor(
  kind: FeeHeadKind,
  month: string,
  half: 'first' | 'second',
): string | null {
  if (kind === 'admission') return null;
  if (kind === 'half' && half === 'second') return `${month}-16`;
  return `${month}-01`;
}
