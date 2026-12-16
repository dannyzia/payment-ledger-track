import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/** PATCH /api/v1/students/[id] — update a student, or withdraw one (plan 024 §8.4). */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const updateStudentSchema = z.object({
  action: z.enum(['update', 'withdraw']).default('update'),
  name: z.string().trim().min(1).max(120).optional(),
  guardianName: z.string().trim().min(1).max(120).optional(),
  guardianPhone1: z.string().trim().min(6).max(20).optional(),
  guardianPhone2: z.string().trim().max(20).optional(),
  guardianWhatsapp: z.string().trim().max(20).optional(),
  guardianEmail: z.string().trim().email().max(120).optional(),
  guardianAddress: z.string().trim().max(400).optional(),
  tuitionFeeHeadId: z.string().uuid().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

export const PATCH: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const studentId = event.params.id ?? '';
  if (!UUID_RE.test(studentId)) {
    return new Response(JSON.stringify({ error: 'invalid_student_id' }), { status: 400 });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_json' }), { status: 400 });
  }

  // Plan 024 §8.4: staff may send only action:'update' and an optional tuitionFeeHeadId.
  if (caller.role === 'staff' && body && typeof body === 'object' && !Array.isArray(body)) {
    const keys = Object.keys(body as Record<string, unknown>);
    if (keys.some((key) => key !== 'action' && key !== 'tuitionFeeHeadId')) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 403 });
    }
  }

  const parsed = updateStudentSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  // Only an admin or the owner may withdraw; the RPC enforces this too.
  if (parsed.data.action === 'withdraw') {
    requireRole(caller, ['admin', 'owner']);
  }

  const { action, ...payload } = parsed.data;
  const supabase = getServiceSupabase();
  const { data, error } = await feesRpc(supabase)('admin_manage_student', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: action,
    p_student_id: studentId,
    p_payload: payload,
  });

  if (error) {
    const status = error.message.includes('404') ? 404 : error.message.includes('403') ? 403 : 422;
    return new Response(JSON.stringify({ error: error.message }), { status });
  }

  return new Response(JSON.stringify({ student: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
