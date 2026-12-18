import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';

/**
 * GET /api/v1/franchisor/access-log — Plan 027 §4.
 * The franchisor's own access history. Migration 25 ships no read RPC for this
 * table, so the route reads `franchisor_access_log` on the service role with an
 * explicit `franchisor_profile_id = caller.userId` predicate.
 */

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['franchisor']);
  requireAssurance(caller, 'aal2');

  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('franchisor_access_log')
    .select('id, franchisor_profile_id, center_id, report, filters, at')
    .eq('franchisor_profile_id', caller.userId)
    .order('at', { ascending: false })
    .limit(200);

  if (error) {
    return jsonResponse(500, { error: 'internal_error' });
  }

  return jsonResponse(200, { rows: data ?? [] });
};
