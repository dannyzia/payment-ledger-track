import {
  db,
  type CachedAppSettings,
  type CachedCommunicationLog,
  type CachedFeeDue,
  type CachedFeeHead,
  type CachedMessageTemplate,
  type LocalEntry,
  type LocalStudent,
} from '$lib/db';
import {
  computeDueDisplayState,
  prevMonthOf,
  todayDhakaDate,
  type DueDisplayState,
} from '$lib/dues/state';

/**
 * Plan 025 §5.4 (CLT-T-121): offline-first dues assembly.
 *
 * The cache holds server dues, students, fee heads and communication attempts. An
 * active fee entry saved on this device is merged in by `(student_id, month)` so an
 * offline payment immediately shows Green Done and opens its local receipt before the
 * sync push reaches the server and marks `fee_dues` paid.
 */

export function normalizePeriodMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(0[1-9]|1[0-2])/.exec(value);
  if (!match) return null;
  return `${match[1]}-${match[2]}`;
}

export interface AssembledStudent {
  id: string;
  name: string;
  rollNo: string | null;
  guardianName: string;
  guardianPhone1: string;
  guardianPhone2?: string | null | undefined;
  guardianWhatsapp?: string | null | undefined;
  guardianEmail?: string | null | undefined;
  status: string;
}

export interface AssembledFeeHead {
  id: string;
  code: string;
  name: string;
  kind: string;
}

export interface AssembledCommunication {
  id: string;
  channel: string;
  language: string | null;
  recipient: string;
  sent_at: string;
}

export interface LocalDueRow {
  id: string;
  centerId?: string | undefined;
  studentId: string;
  feeHeadId: string;
  /** `YYYY-MM` (Asia/Dhaka month). */
  periodMonth: string;
  amountPoisha: string;
  dueDate: string;
  lastPaymentDate: string;
  upcomingFrom: string;
  isOneTimeHalfMonth: boolean;
  status: 'pending' | 'paid' | 'waived';
  paidEntryId: string | null;
  paidAt: string | null;
  waiveReason: string | null;
  displayState: DueDisplayState;
  student: AssembledStudent | null;
  feeHead: AssembledFeeHead | null;
  latestCommunication: AssembledCommunication | null;
  /** True when this device holds the active fee entry that settles the due. */
  localPayment: boolean;
}

/** A due row from `GET /api/v1/dues`. */
export interface ApiDueRow {
  id: string;
  center_id?: string | null;
  student_id: string;
  fee_head_id: string;
  period_month: string;
  amountPoisha?: string | number | null;
  amount_poisha?: string | number | null;
  due_date: string;
  last_payment_date: string;
  upcoming_from: string;
  is_one_time_half_month: boolean;
  status: 'pending' | 'paid' | 'waived';
  paid_entry_id?: string | null;
  paid_at?: string | null;
  waived_by?: string | null;
  waive_reason?: string | null;
  waived_at?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  student?: {
    id?: string;
    name?: string;
    roll_no?: string | null;
    guardian_name?: string;
    guardian_phone_1?: string;
    guardian_phone_2?: string | null;
    guardian_whatsapp?: string | null;
    guardian_email?: string | null;
    status?: string;
  } | null;
  feeHead?: { id?: string; code?: string; name?: string; kind?: string } | null;
  latestCommunication?: {
    id?: string;
    channel: string;
    language?: string | null;
    recipient: string;
    sent_at: string;
  } | null;
}

function toCachedFeeDue(row: ApiDueRow): CachedFeeDue {
  const month = normalizePeriodMonth(row.period_month);
  return {
    id: row.id,
    center_id: row.center_id ?? undefined,
    student_id: row.student_id,
    fee_head_id: row.fee_head_id,
    period_month: month ? `${month}-01` : row.period_month,
    amount_poisha: String(row.amountPoisha ?? row.amount_poisha ?? '0'),
    due_date: row.due_date,
    last_payment_date: row.last_payment_date,
    upcoming_from: row.upcoming_from,
    is_one_time_half_month: Boolean(row.is_one_time_half_month),
    status: row.status,
    paid_entry_id: row.paid_entry_id ?? null,
    paid_at: row.paid_at ?? null,
    waived_by: row.waived_by ?? null,
    waive_reason: row.waive_reason ?? null,
    waived_at: row.waived_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at ?? undefined,
    updated_at: row.updated_at ?? undefined,
  };
}

