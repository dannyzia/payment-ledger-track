import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';

/**
 * GET /api/v1/admin/franchisor-access — Plan 027 §5.
 * Owner/Admin of a center read their OWN center's head-office access rows for
 * transparency (fees plan §3.9). The service-role query carries an explicit
 * `center_id = caller.centerId` predicate so a cross-center row can never be read.
 * Staff, the franchisor and the Super Admin are refused by the role guard.
 */

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['owner', 'admin']);

  if (!caller.centerId) {
    return jsonResponse(403, { error: 'unauthorized' });
  }

  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('franchisor_access_log')
    .select('id, franchisor_profile_id, center_id, report, filters, at')
    .eq('center_id', caller.centerId)
    .order('at', { ascending: false })
    .limit(200);

  if (error) {
    return jsonResponse(500, { error: 'internal_error' });
  }

  return jsonResponse(200, { rows: data ?? [] });
};
