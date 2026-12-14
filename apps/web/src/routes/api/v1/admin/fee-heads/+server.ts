import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * GET /api/v1/admin/fee-heads — the center's five heads (staff needs this list to
 *                               record a fee payment).
 * PUT /api/v1/admin/fee-heads — rename or deactivate a head (admin and owner only).
 */
export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const supabase = getServiceSupabase();
  const { data, error } = await feesRpc(supabase)('admin_manage_fee_head', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: 'list',
    p_head_id: null,
    p_payload: {},
  });

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 422 });
  }
  return new Response(JSON.stringify({ feeHeads: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

const updateHeadSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(120).optional(),
  active: z.boolean().optional(),
});

export const PUT: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['admin', 'owner']);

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

  const parsed = updateHeadSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  const { id, ...payload } = parsed.data;
  const supabase = getServiceSupabase();
  const { data, error } = await feesRpc(supabase)('admin_manage_fee_head', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: 'update',
    p_head_id: id,
    p_payload: payload,
  });

  if (error) {
    const status = error.message.includes('404') ? 404 : error.message.includes('403') ? 403 : 422;
    return new Response(JSON.stringify({ error: error.message }), { status });
  }

  return new Response(JSON.stringify({ feeHead: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
