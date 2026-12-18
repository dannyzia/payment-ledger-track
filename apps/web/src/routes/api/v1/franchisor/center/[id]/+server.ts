import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { FRANCHISOR_MONTH_REGEX, type FranchisorCenterDetail } from '@clt/shared';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * GET /api/v1/franchisor/center/[id] — Plan 027 §4.
 * Revenue by fee head and month for one granted center.
 */

const rangeSchema = z
  .object({
    from_month: z.string().regex(FRANCHISOR_MONTH_REGEX),
    to_month: z.string().regex(FRANCHISOR_MONTH_REGEX),
  })
  .refine((value) => value.from_month <= value.to_month, { message: 'invalid_month_range' });

const centerIdSchema = z.string().uuid();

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

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['franchisor']);
  requireAssurance(caller, 'aal2');

  const centerId = centerIdSchema.safeParse(event.params.id);
  if (!centerId.success) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }

  const parsed = rangeSchema.safeParse({
    from_month: event.url.searchParams.get('from_month') ?? '',
    to_month: event.url.searchParams.get('to_month') ?? '',
  });
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_month_range' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('franchisor_center_detail', {
    p_actor_id: caller.userId,
    p_center_id: centerId.data,
    p_from_month: parsed.data.from_month,
    p_to_month: parsed.data.to_month,
  });
  if (result.error) {
    return rpcErrorResponse(result.error.message);
  }

  const detail = (result.data as FranchisorCenterDetail | null) ?? null;
  return jsonResponse(200, { detail });
};
