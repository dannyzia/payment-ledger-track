import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { getDbPool } from '$lib/server/db';
import { feesRpc } from '$lib/server/fees-rpc';
import type { FranchisorGrantRow } from '@clt/shared';

/**
 * GET|POST /api/v1/admin/super/franchisor/grants — Plan 027 §4.
 * Seat-only grant management. POST wraps `admin_manage_franchisor_grant`; GET
 * lists grants with center names.
 */

const bodySchema = z.object({
  action: z.enum(['grant', 'revoke']),
  profile_id: z.string().uuid(),
  center_id: z.string().uuid(),
});

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function rpcErrorResponse(message: string): Response {
  const prefix = Number.parseInt(message.slice(0, 3), 10);
  if (prefix === 400 || prefix === 403 || prefix === 404 || prefix === 409 || prefix === 422) {
    return jsonResponse(prefix, { error: message });
  }
  return jsonResponse(500, { error: 'internal_error' });
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');

  const pool = getDbPool();
  const result = await pool.query(
    `SELECT g.id,
            g.franchisor_profile_id,
            g.center_id,
            c.code AS center_code,
            c.name AS center_name,
            g.granted_by,
            g.granted_at,
            g.revoked_at
       FROM franchisor_grants g
       JOIN centers c ON c.id = g.center_id
      ORDER BY g.revoked_at NULLS FIRST, c.name, g.granted_at DESC`,
  );

  const grants: FranchisorGrantRow[] = (result.rows as Array<Record<string, unknown>>).map(
    (row) => ({
      id: String(row.id),
      franchisorProfileId: String(row.franchisor_profile_id),
      centerId: String(row.center_id),
      centerCode: row.center_code == null ? null : String(row.center_code),
      centerName: row.center_name == null ? null : String(row.center_name),
      grantedBy: String(row.granted_by),
      grantedAt: row.granted_at == null ? '' : String(row.granted_at),
      revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
    }),
  );

  return jsonResponse(200, { grants });
};

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }

  const supabase = getServiceSupabase();
  const result = await feesRpc(supabase)('admin_manage_franchisor_grant', {
    p_actor_id: caller.userId,
    p_franchisor_profile_id: parsed.data.profile_id,
    p_center_id: parsed.data.center_id,
    p_action: parsed.data.action,
  });
  if (result.error) {
    return rpcErrorResponse(result.error.message);
  }

  return jsonResponse(parsed.data.action === 'grant' ? 201 : 200, { grant: result.data });
};
