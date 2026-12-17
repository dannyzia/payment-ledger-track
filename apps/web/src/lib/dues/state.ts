/**
 * Pure due-lifecycle helpers (Plan 025 §4.6). No floats, no DOM, no server imports:
 * the `/pending` screen and the API route share the same state and summary logic.
 */

export type DueDisplayState = 'done' | 'waived' | 'scheduled' | 'upcoming' | 'pending' | 'overdue';

export interface DueDisplayInput {
  status: 'pending' | 'paid' | 'waived';
  upcoming_from: string;
  due_date: string;
  last_payment_date: string;
}

export interface DueSummaryRow extends DueDisplayInput {
  amount_poisha: string;
}

export interface DuesSummary {
  total: number;
  done: number;
  upcoming: number;
  pending: number;
  overdue: number;
  scheduled: number;
  waived: number;
  totalPoisha: string;
  collectedPoisha: string;
  pendingPoisha: string;
}

const DHAKA_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Dhaka',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's calendar date in Asia/Dhaka as `YYYY-MM-DD`. */
export function todayDhakaDate(now: Date = new Date()): string {
  const parts = DHAKA_DATE_FORMAT.formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value ?? '0000';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

function shiftMonth(yyyyMm: string, delta: number): string {
  const [yearPart, monthPart] = yyyyMm.split('-');
  const totalMonths = Number(yearPart) * 12 + (Number(monthPart) - 1) + delta;
  const year = Math.floor(totalMonths / 12);
  const month = (((totalMonths % 12) + 12) % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** The month after `YYYY-MM`. */
export function nextMonthOf(yyyyMm: string): string {
  return shiftMonth(yyyyMm, 1);
}

/** The month before `YYYY-MM`. */
export function prevMonthOf(yyyyMm: string): string {
  return shiftMonth(yyyyMm, -1);
}

/** True once the day-of-month has reached the upcoming-notice day. */
export function isUpcomingMonthVisible(todayDhaka: string, upcomingNoticeDay: number): boolean {
  const day = Number(todayDhaka.slice(8, 10));
  return day >= upcomingNoticeDay;
}

export function computeDueDisplayState(due: DueDisplayInput, todayDhaka: string): DueDisplayState {
  if (due.status === 'paid') return 'done';
  if (due.status === 'waived') return 'waived';
  if (todayDhaka < due.upcoming_from) return 'scheduled';
  if (todayDhaka < due.due_date) return 'upcoming';
  if (todayDhaka <= due.last_payment_date) return 'pending';
  return 'overdue';
}

/**
 * Counts per display state plus integer-poisha totals, computed with BigInt only.
 * Collected is the sum of `paid` dues; pending is the sum of `pending` dues still
 * unpaid (scheduled, upcoming, pending and overdue); waived amounts count in total
 * only.
 */
export function summarizeDues(rows: DueSummaryRow[], todayDhaka: string): DuesSummary {
  const counts = {
    total: 0,
    done: 0,
    upcoming: 0,
    pending: 0,
    overdue: 0,
    scheduled: 0,
    waived: 0,
  };
  let totalPoisha = 0n;
  let collectedPoisha = 0n;
  let pendingPoisha = 0n;

  for (const row of rows) {
    const state = computeDueDisplayState(row, todayDhaka);
    counts.total += 1;
    counts[state] += 1;
    const amount = BigInt(row.amount_poisha === '' ? '0' : row.amount_poisha);
    totalPoisha += amount;
    if (row.status === 'paid') {
      collectedPoisha += amount;
    } else if (row.status === 'pending') {
      pendingPoisha += amount;
    }
  }

  return {
    ...counts,
    totalPoisha: totalPoisha.toString(),
    collectedPoisha: collectedPoisha.toString(),
    pendingPoisha: pendingPoisha.toString(),
  };
}