/**
 * Copies one month's dues returned by `GET /api/v1/dues` into Dexie. Existing rows
 * for that month are replaced so a deleted or stale due does not linger; other months
 * stay cached. The latest attempt per due is stored too, so the badge works offline.
 */
export async function storeMonthDuesFromApi(
  dues: ApiDueRow[],
  month: string,
  database: typeof db = db,
): Promise<void> {
  const normalized = normalizePeriodMonth(month);
  if (!normalized) return;
  const periodKey = `${normalized}-01`;
  const rows = dues.map(toCachedFeeDue).filter((row) => row.period_month === periodKey);

  await database.transaction('rw', database.feeDues, database.communicationLogs, async () => {
    const existing = await database.feeDues.where('period_month').equals(periodKey).toArray();
    if (existing.length > 0) {
      await database.feeDues.bulkDelete(existing.map((row) => row.id));
    }
    if (rows.length > 0) {
      await database.feeDues.bulkPut(rows);
    }

    const logs: CachedCommunicationLog[] = [];
    for (const due of dues) {
      const latest = due.latestCommunication;
      if (!latest?.id) continue;
      logs.push({
        id: latest.id,
        center_id: due.center_id ?? undefined,
        student_id: due.student_id,
        due_id: due.id,
        channel: latest.channel as CachedCommunicationLog['channel'],
        language: (latest.language as 'en' | 'bn' | null | undefined) ?? null,
        recipient: latest.recipient,
        sent_at: latest.sent_at,
      });
    }
    if (logs.length > 0) {
      await database.communicationLogs.bulkPut(logs);
    }
  });
}

/** Replaces the cached message templates with the delivered list. */
export async function storeTemplatesFromApi(
  templates: CachedMessageTemplate[],
  database: typeof db = db,
): Promise<void> {
  await database.transaction('rw', database.messageTemplates, async () => {
    await database.messageTemplates.clear();
    if (templates.length > 0) {
      await database.messageTemplates.bulkPut(templates);
    }
  });
}

/** Saves an optimistic attempt on this device so the badge updates with no network. */
export async function addLocalCommunicationLog(
  log: CachedCommunicationLog,
  database: typeof db = db,
): Promise<void> {
  await database.communicationLogs.put(log);
}

/** The cached center settings row, or undefined when no pull has run yet. */
export async function loadCachedSettings(
  database: typeof db = db,
): Promise<CachedAppSettings | undefined> {
  const byKey = await database.appSettings.get('true');
  if (byKey) return byKey;
  const rows = await database.appSettings.toArray();
  return rows[0];
}

function latestLogForDue(
  logs: CachedCommunicationLog[],
  dueId: string,
): AssembledCommunication | null {
  let latest: CachedCommunicationLog | null = null;
  for (const log of logs) {
    if (log.due_id !== dueId) continue;
    if (!latest || log.sent_at > latest.sent_at) latest = log;
  }
  if (!latest) return null;
  return {
    id: latest.id,
    channel: latest.channel,
    language: latest.language ?? null,
    recipient: latest.recipient ?? '',
    sent_at: latest.sent_at,
  };
}

function studentView(student: LocalStudent | undefined): AssembledStudent | null {
  if (!student) return null;
  return {
    id: student.id,
    name: student.name,
    rollNo: student.roll_no,
    guardianName: student.guardian_name,
    guardianPhone1: student.guardian_phone_1,
    guardianPhone2: student.guardian_phone_2 ?? null,
    guardianWhatsapp: student.guardian_whatsapp ?? null,
    guardianEmail: student.guardian_email ?? null,
    status: student.status,
  };
}

function headView(head: CachedFeeHead | undefined): AssembledFeeHead | null {
  if (!head) return null;
  return { id: head.id, code: head.code, name: head.name, kind: head.kind };
}

function entryKey(studentId: string, periodMonth: string): string {
  return `${studentId}:${periodMonth}`;
}

/**
 * Assembles one month's dues from Dexie. An active local fee entry for the same
 * student and month turns a pending due into Green Done (linking to the local receipt)
 * and also adds a Done row when the due itself has not been generated yet.
 */
