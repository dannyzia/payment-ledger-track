import type { RequestHandler } from '@sveltejs/kit';
import { error, json } from '@sveltejs/kit';
import { getCallerContext } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { hasCenterPrefix, isLegacyPathReferencedByCenter } from '$lib/server/storage-scope';

// `<center_id>/statements/…` for new uploads; the unprefixed form is the legacy layout.
const STORAGE_PATH_REGEX =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)?statements\/\d{4}-\d{2}(-01)?\/[0-9a-f]{64}$/;

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  if (caller.role !== 'admin' && caller.role !== 'owner') {
    throw error(403, 'unauthorized: Admin or Owner role required');
  }

  const path = event.url.searchParams.get('path');
  if (!path || !STORAGE_PATH_REGEX.test(path)) {
    throw error(400, 'invalid_storage_path: Path must match statements/<month>/<sha256>');
  }

  const supabase = getServiceSupabase();

  // Another center's path, and any path this center has no row for, is a plain
  // 404: a 403 would confirm the object exists.
  const owned = await isPathOwnedByCaller(supabase, path, caller.centerId);
  if (!owned) {
    throw error(404, 'not_found');
  }

  // Signed URL expires in 900 seconds (15 minutes) per PRD §11.3
  const { data, error: signedErr } = await supabase.storage
    .from('statements')
    .createSignedUrl(path, 900);

  if (signedErr || !data?.signedUrl) {
    throw error(
      500,
      `signed_url_generation_failed: ${signedErr?.message || 'Unknown storage error'}`,
    );
  }

  return json({
    signedUrl: data.signedUrl,
    expiresIn: 900,
  });
};

async function isPathOwnedByCaller(
  supabase: ReturnType<typeof getServiceSupabase>,
  path: string,
  centerId: string | null,
): Promise<boolean> {
  if (hasCenterPrefix(path, centerId)) return true;
  if (!centerId) return false;
  return isLegacyPathReferencedByCenter(supabase, 'statements', path, centerId);
}
