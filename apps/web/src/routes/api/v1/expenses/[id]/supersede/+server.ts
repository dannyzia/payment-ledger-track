import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { serializeExpenseRow } from '$lib/expenses/calc';

/**
 * Plan 026 §4 (CLT-T-129): `POST /api/v1/expenses/[id]/supersede`.
 * Owner/admin or an aal2 super_admin supersedes an active expense with a new row.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POISHA_RE = /^\d{1,18}$/;

const supersedeSchema = z.object({
  newId: z.string().uuid(),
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

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const originalExpenseId = event.params?.id ?? '';
  if (!UUID_RE.test(originalExpenseId)) {
    return jsonResponse(400, { error: 'invalid_id' });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }
  const parsed = supersedeSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const txnRef = parsed.data.txnRef && parsed.data.txnRef !== '' ? parsed.data.txnRef : null;
  const result = await feesRpc(supabase)('rpc_supersede_expense', {
    p_center_id: effectiveCenterId,
    p_actor_id: caller.userId,
    p_original_expense_id: originalExpenseId,
    p_new_id: parsed.data.newId,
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
    original?: Record<string, unknown> | null;
    replacement?: Record<string, unknown> | null;
  } | null;
  return jsonResponse(200, {
    original: data?.original ? serializeExpenseRow(data.original) : null,
    replacement: data?.replacement ? serializeExpenseRow(data.replacement) : null,
  });
};
