import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { requireCapability } from '$lib/server/capabilities';
import { getServiceSupabase } from '$lib/server/supabase';

/**
 * CLT-T-180 (CLT-D-061) — publish the draft the platform seat prepared.
 *
 * `publish_rate_profile` already admits a super_admin actor (20261214000017): it moves a
 * draft to published, assigns the next version and refuses a backdated `effective_from`
 * or a draft that does not cover every active method and fee head. The seat never
 * updates a published row; publishing appends a new version.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bodySchema = z.object({
  centerId: z.string().regex(UUID_RE, 'centerId must be a uuid'),
  profileId: z.string().regex(UUID_RE, 'profileId must be a uuid'),
});

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');
  requireCapability(caller, 'center.edit');

  let raw: unknown;
  try {
    raw = await event.request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return json({ error: 'invalid_payload', issues: parsed.error.issues }, 400);
  }

  const supabase = getServiceSupabase();
  const { error } = await supabase.rpc('publish_rate_profile', {
    p_center_id: parsed.data.centerId,
    p_profile_id: parsed.data.profileId,
    p_actor_id: caller.userId,
  });

  if (error) {
    const match = /^(\d{3})\s+(.+)$/.exec(error.message);
    const code = match?.[2] ?? error.message;
    const status = Number(match?.[1] ?? 422);
    return json({ error: code }, Number.isFinite(status) ? status : 422);
  }

  return json({ ok: true }, 200);
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
