import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { looseFrom } from '$lib/server/loose-db';

/**
 * GET /api/v1/communications/templates — list the center's EN/BN templates.
 * PUT /api/v1/communications/templates — upsert one via `rpc_upsert_message_template`
 * (admin/owner/super_admin only; Plan 025 §5.2–5.3).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const templateSchema = z
  .object({
    channel: z.enum(['sms', 'email', 'whatsapp']),
    language: z.enum(['en', 'bn']),
    subject: z.string().trim().max(300).nullable().optional(),
    body: z.string().trim().min(1).max(2000),
    centerId: z.string().uuid().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.channel === 'email' && (!value.subject || value.subject.trim().length < 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subject'],
        message: 'subject_required_for_email',
      });
    }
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
  requireRole(caller, ['staff', 'admin', 'owner', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const requestedCenterId = event.url.searchParams.get('centerId');
  const effectiveCenterId = caller.role === 'super_admin' ? requestedCenterId : caller.centerId;
  if (!effectiveCenterId || !UUID_RE.test(effectiveCenterId)) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await looseFrom(supabase, 'message_templates')
    .select('*')
    .eq('center_id', effectiveCenterId)
    .order('channel')
    .order('language');

  if (result.error) {
    return jsonResponse(500, { error: result.error.message });
  }

  return jsonResponse(200, { templates: result.data ?? [] });
};

export const PUT: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['admin', 'owner', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  const parsed = templateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('rpc_upsert_message_template', {
    p_center_id: effectiveCenterId,
    p_channel: parsed.data.channel,
    p_language: parsed.data.language,
    p_subject: parsed.data.subject ?? null,
    p_body: parsed.data.body,
    p_actor_id: caller.userId,
  });

  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }

  return jsonResponse(200, { template: result.data });
};
