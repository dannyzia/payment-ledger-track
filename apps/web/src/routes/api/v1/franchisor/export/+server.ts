import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
  FRANCHISOR_MONTH_REGEX,
  type FranchisorCenterDetail,
  type FranchisorCommissionRow,
  type FranchisorRevenueByCenterRow,
  type FranchisorStudentHistoryRow,
} from '@clt/shared';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { escapeCsvField, formatPoishaForCsv } from '$lib/reports/export-csv';

/**
 * GET /api/v1/franchisor/export — Plan 027 §4 (CSV only in Step 2).
 * Streams the chosen read through the shared CSV escaping helper, writes one
 * `export` access-log row per center touched, and returns a fixed filename prefix.
 */

const reportSchema = z.enum([
  'revenue_by_center',
  'center_detail',
  'student_history',
  'commission',
]);

const querySchema = z.object({
  report: reportSchema,
  from_month: z.string().regex(FRANCHISOR_MONTH_REGEX),
  to_month: z.string().regex(FRANCHISOR_MONTH_REGEX),
  center_id: z.string().uuid().optional(),
});

type ExportQuery = z.infer<typeof querySchema>;

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function rpcErrorResponse(message: string): Response {
  if (message.includes('422 franchisor_center_not_granted')) {
    return jsonResponse(422, { error: message });
  }
  if (message.includes('422 invalid_month_range')) {
    return jsonResponse(422, { error: message });
  }
  if (message.includes('403')) {
    return jsonResponse(403, { error: message });
  }
  return jsonResponse(500, { error: 'internal_error' });
}

function money(value: string): string {
  return formatPoishaForCsv(String(value));
}

function csvLine(cells: string[]): string {
  return cells.map((cell) => escapeCsvField(cell)).join(',');
}

