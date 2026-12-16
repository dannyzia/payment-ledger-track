import { json, type RequestHandler } from '@sveltejs/kit';
import { getServiceSupabase } from '$lib/server/supabase';

/**
 * GET /api/v1/app/version — the published Android release (Phase 0, step 1).
 *
 * Public on purpose: a phone on an old build must learn that a newer APK exists before
 * anyone signs in, and the row holds no personal data. Only the two version numbers, the
 * download path and the note are returned; who published it and when stays server-side.
 */
export const GET: RequestHandler = async () => {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('app_releases')
    .select('latest_version, minimum_version, download_url, notes, updated_at')
    .eq('platform', 'android')
    .maybeSingle();

  if (error) {
    return json({ error: 'release_unavailable' }, { status: 503 });
  }
  if (!data) {
    // No release published yet: the app shows no notice rather than guessing.
    return json({ error: 'release_not_published' }, { status: 404 });
  }

  return json(
    {
      platform: 'android',
      latestVersion: data.latest_version,
      minimumVersion: data.minimum_version,
      downloadUrl: data.download_url,
      notes: data.notes ?? null,
      updatedAt: data.updated_at,
    },
    { headers: { 'Cache-Control': 'public, max-age=300' } },
  );
};
