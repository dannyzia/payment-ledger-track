import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { requireCapability } from '$lib/server/capabilities';
import { getServiceSupabase } from '$lib/server/supabase';

const VERSION = /^[0-9]{1,3}(\.[0-9]{1,3}){2}$/;

const releaseSchema = z.object({
  latestVersion: z.string().regex(VERSION, 'Use MAJOR.MINOR.PATCH, for example 1.0.3'),
  minimumVersion: z.string().regex(VERSION, 'Use MAJOR.MINOR.PATCH, for example 1.0.0'),
  downloadUrl: z
    .string()
    .regex(/^\/[A-Za-z0-9._/-]*$/, 'Use a path on this site, for example /downloads/app.apk'),
  notes: z.string().max(500).nullable().optional(),
});

/**
 * GET  /api/v1/admin/super/app-release — what is published now.
 * PUT  /api/v1/admin/super/app-release — publish the newest and oldest supported APK.
 *
 * Platform-level, so this is the Super Admin seat only (SA-CFG-04): no centre admin
 * decides which build the fleet must run. The write goes through
 * `admin_set_app_release`, which audits the change as `app_release.update`.
 */
export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');
  requireCapability(caller, 'security.manage');

  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('app_releases')
    .select('platform, latest_version, minimum_version, download_url, notes, updated_at')
    .eq('platform', 'android')
    .maybeSingle();

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  return new Response(
    JSON.stringify({
      release: data
        ? {
            platform: data.platform,
            latestVersion: data.latest_version,
            minimumVersion: data.minimum_version,
            downloadUrl: data.download_url,
            notes: data.notes ?? null,
            updatedAt: data.updated_at,
          }
        : null,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
};

export const PUT: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');
  requireCapability(caller, 'security.manage');

  const body = await event.request.json().catch(() => null);
  const parsed = releaseSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  const supabase = getServiceSupabase();
  // p_notes defaults to NULL; CLI-generated types omit the null union (CLT-D-012).
  const NULL_TEXT = null as unknown as string;
  const { error } = await supabase.rpc('admin_set_app_release', {
    p_platform: 'android',
    p_latest_version: parsed.data.latestVersion,
    p_minimum_version: parsed.data.minimumVersion,
    p_download_url: parsed.data.downloadUrl,
    p_notes: parsed.data.notes ?? NULL_TEXT,
    p_actor_id: caller.userId,
  });

  if (error) {
    const status = error.message.includes('unauthorized') ? 403 : 422;
    return new Response(JSON.stringify({ error: error.message }), { status });
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
