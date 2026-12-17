import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * POST /api/v1/dues/half-month — create a one-time half-month due through
 * `rpc_create_half_month_due` (Plan 025 §5.2).
 */

const halfMonthSchema = z.object({
  studentId: z.string().uuid(),
  feeHeadId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  centerId: z.string().uuid().optional(),
});

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcErrorStatus(message: string): number {
  if (message.includes('fee_due_already_exists')) return 409;
  if (message.includes('403')) return 403;
  if (message.includes('404')) return 404;
  if (message.includes('409')) return 409;
  if (message.includes('422')) return 422;
  return 422;
}

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  const parsed = halfMonthSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('rpc_create_half_month_due', {
    p_center_id: effectiveCenterId,
    p_student_id: parsed.data.studentId,
    p_fee_head_id: parsed.data.feeHeadId,
    p_period_month: `${parsed.data.month}-01`,
    p_actor_id: caller.userId,
  });

  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  const due = result.data as Record<string, unknown> | null;
  if (!due) return jsonResponse(201, { due: null });
  const { amount_poisha, ...rest } = due;
  return jsonResponse(201, {
    due: { ...rest, amountPoisha: String(amount_poisha ?? '0') },
  });
};
