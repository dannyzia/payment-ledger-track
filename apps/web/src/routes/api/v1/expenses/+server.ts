import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { looseFrom } from '$lib/server/loose-db';
import { serializeExpenseRow } from '$lib/expenses/calc';

/**
 * Plan 026 §4 (CLT-T-129): `/api/v1/expenses` list and create.
 * Every poisha amount and the expense number are serialized as decimal strings.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POISHA_RE = /^\d{1,18}$/;

const createExpenseSchema = z.object({
  id: z.string().uuid(),
  expenseHeadId: z.string().uuid(),
  entryDate: z.string().regex(DATE_RE),
  amountPoisha: z.string().regex(POISHA_RE),
  vatPoisha: z.string().regex(POISHA_RE).optional(),
  methodId: z.string().uuid(),
  remark: z.string().trim().min(1).max(500),
  txnRef: z.string().trim().max(120).nullable().optional(),
  centerId: z.string().uuid().optional(),
});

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
  requireRole(caller, ['owner', 'admin', 'staff', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const requestedCenterId = event.url.searchParams.get('centerId');
  const effectiveCenterId = caller.role === 'super_admin' ? requestedCenterId : caller.centerId;
  if (!effectiveCenterId || !UUID_RE.test(effectiveCenterId)) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const month = event.url.searchParams.get('month');
  const from = event.url.searchParams.get('from');
  const to = event.url.searchParams.get('to');
  if (month && !MONTH_RE.test(month)) {
    return jsonResponse(400, { error: 'invalid_month' });
  }
  if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) {
    return jsonResponse(400, { error: 'invalid_date' });
  }
  if (from && to && from > to) {
    return jsonResponse(400, { error: 'invalid_date_range' });
  }

  const supabase = getServiceSupabase();
  const [entriesResult, headsResult, methodsResult] = await Promise.all([
    looseFrom(supabase, 'expense_entries')
      .select('*')
      .eq('center_id', effectiveCenterId)
      .order('entry_date', { ascending: false }),
    looseFrom(supabase, 'expense_heads')
      .select('id, code, name')
      .eq('center_id', effectiveCenterId),
    looseFrom(supabase, 'payment_methods')
      .select('id, code, name')
      .eq('center_id', effectiveCenterId),
  ]);

  for (const result of [entriesResult, headsResult, methodsResult]) {
    if (result.error) {
      return jsonResponse(500, { error: result.error.message });
    }
  }

  const heads = new Map(
    ((headsResult.data ?? []) as Array<Record<string, unknown>>).map((row) => [
      String(row.id),
      { code: String(row.code ?? ''), name: String(row.name ?? '') },
    ]),
  );
  const methods = new Map(
    ((methodsResult.data ?? []) as Array<Record<string, unknown>>).map((row) => [
      String(row.id),
      { code: String(row.code ?? ''), name: String(row.name ?? '') },
    ]),
  );

  const expenses = ((entriesResult.data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => {
      const entryDate = String(row.entry_date ?? '');
      if (month && entryDate.slice(0, 7) !== month) return false;
      if (from && entryDate < from) return false;
      if (to && entryDate > to) return false;
      return true;
    })
    .map((row) => {
      const serialized = serializeExpenseRow(row);
      const head = heads.get(String(serialized.expenseHeadId));
      const method = methods.get(String(serialized.methodId));
      return {
        ...serialized,
        expenseHeadName: head?.name ?? null,
        expenseHeadCode: head?.code ?? null,
        methodName: method?.name ?? null,
        methodCode: method?.code ?? null,
      };
    });

  return jsonResponse(200, { expenses });
};

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin', 'staff', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }
  const parsed = createExpenseSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const txnRef = parsed.data.txnRef && parsed.data.txnRef !== '' ? parsed.data.txnRef : null;
  const result = await feesRpc(supabase)('rpc_create_expense', {
    p_center_id: effectiveCenterId,
    p_actor_id: caller.userId,
    p_id: parsed.data.id,
    p_expense_head_id: parsed.data.expenseHeadId,
    p_entry_date: parsed.data.entryDate,
    p_amount_poisha: parsed.data.amountPoisha,
    p_vat_poisha: parsed.data.vatPoisha ?? '0',
    p_method_id: parsed.data.methodId,
    p_remark: parsed.data.remark,
    p_txn_ref: txnRef,
  });
  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  const data = result.data as {
    duplicate?: boolean;
    expense?: Record<string, unknown> | null;
  } | null;
  const duplicate = Boolean(data?.duplicate);
  const expense = data?.expense ? serializeExpenseRow(data.expense) : null;
  return jsonResponse(duplicate ? 200 : 201, { duplicate, expense });
};
