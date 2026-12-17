import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * POST /api/v1/dues/[id]/waive — waive an unpaid due with a reason through
 * `rpc_waive_fee_due` (Plan 025 §5.2). Staff are refused.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const waiveSchema = z.object({
  reason: z.string().trim().min(5).max(300),
  centerId: z.string().uuid().optional(),
});

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcErrorStatus(message: string): number {
  if (message.includes('due_not_found')) return 404;
  if (message.includes('403')) return 403;
  if (message.includes('404')) return 404;
  if (message.includes('409')) return 409;
  if (message.includes('422')) return 422;
  return 422;
}

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['admin', 'owner', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const dueId = event.params?.id ?? '';
  if (!UUID_RE.test(dueId)) {
    return jsonResponse(400, { error: 'invalid_id' });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  const parsed = waiveSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('rpc_waive_fee_due', {
    p_center_id: effectiveCenterId,
    p_due_id: dueId,
    p_reason: parsed.data.reason,
    p_actor_id: caller.userId,
  });

  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  const due = result.data as Record<string, unknown> | null;
  if (!due) return jsonResponse(200, { due: null });
  const { amount_poisha, ...rest } = due;
  return jsonResponse(200, {
    due: { ...rest, amountPoisha: String(amount_poisha ?? '0') },
  });
};
