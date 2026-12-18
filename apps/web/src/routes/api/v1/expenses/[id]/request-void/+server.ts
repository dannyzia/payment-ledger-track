import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { serializeExpenseRow } from '$lib/expenses/calc';

/**
 * Plan 026 §4 (CLT-T-129): `POST /api/v1/expenses/[id]/request-void`.
 * Staff may request void on their own active expense; the RPC enforces ownership.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const requestVoidSchema = z.object({
  reason: z.string().trim().min(1).max(300),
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
  requireRole(caller, ['owner', 'admin', 'staff', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const expenseId = event.params?.id ?? '';
  if (!UUID_RE.test(expenseId)) {
    return jsonResponse(400, { error: 'invalid_id' });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }
  const parsed = requestVoidSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('rpc_request_void_expense', {
    p_center_id: effectiveCenterId,
    p_actor_id: caller.userId,
    p_expense_id: expenseId,
    p_reason: parsed.data.reason,
  });
  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  const data = result.data as { expense?: Record<string, unknown> | null } | null;
  return jsonResponse(200, {
    expense: data?.expense ? serializeExpenseRow(data.expense) : null,
  });
};
