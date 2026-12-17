import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * POST /api/v1/communications/log — append a communication attempt through
 * `rpc_log_communication` (Plan 025 §5.2).
 */

const logSchema = z.object({
  studentId: z.string().uuid(),
  dueId: z.string().uuid().nullable().optional(),
  channel: z.enum(['call', 'sms', 'email', 'whatsapp']),
  language: z.enum(['en', 'bn']).nullable().optional(),
  centerId: z.string().uuid().optional(),
});

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcErrorStatus(message: string): number {
  if (message.includes('student_not_found')) return 404;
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

  const parsed = logSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('rpc_log_communication', {
    p_center_id: effectiveCenterId,
    p_student_id: parsed.data.studentId,
    p_due_id: parsed.data.dueId ?? null,
    p_channel: parsed.data.channel,
    p_language: parsed.data.language ?? null,
    p_actor_id: caller.userId,
  });

  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  return jsonResponse(201, { log: result.data });
};
