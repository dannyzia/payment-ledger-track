import { describe, expect, it } from 'vitest';
import type { LocalEntry } from '$lib/db';
import { findDuplicateFeeEntry, periodStartFor } from './duplicates';

/**
 * CLT-D-044: the client rule must agree with `fn_entries_fee_guard`. These cases mirror
 * the database suite in `tests/db/fee_duplicates.test.ts`.
 */

function entry(overrides: Partial<LocalEntry>): LocalEntry {
  return {
    local_id: '#LOCAL-1',
    entry_date: '2026-12-14',
    customer_name: 'Ayesha Rahman',
    sub_qty: 1,
    method_id: 'method-1',
    gross_poisha: '250000',
    vat_poisha: '0',
    commission_poisha: '105000',
    charge_poisha: '2875',
    business_charge_poisha: '2875',
    customer_charge_poisha: '0',
    net_poisha: '142125',
    rate_profile_id: 'profile-1',
    snapshot: {} as LocalEntry['snapshot'],
    status: 'active',
    sync_status: 'synced',
    created_at: '2026-12-14T10:00:00.000Z',
    ...overrides,
  } as LocalEntry;
}

const TUITION = 'head-tuition';
const ADMISSION = 'head-admission';
const HALF = 'head-half';

describe('findDuplicateFeeEntry', () => {
  it('finds an active monthly charge for the same student, head and month', () => {
    const rows = [
      entry({
        student_id: 's1',
        fee_head_id: TUITION,
        period_month: '2026-12-01',
      }),
    ];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: TUITION,
        headKind: 'tuition',
        periodMonth: '2026-12-01',
      }),
    ).not.toBeNull();
  });

  it('allows the next month', () => {
    const rows = [entry({ student_id: 's1', fee_head_id: TUITION, period_month: '2026-12-01' })];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: TUITION,
        headKind: 'tuition',
        periodMonth: '2027-01-01',
      }),
    ).toBeNull();
  });

  it('treats the two halves of a month as different periods', () => {
    const rows = [entry({ student_id: 's1', fee_head_id: HALF, period_month: '2026-12-01' })];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: HALF,
        headKind: 'half',
        periodMonth: '2026-12-16',
      }),
    ).toBeNull();
  });

  it('allows a monthly charge again after the first was voided', () => {
    const rows = [
      entry({
        student_id: 's1',
        fee_head_id: TUITION,
        period_month: '2026-12-01',
        status: 'voided',
      }),
    ];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: TUITION,
        headKind: 'tuition',
        periodMonth: '2026-12-01',
      }),
    ).toBeNull();
  });

  it('keeps an admission fee one-time even after a void', () => {
    const rows = [entry({ student_id: 's1', fee_head_id: ADMISSION, status: 'voided' })];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: ADMISSION,
        headKind: 'admission',
        periodMonth: null,
      }),
    ).not.toBeNull();
  });

  it('does not count a superseded entry, because its replacement is the live charge', () => {
    const rows = [entry({ student_id: 's1', fee_head_id: ADMISSION, status: 'superseded' })];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: ADMISSION,
        headKind: 'admission',
        periodMonth: null,
      }),
    ).toBeNull();
  });

  it('ignores another student and another head', () => {
    const rows = [
      entry({ student_id: 's2', fee_head_id: TUITION, period_month: '2026-12-01' }),
      entry({ student_id: 's1', fee_head_id: HALF, period_month: '2026-12-01' }),
    ];

    expect(
      findDuplicateFeeEntry(rows, {
        studentId: 's1',
        headId: TUITION,
        headKind: 'tuition',
        periodMonth: '2026-12-01',
      }),
    ).toBeNull();
  });
});

describe('periodStartFor', () => {
  it('gives no period to an admission head', () => {
    expect(periodStartFor('admission', '2026-12', 'first')).toBeNull();
  });

  it('gives the 1st to a monthly head', () => {
    expect(periodStartFor('tuition', '2026-12', 'second')).toBe('2026-12-01');
  });

  it('gives the 1st or the 16th to a half head', () => {
    expect(periodStartFor('half', '2026-12', 'first')).toBe('2026-12-01');
    expect(periodStartFor('half', '2026-12', 'second')).toBe('2026-12-16');
  });
});
