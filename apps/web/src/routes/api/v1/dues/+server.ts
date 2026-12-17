import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { looseFrom } from '$lib/server/loose-db';
import {
  computeDueDisplayState,
  isUpcomingMonthVisible,
  nextMonthOf,
  summarizeDues,
  todayDhakaDate,
  type DueDisplayState,
  type DueDisplayInput,
  type DueSummaryRow,
} from '$lib/dues/state';

/**
 * GET /api/v1/dues?month=YYYY-MM — month dues with student, fee head, latest
 * communication attempt, display state and summary (Plan 025 §5.3).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

type FeeDueRow = DueDisplayInput & {
  id: string;
  center_id: string;
  student_id: string;
  fee_head_id: string;
  period_month: string;
  amount_poisha: string | number;
  is_one_time_half_month: boolean;
  paid_entry_id: string | null;
  paid_at: string | null;
  waived_by: string | null;
  waive_reason: string | null;
  waived_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type StudentRow = {
  id: string;
  name: string;
  roll_no: string | null;
  guardian_name: string;
  guardian_phone_1: string;
  guardian_phone_2: string | null;
  guardian_whatsapp: string | null;
  guardian_email: string | null;
  status: string;
};

type FeeHeadRow = {
  id: string;
  code: string;
  name: string;
  kind: string;
};

type CommunicationRow = {
  id: string;
  due_id: string | null;
  channel: string;
  language: string | null;
  recipient: string;
  sent_at: string;
};

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcErrorStatus(message: string): number {
  if (message.includes('403')) return 403;
  if (message.includes('404')) return 404;
  if (message.includes('409')) return 409;
  if (message.includes('400')) return 400;
  return 422;
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const requestedCenterId = event.url.searchParams.get('centerId');
  const effectiveCenterId = caller.role === 'super_admin' ? requestedCenterId : caller.centerId;
  if (!effectiveCenterId || !UUID_RE.test(effectiveCenterId)) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const todayDhaka = todayDhakaDate();
  const currentMonth = todayDhaka.slice(0, 7);
  const monthParam = event.url.searchParams.get('month');
  const month = monthParam ?? currentMonth;
  if (!MONTH_RE.test(month)) {
    return jsonResponse(400, { error: 'invalid_month' });
  }

  const supabase = getServiceSupabase();

  const settingsResult = await looseFrom(supabase, 'app_settings')
    .select('fee_upcoming_notice_day, fee_last_payment_day')
    .eq('center_id', effectiveCenterId)
    .maybeSingle();
  const settings = (settingsResult.data ?? {}) as {
    fee_upcoming_notice_day?: number | null;
    fee_last_payment_day?: number | null;
  };
  const upcomingNoticeDay = settings.fee_upcoming_notice_day ?? 20;
  const lastPaymentDay = settings.fee_last_payment_day ?? 10;
  void lastPaymentDay;

  const autoGenerate = event.url.searchParams.get('autoGenerate') !== '0';
  const shouldGenerate =
    autoGenerate &&
    (month === currentMonth ||
      (month === nextMonthOf(currentMonth) &&
        isUpcomingMonthVisible(todayDhaka, upcomingNoticeDay)));

  if (shouldGenerate) {
    const generated = await feesRpc(supabase)('rpc_generate_monthly_dues', {
      p_center_id: effectiveCenterId,
      p_period_month: `${month}-01`,
      p_actor_id: caller.userId,
    });
    if (generated.error) {
      return jsonResponse(rpcErrorStatus(generated.error.message), {
        error: generated.error.message,
      });
    }
  }

  const [duesResult, studentsResult, headsResult, logsResult] = await Promise.all([
    looseFrom(supabase, 'fee_dues')
      .select('*')
      .eq('center_id', effectiveCenterId)
      .eq('period_month', `${month}-01`),
    looseFrom(supabase, 'students')
      .select(
        'id, name, roll_no, guardian_name, guardian_phone_1, guardian_phone_2, guardian_whatsapp, guardian_email, status',
      )
      .eq('center_id', effectiveCenterId),
    looseFrom(supabase, 'fee_heads')
      .select('id, code, name, kind')
      .eq('center_id', effectiveCenterId),
    looseFrom(supabase, 'communication_log')
      .select('id, due_id, channel, language, recipient, sent_at')
      .eq('center_id', effectiveCenterId)
      .order('sent_at', { ascending: false })
      .limit(500),
  ]);

  for (const result of [duesResult, studentsResult, headsResult, logsResult]) {
    if (result.error) {
      return jsonResponse(500, { error: result.error.message });
    }
  }

  const dueRows = (duesResult.data ?? []) as FeeDueRow[];
  const students = new Map(
    ((studentsResult.data ?? []) as StudentRow[]).map((student) => [student.id, student]),
  );
  const heads = new Map(((headsResult.data ?? []) as FeeHeadRow[]).map((head) => [head.id, head]));
  const latestLogByDue = new Map<string, CommunicationRow>();
  for (const log of (logsResult.data ?? []) as CommunicationRow[]) {
    if (log.due_id && !latestLogByDue.has(log.due_id)) {
      latestLogByDue.set(log.due_id, log);
    }
  }

  const dues = dueRows.map((row) => {
    const student = students.get(row.student_id) ?? null;
    const feeHead = heads.get(row.fee_head_id) ?? null;
    const displayState: DueDisplayState = computeDueDisplayState(row, todayDhaka);
    const latestCommunication = latestLogByDue.get(row.id) ?? null;
    return {
      id: row.id,
      center_id: row.center_id,
      student_id: row.student_id,
      fee_head_id: row.fee_head_id,
      period_month: row.period_month,
      amountPoisha: String(row.amount_poisha),
      due_date: row.due_date,
      last_payment_date: row.last_payment_date,
      upcoming_from: row.upcoming_from,
      is_one_time_half_month: row.is_one_time_half_month,
      status: row.status,
      paid_entry_id: row.paid_entry_id,
      paid_at: row.paid_at,
      waived_by: row.waived_by,
      waive_reason: row.waive_reason,
      waived_at: row.waived_at,
      created_by: row.created_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
      displayState,
      student: student
        ? {
            id: student.id,
            name: student.name,
            roll_no: student.roll_no,
            guardian_name: student.guardian_name,
            guardian_phone_1: student.guardian_phone_1,
            guardian_phone_2: student.guardian_phone_2,
            guardian_whatsapp: student.guardian_whatsapp,
            guardian_email: student.guardian_email,
            status: student.status,
          }
        : null,
      feeHead: feeHead
        ? { id: feeHead.id, code: feeHead.code, name: feeHead.name, kind: feeHead.kind }
        : null,
      latestCommunication: latestCommunication
        ? {
            id: latestCommunication.id,
            channel: latestCommunication.channel,
            language: latestCommunication.language,
            recipient: latestCommunication.recipient,
            sent_at: latestCommunication.sent_at,
          }
        : null,
    };
  });

  const summaryRows: DueSummaryRow[] = dueRows.map((row) => ({
    status: row.status,
    upcoming_from: row.upcoming_from,
    due_date: row.due_date,
    last_payment_date: row.last_payment_date,
    amount_poisha: String(row.amount_poisha),
  }));
  const summary = summarizeDues(summaryRows, todayDhaka);

  return jsonResponse(200, {
    month,
    centerId: effectiveCenterId,
    dues,
    summary,
  });
};