function buildCsv(query: ExportQuery, data: unknown): { csv: string; centerIds: string[] } {
  const lines: string[] = [];
  const centerIds = new Set<string>();

  if (query.report === 'revenue_by_center') {
    const rows = Array.isArray(data) ? (data as FranchisorRevenueByCenterRow[]) : [];
    lines.push(
      csvLine([
        'Center Code',
        'Center Name',
        'Gross (BDT)',
        'VAT (BDT)',
        'Commission (BDT)',
        'Net (BDT)',
        'Entries',
        'Rank',
      ]),
    );
    for (const row of rows) {
      centerIds.add(row.center_id);
      lines.push(
        [
          escapeCsvField(row.center_code ?? ''),
          escapeCsvField(row.center_name ?? ''),
          money(row.gross_poisha),
          money(row.vat_poisha),
          money(row.commission_poisha),
          money(row.net_poisha),
          String(row.entry_count ?? 0),
          String(row.rank ?? ''),
        ].join(','),
      );
    }
  } else if (query.report === 'center_detail') {
    const detail = (data as FranchisorCenterDetail | null) ?? null;
    if (detail?.center_id) centerIds.add(detail.center_id);
    lines.push(
      csvLine(['Fee Head', 'Gross (BDT)', 'VAT (BDT)', 'Commission (BDT)', 'Net (BDT)', 'Entries']),
    );
    for (const row of detail?.by_fee_head ?? []) {
      lines.push(
        [
          escapeCsvField(row.fee_head_name ?? ''),
          money(row.gross_poisha),
          money(row.vat_poisha),
          money(row.commission_poisha),
          money(row.net_poisha),
          String(row.entry_count ?? 0),
        ].join(','),
      );
    }
    lines.push('');
    lines.push(
      csvLine(['Month', 'Gross (BDT)', 'VAT (BDT)', 'Commission (BDT)', 'Net (BDT)', 'Entries']),
    );
    for (const row of detail?.by_month ?? []) {
      lines.push(
        [
          escapeCsvField(row.month ?? ''),
          money(row.gross_poisha),
          money(row.vat_poisha),
          money(row.commission_poisha),
          money(row.net_poisha),
          String(row.entry_count ?? 0),
        ].join(','),
      );
    }
  } else if (query.report === 'student_history') {
    const rows = Array.isArray(data) ? (data as FranchisorStudentHistoryRow[]) : [];
    if (query.center_id) centerIds.add(query.center_id);
    lines.push(
      csvLine([
        'Roll No',
        'Student Name',
        'Fee Head',
        'Period Month',
        'Amount (BDT)',
        'Entry Date',
        'Entry Number',
      ]),
    );
    for (const row of rows) {
      lines.push(
        [
          escapeCsvField(row.roll_no ?? ''),
          escapeCsvField(row.student_name ?? ''),
          escapeCsvField(row.fee_head_name ?? ''),
          escapeCsvField(row.period_month ?? ''),
          money(row.amount_poisha),
          escapeCsvField(row.entry_date ?? ''),
          escapeCsvField(row.entry_number ?? ''),
        ].join(','),
      );
    }
  } else {
    const rows = Array.isArray(data) ? (data as FranchisorCommissionRow[]) : [];
    lines.push(csvLine(['Center Name', 'Month', 'Commission Due (BDT)', 'Commission Paid (BDT)']));
    for (const row of rows) {
      centerIds.add(row.center_id);
      lines.push(
        [
          escapeCsvField(row.center_name ?? ''),
          escapeCsvField(row.month ?? ''),
          money(row.commission_due_poisha),
          money(row.commission_paid_poisha),
        ].join(','),
      );
    }
  }

  return { csv: '\uFEFF' + lines.join('\r\n'), centerIds: [...centerIds] };
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['franchisor']);
  requireAssurance(caller, 'aal2');

  const fromMonth = event.url.searchParams.get('from_month') ?? '';
  const toMonth = event.url.searchParams.get('to_month') ?? '';
  if (
    !FRANCHISOR_MONTH_REGEX.test(fromMonth) ||
    !FRANCHISOR_MONTH_REGEX.test(toMonth) ||
    fromMonth > toMonth
  ) {
    return jsonResponse(400, { error: 'invalid_month_range' });
  }

  const parsed = querySchema.safeParse({
    report: event.url.searchParams.get('report') ?? '',
    from_month: fromMonth,
    to_month: toMonth,
    center_id: event.url.searchParams.get('center_id') ?? undefined,
  });
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }
  const query = parsed.data;
  if (
    (query.report === 'center_detail' || query.report === 'student_history') &&
    !query.center_id
  ) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }

  const supabase = getServiceSupabase();
  const rpc = feesRpc(supabase);
  let result: { data: unknown; error: { message: string } | null };
  if (query.report === 'revenue_by_center') {
    result = await rpc('franchisor_revenue_by_center', {
      p_actor_id: caller.userId,
      p_from_month: query.from_month,
      p_to_month: query.to_month,
    });
  } else if (query.report === 'center_detail') {
    result = await rpc('franchisor_center_detail', {
      p_actor_id: caller.userId,
      p_center_id: query.center_id,
      p_from_month: query.from_month,
      p_to_month: query.to_month,
    });
  } else if (query.report === 'student_history') {
    result = await rpc('franchisor_student_history', {
      p_actor_id: caller.userId,
      p_center_id: query.center_id,
      p_from_month: query.from_month,
      p_to_month: query.to_month,
    });
  } else {
    result = await rpc('franchisor_commission', {
      p_actor_id: caller.userId,
      p_from_month: query.from_month,
      p_to_month: query.to_month,
    });
  }
  if (result.error) {
    return rpcErrorResponse(result.error.message);
  }

  const { csv, centerIds } = buildCsv(query, result.data);

  for (const centerId of centerIds) {
    const logResult = await rpc('fn_franchisor_log_access', {
      p_franchisor_profile_id: caller.userId,
      p_center_id: centerId,
      p_report: 'export',
      p_filters: {
        export_report: query.report,
        from_month: query.from_month,
        to_month: query.to_month,
      },
    });
    if (logResult.error) {
      return jsonResponse(500, { error: 'internal_error' });
    }
  }

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="franchisor-export-${query.report}-${query.from_month}-${query.to_month}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
};
