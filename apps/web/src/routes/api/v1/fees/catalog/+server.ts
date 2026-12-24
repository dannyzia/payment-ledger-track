import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { looseFrom } from '$lib/server/loose-db';

/**
 * GET /api/v1/fees/catalog — the fee heads and the published head rates.
 *
 * Plan 024 §8.4 gives the head list to staff, because a staff member needs it to record a
 * fee payment. The published rates must travel with it, or the fee form cannot price an
 * entry and a receipt cannot print offline. Read-only: no audit row.
 *
 * A draft is deliberately not returned here. The rate screen reads its draft from
 * `/api/v1/admin/rates/draft`, which stays with the admin and the owner.
 */
export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const supabase = getServiceSupabase();

  type HeadRow = {
    id: string;
    code: string;
    name: string;
    kind: 'admission' | 'tuition' | 'half';
    subjects: number | null;
    active: boolean;
    sort_order: number;
  };
  const { data: headData, error: headError } = await looseFrom(supabase, 'fee_heads')
    .select('id, code, name, kind, subjects, active, sort_order')
    .eq('center_id', centerId)
    .order('sort_order');
  if (headError) {
    return new Response(JSON.stringify({ error: headError.message }), { status: 422 });
  }
  const heads = (headData ?? []) as HeadRow[];

  type ProfileRow = {
    id: string;
    version: number;
    effective_from: string;
    commission_base: 'gross_minus_vat' | 'gross';
  };
  const { data: profileData } = await looseFrom(supabase, 'rate_profiles')
    .select('id, version, effective_from, commission_base')
    .eq('center_id', centerId)
    .eq('status', 'published')
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  const profile = (profileData as ProfileRow | null) ?? null;

  type RateRow = {
    fee_head_id: string;
    amount_poisha: string | number;
    vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vat_bp: number;
    vat_poisha: string | number;
    commission_bp: number;
    commission_mode?: string | null;
    commission_poisha?: string | number | null;
  };
  let rates: RateRow[] = [];
  if (profile) {
    const { data: rateData } = await looseFrom(supabase, 'fee_head_rates')
      .select(
        'fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp, commission_mode, commission_poisha',
      )
      .eq('center_id', centerId)
      .eq('rate_profile_id', profile.id);
    rates = (rateData ?? []) as RateRow[];
  }

  return new Response(
    JSON.stringify({
      feeHeads: heads,
      published: profile
        ? {
            id: profile.id,
            version: profile.version,
            effective_from: profile.effective_from,
            commission_base: profile.commission_base,
            fee_head_rates: rates.map((row) => ({
              fee_head_id: row.fee_head_id,
              amount_poisha: String(row.amount_poisha),
              vat_mode: row.vat_mode,
              vat_bp: row.vat_bp,
              vat_poisha: String(row.vat_poisha),
              commission_bp: row.commission_bp,
              commission_mode: row.commission_mode === 'fixed' ? 'fixed' : 'percent',
              commission_poisha: String(row.commission_poisha ?? '0'),
            })),
          }
        : null,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
};