export async function loadMonthDues(
  month: string,
  todayDhaka: string = todayDhakaDate(),
  database: typeof db = db,
): Promise<LocalDueRow[]> {
  const normalized = normalizePeriodMonth(month);
  if (!normalized) return [];
  const periodKey = `${normalized}-01`;

  const [feeDues, students, heads, logs, entries] = await Promise.all([
    database.feeDues.where('period_month').equals(periodKey).toArray(),
    database.localStudents.toArray(),
    database.feeHeads.toArray(),
    database.communicationLogs.toArray(),
    database.entries.toArray(),
  ]);

  const studentById = new Map(students.map((student) => [student.id, student]));
  const headById = new Map(heads.map((head) => [head.id, head]));
  const headByCode = new Map(heads.map((head) => [head.code, head]));

  const activeFeeEntries = entries.filter(
    (entry: LocalEntry) =>
      entry.status === 'active' &&
      Boolean(entry.student_id) &&
      normalizePeriodMonth(entry.period_month) === normalized,
  );
  const entryByStudent = new Map<string, LocalEntry>();
  for (const entry of activeFeeEntries) {
    if (entry.student_id && !entryByStudent.has(entry.student_id)) {
      entryByStudent.set(entry.student_id, entry);
    }
  }

  const rows: LocalDueRow[] = [];
  const seenStudents = new Set<string>();

  for (const due of feeDues) {
    const student = studentView(studentById.get(due.student_id));
    const head = headView(headById.get(due.fee_head_id));
    const localEntry = due.status === 'pending' ? entryByStudent.get(due.student_id) : undefined;
    const status = localEntry ? 'paid' : due.status;
    const paidEntryId = localEntry ? localEntry.id : (due.paid_entry_id ?? null);
    rows.push({
      id: due.id,
      centerId: due.center_id,
      studentId: due.student_id,
      feeHeadId: due.fee_head_id,
      periodMonth: normalized,
      amountPoisha: due.amount_poisha,
      dueDate: due.due_date,
      lastPaymentDate: due.last_payment_date,
      upcomingFrom: due.upcoming_from,
      isOneTimeHalfMonth: due.is_one_time_half_month,
      status,
      paidEntryId,
      paidAt: localEntry ? localEntry.created_at : (due.paid_at ?? null),
      waiveReason: due.waive_reason ?? null,
      displayState: computeDueDisplayState(
        {
          status,
          upcoming_from: due.upcoming_from,
          due_date: due.due_date,
          last_payment_date: due.last_payment_date,
        },
        todayDhaka,
      ),
      student,
      feeHead: head,
      latestCommunication: latestLogForDue(logs, due.id),
      localPayment: Boolean(localEntry),
    });
    seenStudents.add(due.student_id);
  }

  // A fee taken before the due was generated still shows Green Done offline.
  for (const entry of activeFeeEntries) {
    const studentId = entry.student_id;
    if (!studentId || seenStudents.has(studentId)) continue;
    const periodMonth = normalized;
    const headName = entry.sub_description ?? headById.get(entry.fee_head_id ?? '')?.name ?? '';
    const head = headById.get(entry.fee_head_id ?? '');
    const student = studentView(studentById.get(studentId));
    rows.push({
      id: `local:${entry.id}`,
      centerId: entry.center_id,
      studentId,
      feeHeadId: entry.fee_head_id ?? head?.id ?? headByCode.get('TUITION_1')?.id ?? '',
      periodMonth,
      amountPoisha: entry.gross_poisha,
      dueDate: `${periodMonth}-01`,
      lastPaymentDate: `${periodMonth}-10`,
      upcomingFrom: `${prevMonthOf(periodMonth)}-20`,
      isOneTimeHalfMonth: head?.kind === 'half',
      status: 'paid',
      paidEntryId: entry.id,
      paidAt: entry.created_at,
      waiveReason: null,
      displayState: 'done',
      student: student ?? {
        id: studentId,
        name: entry.customer_name,
        rollNo: null,
        guardianName: '',
        guardianPhone1: '',
        guardianPhone2: null,
        guardianWhatsapp: null,
        guardianEmail: null,
        status: 'active',
      },
      feeHead: head
        ? headView(head)
        : headName
          ? { id: '', code: '', name: headName, kind: 'tuition' }
          : null,
      latestCommunication: null,
      localPayment: true,
    });
    seenStudents.add(studentId);
  }

  rows.sort((a, b) => {
    const left = a.student?.name ?? a.id;
    const right = b.student?.name ?? b.id;
    const byName = left.localeCompare(right);
    if (byName !== 0) return byName;
    return (a.student?.rollNo ?? '').localeCompare(b.student?.rollNo ?? '');
  });
  return rows;
}

export { entryKey };
