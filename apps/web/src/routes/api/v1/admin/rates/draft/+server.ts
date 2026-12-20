import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { mulBp } from '@clt/calc';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { looseFrom } from '$lib/server/loose-db';

const methodRateItemSchema = z.object({
  payment_method_id: z.string().uuid(),
  fee_bp: z.number().int().min(0).max(10000),
  charges_borne_by: z.enum(['business', 'customer']).default('business'),
});

/**
 * Plan 024 §8.3: one row per active fee head inside the draft. Amounts arrive as poisha
 * decimal strings and are sent to Postgres as decimal strings; the database parses them
 * into bigint, so no floating-point conversion ever touches money (Hard Rule 2).
 */
/**
 * CLT-T-176 (CLT-D-061): commission is set by the franchisor (platform), not the center.
 * Center payloads carry no commission fields; Zod strips any that arrive, and the route
 * reuses the stored commission values below. The database schema is unchanged.
 */
const feeHeadRateItemSchema = z.object({
  fee_head_id: z.string().uuid(),
  amount_poisha: z.string().regex(/^\d{1,15}$/),
  vat_mode: z.enum(['manual', 'percent_of_gross', 'percent_inclusive']).default('manual'),
  vat_bp: z.number().int().min(0).max(10000).default(0),
  vat_poisha: z
    .string()
    .regex(/^\d{1,15}$/)
    .default('0'),
});

