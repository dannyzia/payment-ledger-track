import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { requireCapability } from '$lib/server/capabilities';
import { getServiceSupabase } from '$lib/server/supabase';
import { looseFrom } from '$lib/server/loose-db';
import { feesRpc } from '$lib/server/fees-rpc';

/**
 * CLT-T-180 (CLT-D-061) — the franchisor sets commission.
 *
 * `GET  /api/v1/admin/super/rates?centerId=<uuid>` reads one centre's current commission:
 *        its latest published profile, its open draft (if any) and the per-head rates of
 *        whichever of the two would apply.
 * `POST /api/v1/admin/super/rates` clones that centre's published profile into a draft
 *        (or updates its open draft) with the new commission basis points, through
 *        `rpc_create_center_commission_draft`. Nothing here writes a published row.
 *
 * Publication is a separate call to `/api/v1/admin/super/rates/publish`, which reuses
 * `publish_rate_profile`: draft -> published, today or later in Asia/Dhaka.
 *
 * The seat re-derives its own role and the target centre server-side (Hard Rule 9); the
 * client supplies only the centre id and the basis points.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Integer basis points only: 1.15% arrives as 115, never as 0.0115 (Rule 2, Rule 1). */
const commissionBpSchema = z.number().int().min(0).max(10000);

const headCommissionSchema = z.object({
  feeHeadId: z.string().regex(UUID_RE),
  commissionBp: commissionBpSchema,
});

const draftBodySchema = z.object({
  centerId: z.string().regex(UUID_RE, 'centerId must be a uuid'),
  commissionBp: commissionBpSchema,
  commissionBase: z.enum(['gross_minus_vat', 'gross']).optional(),
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  headCommissions: z.array(headCommissionSchema).max(200).optional(),
});

interface ProfileRow {
  id: string;
  version: number | null;
  status: string;
  effective_from: string;
  vat_mode: string;
  vat_bp: number;
  commission_base: string;
  commission_bp: number;
}

interface HeadRow {
  id: string;
  code: string;
  name: string;
  kind: string;
}

interface HeadRateRow {
  rate_profile_id: string;
  fee_head_id: string;
  amount_poisha: string | number;
  vat_mode: string;
  vat_bp: number;
  vat_poisha: string | number;
  commission_bp: number;
}

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['super_admin']);
  requireAssurance(caller, 'aal2');
  requireCapability(caller, 'center.edit');

  const centerId = event.url.searchParams.get('centerId') ?? '';
  if (!UUID_RE.test(centerId)) {
    return json({ error: 'invalid_center_id' }, 400);
  }

  const supabase = getServiceSupabase();

  const { data: centerRows } = await supabase
    .from('centers')
    .select('id, code, name, status')
    .eq('id', centerId)
    .limit(1);
  const center = (centerRows ?? [])[0];
  if (!center) {
    return json({ error: 'center_not_found' }, 404);
  }

  const readProfile = async (status: 'published' | 'draft'): Promise<ProfileRow | null> => {
    const query = looseFrom(supabase, 'rate_profiles')
      .select(
        'id, version, status, effective_from, vat_mode, vat_bp, commission_base, commission_bp',
      )
      .eq('center_id', centerId)
      .eq('status', status);
    const { data } =
      status === 'published'
        ? await query.order('version', { ascending: false }).limit(1)
        : await query.order('created_at', { ascending: false }).limit(1);
    return ((data as ProfileRow[] | null) ?? [])[0] ?? null;
  };

  const published = await readProfile('published');
  const draft = await readProfile('draft');

  const { data: headRows } = await looseFrom(supabase, 'fee_heads')
    .select('id, code, name, kind')
    .eq('center_id', centerId)
    .eq('active', true);
  const heads = (headRows as HeadRow[] | null) ?? [];

  const effectiveProfile = draft ?? published;
  let headRates: HeadRateRow[] = [];
  if (effectiveProfile) {
    const { data } = await looseFrom(supabase, 'fee_head_rates')
      .select(
        'rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp',
      )
      .eq('center_id', centerId)
      .eq('rate_profile_id', effectiveProfile.id);
    headRates = (data as HeadRateRow[] | null) ?? [];
  }
  const rateById = new Map(headRates.map((rate) => [rate.fee_head_id, rate]));

  return json(
    {
      center: { id: center.id, code: center.code, name: center.name, status: center.status },
      published: published ? formatProfile(published) : null,
      draft: draft ? formatProfile(draft) : null,
      feeHeads: heads.map((head) => {
        const rate = rateById.get(head.id);
        return {
          fee_head_id: head.id,
          code: head.code,
          name: head.name,
          kind: head.kind,
          has_rate: rate !== undefined,
          amount_poisha: rate ? String(rate.amount_poisha) : null,
          vat_mode: rate?.vat_mode ?? null,
          vat_bp: rate?.vat_bp ?? null,
          vat_poisha: rate ? String(rate.vat_poisha) : null,
          commission_bp: rate?.commission_bp ?? published?.commission_bp ?? null,
        };
      }),
    },
    200,
  );
};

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

  const parsed = draftBodySchema.safeParse(raw);
  if (!parsed.success) {
    return json({ error: 'invalid_payload', issues: parsed.error.issues }, 400);
  }
  const { centerId, commissionBp, commissionBase, effectiveFrom, headCommissions } = parsed.data;

  const supabase = getServiceSupabase();
  const { data, error } = await feesRpc(supabase)('rpc_create_center_commission_draft', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_commission_bp: commissionBp,
    p_commission_base: commissionBase ?? null,
    p_head_commission_bps:
      headCommissions && headCommissions.length > 0
        ? headCommissions.map((row) => ({
            fee_head_id: row.feeHeadId,
            commission_bp: row.commissionBp,
          }))
        : null,
    p_effective_from: effectiveFrom ?? null,
  });

  if (error) {
    return rpcError(error.message);
  }

  return json({ ok: true, profileId: data as string }, 200);
};

function rpcError(message: string): Response {
  const match = /^(\d{3})\s+(.+)$/.exec(message);
  const code = match?.[2] ?? message;
  const status = Number(match?.[1] ?? 422);
  return json({ error: code }, Number.isFinite(status) ? status : 422);
}

function formatProfile(profile: ProfileRow) {
  return {
    id: profile.id,
    version: profile.version,
    status: profile.status,
    effective_from: profile.effective_from,
    vat_mode: profile.vat_mode,
    vat_bp: profile.vat_bp,
    commission_base: profile.commission_base,
    commission_bp: profile.commission_bp,
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
