import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * GET  /api/v1/students  — search by name, roll number or guardian phone
 * POST /api/v1/students  — register a student (plan 024 §8.4)
 *
 * Both run under the service role and go through `admin_manage_student` /
 * `admin_list_students`, so the center scope and the role gate are enforced in SQL.
 */

const createStudentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  guardianName: z.string().trim().min(1).max(120),
  guardianPhone1: z.string().trim().min(6).max(20),
  guardianPhone2: z.string().trim().max(20).optional(),
  guardianWhatsapp: z.string().trim().max(20).optional(),
  guardianEmail: z.string().trim().email().max(120).optional(),
  guardianAddress: z.string().trim().max(400).optional(),
  photoPath: z.string().trim().max(300).optional(),
  tuitionFeeHeadId: z.string().uuid().optional(),
  enrolledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const supabase = getServiceSupabase();
  const { data, error } = await feesRpc(supabase)('admin_list_students', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_query: event.url.searchParams.get('q'),
    p_limit: Number(event.url.searchParams.get('limit') ?? 50),
  });

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 422 });
  }
  return new Response(JSON.stringify({ students: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_json' }), { status: 400 });
  }

  const parsed = createStudentSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  const supabase = getServiceSupabase();
  const rpc = feesRpc(supabase);

  // Plan 024 item 5: warn, do not block, when the same name and guardian phone exist.
  const dup = await rpc('admin_manage_student', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: 'duplicate_check',
    p_student_id: null,
    p_payload: { name: parsed.data.name, guardianPhone1: parsed.data.guardianPhone1 },
  });
  const duplicateWarning =
    !dup.error && (dup.data as { duplicate?: boolean } | null)?.duplicate === true;

  const created = await rpc('admin_manage_student', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: 'create',
    p_student_id: parsed.data.id,
    p_payload: parsed.data,
  });

  if (created.error) {
    const message = created.error.message;
    const status = message.includes('center_id_not_set')
      ? 409
      : message.includes('403')
        ? 403
        : 422;
    return new Response(JSON.stringify({ error: message }), { status });
  }

  return new Response(JSON.stringify({ student: created.data, duplicateWarning }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
