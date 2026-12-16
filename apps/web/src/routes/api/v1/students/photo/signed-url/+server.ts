import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { hasCenterPrefix } from '$lib/server/storage-scope';
import { validateStudentPhotoPath } from '$lib/fees/photo-validation';

/**
 * GET /api/v1/students/photo/signed-url — a 60-second signed URL for a
 * student photo (plan 024 §7 step 8, §8.4). Only the caller's own center
 * prefix is accepted; a valid path for another center answers 404 so the
 * route cannot be used to probe other tenants.
 */

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const path = event.url.searchParams.get('path');
  if (!path || !validateStudentPhotoPath(path)) {
    return new Response(
      JSON.stringify({
        error: 'invalid_path',
        message: 'Path traversal or malformed path rejected',
      }),
      { status: 400 },
    );
  }

  if (!hasCenterPrefix(path, centerId)) {
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  }

  const supabase = getServiceSupabase();
  const { data, error } = await supabase.storage.from('student-photos').createSignedUrl(path, 60);
  if (error || !data?.signedUrl) {
    return new Response(JSON.stringify({ error: error?.message || 'Signed URL creation failed' }), {
      status: 500,
    });
  }

  return new Response(JSON.stringify({ signedUrl: data.signedUrl }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
