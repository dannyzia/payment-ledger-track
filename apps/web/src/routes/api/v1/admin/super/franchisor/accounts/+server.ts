import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { getDbPool } from '$lib/server/db';
import { feesRpc } from '$lib/server/fees-rpc';
import type { FranchisorAccountRow } from '@clt/shared';

/**
 * GET|POST /api/v1/admin/super/franchisor/accounts — Plan 027 §4.
 * Seat-only account management for franchisor logins. POST wraps
 * `admin_manage_franchisor`; GET lists accounts with grant state and last access.
 */

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    email: z.string().trim().email(),
    name: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.literal('deactivate'),
    profile_id: z.string().uuid(),
  }),
]);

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
    `SELECT p.id,
            p.full_name,
            u.email,
            p.active,
            p.created_at,
            COALESCE(g.grant_count, 0)::int AS grant_count,
            COALESCE(g.granted_center_ids, '{}'::text[]) AS granted_center_ids,
            a.last_access_at
       FROM profiles p
       LEFT JOIN auth.users u ON u.id = p.id
       LEFT JOIN (
         SELECT franchisor_profile_id,
                count(*)::int AS grant_count,
                array_agg(center_id::text) AS granted_center_ids
           FROM franchisor_grants
          WHERE revoked_at IS NULL
          GROUP BY franchisor_profile_id
       ) g ON g.franchisor_profile_id = p.id
       LEFT JOIN (
         SELECT franchisor_profile_id, max(at) AS last_access_at
           FROM franchisor_access_log
          GROUP BY franchisor_profile_id
       ) a ON a.franchisor_profile_id = p.id
      WHERE p.role = 'franchisor'
        AND p.center_id IS NULL
      ORDER BY p.active DESC, p.full_name`,
  );

  const accounts: FranchisorAccountRow[] = (result.rows as Array<Record<string, unknown>>).map(
    (row) => ({
      profileId: String(row.id),
      email: row.email == null ? null : String(row.email),
      name: String(row.full_name ?? ''),
      active: Boolean(row.active),
      createdAt: row.created_at == null ? '' : String(row.created_at),
      grantCount: Number(row.grant_count ?? 0),
      grantedCenterIds: Array.isArray(row.granted_center_ids)
        ? (row.granted_center_ids as unknown[]).map((value) => String(value))
        : [],
      lastAccessAt: row.last_access_at == null ? null : String(row.last_access_at),
    }),
  );

  return jsonResponse(200, { accounts });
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

  const data = parsed.data;
  const supabase = getServiceSupabase();
  const args =
    data.action === 'create'
      ? {
          p_actor_id: caller.userId,
          p_action: 'create',
          p_email: data.email,
          p_name: data.name,
          p_profile_id: null,
        }
      : {
          p_actor_id: caller.userId,
          p_action: 'deactivate',
          p_email: '',
          p_name: '',
          p_profile_id: data.profile_id,
        };

  const result = await feesRpc(supabase)('admin_manage_franchisor', args);
  if (result.error) {
    return rpcErrorResponse(result.error.message);
  }

  return jsonResponse(data.action === 'create' ? 201 : 200, { account: result.data });
};