const draftRateSchema = z.object({
  draftId: z.string().uuid().optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  vat: z.object({
    mode: z.enum(['manual', 'percent_of_gross', 'percent_inclusive']),
    rateBp: z.number().int().min(0).max(10000).optional(),
  }),
  methodRates: z.array(methodRateItemSchema).min(1),
  feeHeadRates: z.array(feeHeadRateItemSchema).optional(),
  note: z.string().optional(),
});

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const supabase = getServiceSupabase();

  // Load published profile with joined method details
  const { data: publishedRows } = await supabase
    .from('rate_profiles')
    .select('*, method_rates(*, payment_methods(id, code, name))')
    .eq('center_id', centerId)
    .eq('status', 'published')
    .order('version', { ascending: false })
    .limit(1);

  // Load latest draft profile if any
  const { data: draftRows } = await supabase
    .from('rate_profiles')
    .select('*, method_rates(*, payment_methods(id, code, name))')
    .eq('center_id', centerId)
    .eq('status', 'draft')
    .order('created_at', { ascending: false })
    .limit(1);

  // Plan 024 §8.3: the per-head rates of the two versions, joined to their head names
  // here rather than through a PostgREST embed, because the relation is composite.
  type FeeHeadRow = {
    id: string;
    code: string;
    name: string;
    kind: string;
  };
  const { data: headRows } = await looseFrom(supabase, 'fee_heads')
    .select('id, code, name, kind')
    .eq('center_id', centerId);
  const heads = (headRows ?? []) as unknown as FeeHeadRow[];
  const headById = new Map(heads.map((head) => [head.id, head]));

  type FeeHeadRateRow = {
    rate_profile_id: string;
    fee_head_id: string;
    amount_poisha: string | number;
    vat_mode: string;
    vat_bp: number;
    vat_poisha: string | number;
    commission_bp: number;
  };
  const { data: headRateRows } = await looseFrom(supabase, 'fee_head_rates')
    .select(
      'rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp',
    )
    .eq('center_id', centerId);
  const headRatesByProfile = new Map<string, FeeHeadRateRow[]>();
  for (const row of (headRateRows ?? []) as unknown as FeeHeadRateRow[]) {
    const bucket = headRatesByProfile.get(row.rate_profile_id) ?? [];
    bucket.push(row);
    headRatesByProfile.set(row.rate_profile_id, bucket);
  }

  type ProfileRow = {
    id: string;
    version: number | null;
    effective_from: string;
    vat_mode: string;
    vat_bp: number;
    commission_base: string;
    commission_bp: number;
    note?: string | null;
    method_rates?: Array<{
      method_id: string;
      charge_bp: number;
      payment_methods?: { code: string; name: string } | null;
    }>;
    charges_borne_by?: string;
  };
  const formatProfile = (p: ProfileRow | null | undefined) => {
    if (!p) return null;
    return {
      id: p.id,
      version: p.version,
      effective_from: p.effective_from,
      vat_mode: p.vat_mode,
      vat_bp: p.vat_bp,
      commission_base: p.commission_base,
      commission_bp: p.commission_bp,
      note: p.note ?? null,
      method_rates: (p.method_rates || []).map((mr) => ({
        payment_method_id: mr.method_id,
        code: mr.payment_methods?.code ?? '',
        name: mr.payment_methods?.name ?? '',
        fee_bp: mr.charge_bp,
        charges_borne_by: p.charges_borne_by ?? 'business',
      })),
      fee_head_rates: (headRatesByProfile.get(p.id) ?? []).map((fr) => ({
        fee_head_id: fr.fee_head_id,
        fee_head_code: headById.get(fr.fee_head_id)?.code ?? '',
        fee_head_name: headById.get(fr.fee_head_id)?.name ?? '',
        kind: headById.get(fr.fee_head_id)?.kind ?? '',
        amount_poisha: String(fr.amount_poisha),
        vat_mode: fr.vat_mode,
        vat_bp: fr.vat_bp,
        vat_poisha: String(fr.vat_poisha),
        commission_bp: fr.commission_bp,
      })),
    };
  };

  return new Response(
    JSON.stringify({
      published: formatProfile(publishedRows?.[0]),
      draft: formatProfile(draftRows?.[0]),
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
};

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  requireRole(caller, ['admin', 'owner']);

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_json' }), { status: 400 });
  }

  const parsed = draftRateSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  const supabase = getServiceSupabase();
  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  // Center callers cannot change commission. Reuse the stored draft's commission (or the
  // latest published profile when a new draft is created); the schema stays unchanged.
  type StoredProfile = { id: string; commission_bp: number; commission_base: string };
  let storedProfile: StoredProfile | null = null;
  if (parsed.data.draftId) {
    const { data } = await looseFrom(supabase, 'rate_profiles')
      .select('id, commission_bp, commission_base')
      .eq('center_id', centerId)
      .eq('id', parsed.data.draftId)
      .maybeSingle();
    storedProfile = (data as unknown as StoredProfile | null) ?? null;
  }
  if (!storedProfile) {
    const { data } = await looseFrom(supabase, 'rate_profiles')
      .select('id, commission_bp, commission_base')
      .eq('center_id', centerId)
      .eq('status', 'published')
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    storedProfile = (data as unknown as StoredProfile | null) ?? null;
  }
  // Bootstrap baseline defaults apply only when a center has no profile at all yet.
  const storedCommissionBp = storedProfile?.commission_bp ?? 4200;
  const storedCommissionBase = storedProfile?.commission_base ?? 'gross_minus_vat';

  type StoredHeadRate = { fee_head_id: string; commission_bp: number };
  const headCommissionById = new Map<string, number>();
  if (storedProfile) {
    const { data: storedHeadRates } = await looseFrom(supabase, 'fee_head_rates')
      .select('fee_head_id, commission_bp')
      .eq('center_id', centerId)
      .eq('rate_profile_id', storedProfile.id);
    for (const row of (storedHeadRates as unknown as StoredHeadRate[] | null) ?? []) {
      headCommissionById.set(row.fee_head_id, row.commission_bp);
    }
  }
  const headCommissionBp = (feeHeadId: string): number =>
    headCommissionById.get(feeHeadId) ?? storedCommissionBp;

  // 100% deduction upper-bound check (commission uses the stored franchisor values)
  const vatBp = parsed.data.vat.mode === 'manual' ? 0 : (parsed.data.vat.rateBp ?? 0);
  const maxCharge =
    parsed.data.methodRates.length > 0
      ? Math.max(0, ...parsed.data.methodRates.map((m) => m.fee_bp))
      : 0;

  const deductionsExceeded = () =>
    new Response(
      JSON.stringify({
        error: 'deductions_exceed_100_percent',
        message:
          'Sum of VAT, commission, and maximum method charge exceeds 10,000 basis points (100%).',
      }),
      { status: 422 },
    );

  if (vatBp + storedCommissionBp + maxCharge > 10000) {
    return deductionsExceeded();
  }

  // Every fee-head row also carries its own VAT, stored commission and fixed manual VAT.
  for (const row of parsed.data.feeHeadRates ?? []) {
    const rowCommissionBp = headCommissionBp(row.fee_head_id);
    const rowVatBp = row.vat_mode === 'manual' ? 0 : row.vat_bp;
    if (rowVatBp + rowCommissionBp + maxCharge > 10000) {
      return deductionsExceeded();
    }

    if (row.vat_mode === 'manual') {
      const amount = BigInt(row.amount_poisha);
      const manualVat = BigInt(row.vat_poisha);
      if (manualVat > amount) {
        return deductionsExceeded();
      }
      if (amount > 0n) {
        const commission = mulBp(amount, rowCommissionBp);
        const charge = mulBp(amount, maxCharge);
        if (manualVat + commission + charge > amount) {
          return deductionsExceeded();
        }
      }
    }
  }

  // p_profile_id defaults to NULL (create); CLI-generated types omit the null union (CLT-D-012).
  const NULL_TEXT = null as unknown as string;

  const { data, error } = await supabase.rpc('create_or_update_draft_rate_profile', {
    p_center_id: centerId,
    p_profile_id: parsed.data.draftId ?? NULL_TEXT,
    p_effective_from: parsed.data.effectiveFrom,
    p_vat_mode: parsed.data.vat.mode,
    p_vat_bp: parsed.data.vat.rateBp ?? 0,
    p_commission_base: storedCommissionBase,
    p_commission_bp: storedCommissionBp,
    p_method_rates: parsed.data.methodRates.map((mr) => ({
      method_id: mr.payment_method_id,
      charge_bp: mr.fee_bp,
    })),
    p_actor_id: caller.userId,
    ...(parsed.data.feeHeadRates && parsed.data.feeHeadRates.length > 0
      ? {
          p_fee_head_rates: parsed.data.feeHeadRates.map((row) => ({
            fee_head_id: row.fee_head_id,
            amount_poisha: row.amount_poisha,
            vat_mode: row.vat_mode,
            vat_bp: row.vat_mode === 'manual' ? 0 : row.vat_bp,
            vat_poisha: row.vat_poisha,
            commission_bp: headCommissionBp(row.fee_head_id),
          })),
        }
      : {}),
  });

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 422 });
  }

  return new Response(JSON.stringify({ success: true, profileId: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
