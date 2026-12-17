import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';
import { looseFrom } from '$lib/server/loose-db';
import { serializeExpenseHeadRow } from '$lib/expenses/calc';

/**
 * Plan 026 §4 (CLT-T-129): `/api/v1/admin/expense-heads`.
 * GET lists heads for the caller's center (or the requested center for an aal2
 * super_admin). POST/PATCH manage heads through `admin_manage_expense_head`.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createHeadSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  sortOrder: z.number().int().optional(),
  active: z.boolean().optional(),
  centerId: z.string().uuid().optional(),
});

const patchHeadSchema = z.object({
  action: z.enum(['update', 'toggle']),
  headId: z.string().uuid(),
  code: z.string().trim().min(1).max(32).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  sortOrder: z.number().int().optional(),
  active: z.boolean().optional(),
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

async function readJson(
  event: Parameters<RequestHandler>[0],
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  try {
    return { ok: true, body: await event.request.json() };
  } catch {
    return { ok: false, response: jsonResponse(400, { error: 'invalid_json' }) };
  }
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin', 'staff', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const requestedCenterId = event.url.searchParams.get('centerId');
  const effectiveCenterId = caller.role === 'super_admin' ? requestedCenterId : caller.centerId;
  if (!effectiveCenterId || !UUID_RE.test(effectiveCenterId)) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const { data, error } = await looseFrom(supabase, 'expense_heads')
    .select('*')
    .eq('center_id', effectiveCenterId)
    .order('sort_order', { ascending: true });
  if (error) {
    return jsonResponse(500, { error: error.message });
  }

  const heads = ((data ?? []) as Array<Record<string, unknown>>)
    .map(serializeExpenseHeadRow)
    .sort(
      (left, right) =>
        Number(left.sortOrder) - Number(right.sortOrder) ||
        String(left.name).localeCompare(String(right.name)),
    );
  return jsonResponse(200, { heads });
};

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const json = await readJson(event);
  if (!json.ok) return json.response;
  const parsed = createHeadSchema.safeParse(json.body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('admin_manage_expense_head', {
    p_actor_id: caller.userId,
    p_center_id: effectiveCenterId,
    p_action: 'create',
    p_head_id: null,
    p_code: parsed.data.code,
    p_name: parsed.data.name,
    p_sort_order: parsed.data.sortOrder ?? null,
    p_active: parsed.data.active ?? null,
  });
  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }
  const head = result.data as Record<string, unknown> | null;
  return jsonResponse(201, { head: head ? serializeExpenseHeadRow(head) : null });
};

export const PATCH: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin', 'super_admin']);
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const json = await readJson(event);
  if (!json.ok) return json.response;
  const parsed = patchHeadSchema.safeParse(json.body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload', issues: parsed.error.issues });
  }

  const effectiveCenterId = caller.role === 'super_admin' ? parsed.data.centerId : caller.centerId;
  if (!effectiveCenterId) {
    return jsonResponse(400, { error: 'missing_center_id' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('admin_manage_expense_head', {
    p_actor_id: caller.userId,
    p_center_id: effectiveCenterId,
    p_action: parsed.data.action,
    p_head_id: parsed.data.headId,
    p_code: parsed.data.code ?? null,
    p_name: parsed.data.name ?? null,
    p_sort_order: parsed.data.sortOrder ?? null,
    p_active: parsed.data.active ?? null,
  });
  if (result.error) {
    return jsonResponse(rpcErrorStatus(result.error.message), { error: result.error.message });
  }
  const head = result.data as Record<string, unknown> | null;
  return jsonResponse(200, { head: head ? serializeExpenseHeadRow(head) : null });
};
