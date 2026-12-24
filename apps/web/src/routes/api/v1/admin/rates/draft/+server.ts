import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { calculateEntry, DeductionsExceedGrossError } from '@clt/calc';
import { resolveFeeSnapshot } from '$lib/fees/fee-snapshot';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { looseFrom } from '$lib/server/loose-db';

const poishaStringSchema = z.string().regex(/^\d{1,15}$/, 'Must be a non-negative integer string');

const methodRateItemSchema = z
  .object({
    payment_method_id: z.string().uuid(),
    fee_bp: z.number().int().min(0).max(10000).default(0),
    charge_mode: z.enum(['percent', 'fixed']).default('percent'),
    charge_poisha: poishaStringSchema.default('0'),
    charges_borne_by: z.enum(['business', 'customer']).default('business'),
  })
  .superRefine((value, ctx) => {
    if (value.charge_mode === 'percent' && value.charge_poisha !== '0') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['charge_poisha'],
        message: 'Percent charge mode must carry zero charge_poisha',
      });
    }
    if (value.charge_mode === 'fixed' && value.fee_bp !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fee_bp'],
        message: 'Fixed charge mode must carry zero basis points',
      });
    }
  });

/**
 * Plan 024 §8.3: one row per active fee head inside the draft. Amounts arrive as poisha
 * decimal strings and are sent to Postgres as decimal strings; the database parses them
 * into bigint, so no floating-point conversion ever touches money (Hard Rule 2).
 *
 * CLT-D-062 (CLT-T-193): every center owns its own commission, VAT and method charge,
 * each EITHER a percentage (`percent` / percent VAT mode) OR a fixed BDT amount
 * (`fixed` / manual VAT mode), never both.
 */
const feeHeadRateItemSchema = z
  .object({
    fee_head_id: z.string().uuid(),
    amount_poisha: poishaStringSchema,
    vat_mode: z.enum(['manual', 'percent_of_gross', 'percent_inclusive']).default('manual'),
    vat_bp: z.number().int().min(0).max(10000).default(0),
    vat_poisha: poishaStringSchema.default('0'),
    commission_mode: z.enum(['percent', 'fixed']).default('percent'),
    commission_bp: z.number().int().min(0).max(10000).default(0),
    commission_poisha: poishaStringSchema.default('0'),
  })
  .superRefine((value, ctx) => {
    if (value.vat_mode === 'manual' && value.vat_bp !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vat_bp'],
        message: 'Manual VAT mode must carry zero basis points',
      });
    }
    if (value.vat_mode !== 'manual' && value.vat_poisha !== '0') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vat_poisha'],
        message: 'Percent VAT mode must carry zero vat_poisha',
      });
    }
    if (value.commission_mode === 'percent' && value.commission_poisha !== '0') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_poisha'],
        message: 'Percent commission mode must carry zero commission_poisha',
      });
    }
    if (value.commission_mode === 'fixed' && value.commission_bp !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_bp'],
        message: 'Fixed commission mode must carry zero basis points',
      });
    }
  });

const vatSchema = z
  .object({
    mode: z.enum(['manual', 'percent_of_gross', 'percent_inclusive']),
    rateBp: z.number().int().min(0).max(10000).optional(),
    amountPoisha: poishaStringSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const amount = value.amountPoisha ?? '0';
    if (value.mode === 'manual') {
      if ((value.rateBp ?? 0) !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rateBp'],
          message: 'Manual VAT mode must carry zero basis points',
        });
      }
    } else {
      if (value.rateBp === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rateBp'],
          message: 'Percent VAT mode requires rateBp',
        });
      }
      if (amount !== '0') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amountPoisha'],
          message: 'Percent VAT mode must carry zero amountPoisha',
        });
      }
    }
  });

const commissionSchema = z
  .object({
    mode: z.enum(['percent', 'fixed']),
    rateBp: z.number().int().min(0).max(10000).optional(),
    amountPoisha: poishaStringSchema.optional(),
    base: z.enum(['gross_minus_vat', 'gross']).default('gross_minus_vat'),
  })
  .superRefine((value, ctx) => {
    const amount = value.amountPoisha ?? '0';
    if (value.mode === 'fixed') {
      if ((value.rateBp ?? 0) !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rateBp'],
          message: 'Fixed commission mode must carry zero basis points',
        });
      }
      if (value.amountPoisha === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amountPoisha'],
          message: 'Fixed commission mode requires amountPoisha',
        });
      }
    } else {
      if (value.rateBp === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rateBp'],
          message: 'Percent commission mode requires rateBp',
        });
      }
      if (amount !== '0') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amountPoisha'],
          message: 'Percent commission mode must carry zero amountPoisha',
        });
      }
    }
  });

const draftRateSchema = z.object({
  draftId: z.string().uuid().optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  vat: vatSchema,
  commission: commissionSchema,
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
    commission_mode: string | null;
    commission_poisha: string | number | null;
  };
  const { data: headRateRows } = await looseFrom(supabase, 'fee_head_rates')
    .select(
      'rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp, commission_mode, commission_poisha',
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
    vat_poisha?: string | number | null;
    commission_base: string;
    commission_bp: number;
    commission_mode?: string | null;
    commission_poisha?: string | number | null;
    note?: string | null;
    method_rates?: Array<{
      method_id: string;
      charge_bp: number;
      charge_mode?: string | null;
      charge_poisha?: string | number | null;
      charges_borne_by?: string | null;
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
      vat_poisha: String(p.vat_poisha ?? '0'),
      commission_base: p.commission_base,
      commission_bp: p.commission_bp,
      commission_mode: p.commission_mode ?? 'percent',
      commission_poisha: String(p.commission_poisha ?? '0'),
      note: p.note ?? null,
      method_rates: (p.method_rates || []).map((mr) => ({
        payment_method_id: mr.method_id,
        code: mr.payment_methods?.code ?? '',
        name: mr.payment_methods?.name ?? '',
        fee_bp: mr.charge_bp,
        charge_mode: mr.charge_mode ?? 'percent',
        charge_poisha: String(mr.charge_poisha ?? '0'),
        charges_borne_by: mr.charges_borne_by ?? p.charges_borne_by ?? 'business',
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
        commission_mode: fr.commission_mode ?? 'percent',
        commission_bp: fr.commission_bp,
        commission_poisha: String(fr.commission_poisha ?? '0'),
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

  // CLT-D-062 (CLT-T-193): the center owns commission, VAT and method charges.
  // Every component is either percent or fixed BDT, enforced by Zod above.
  const vatBp = parsed.data.vat.mode === 'manual' ? 0 : (parsed.data.vat.rateBp ?? 0);
  const vatPoisha = parsed.data.vat.mode === 'manual' ? (parsed.data.vat.amountPoisha ?? '0') : '0';
  const commissionBp =
    parsed.data.commission.mode === 'percent' ? (parsed.data.commission.rateBp ?? 0) : 0;
  const commissionPoisha =
    parsed.data.commission.mode === 'fixed' ? (parsed.data.commission.amountPoisha ?? '0') : '0';
  const commissionBase = parsed.data.commission.base;

  // Only percentage components count toward the 100% guard. Fixed-mode rows carry
  // basis points of zero by validation.
  const maxCharge =
    parsed.data.methodRates.length > 0
      ? Math.max(
          0,
          ...parsed.data.methodRates.map((m) => (m.charge_mode === 'fixed' ? 0 : m.fee_bp)),
        )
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

  if (vatBp + commissionBp + maxCharge > 10000) {
    return deductionsExceeded();
  }

  // Every fee-head row carries its own dual-mode VAT and commission. The calc
  // engine applies the same snapshot resolution and per-entry deduction guard
  // as the entry save path, so percent and fixed components are checked
  // together against every method rate.
  for (const row of parsed.data.feeHeadRates ?? []) {
    const rowCommissionBp = row.commission_mode === 'fixed' ? 0 : row.commission_bp;
    const rowVatBp = row.vat_mode === 'manual' ? 0 : row.vat_bp;
    if (rowVatBp + rowCommissionBp + maxCharge > 10000) {
      return deductionsExceeded();
    }

    for (const method of parsed.data.methodRates) {
      const resolved = resolveFeeSnapshot({
        profile: {
          id: parsed.data.draftId ?? '00000000-0000-0000-0000-000000000000',
          version: 0,
          commission_base: commissionBase,
        },
        headRate: {
          fee_head_id: row.fee_head_id,
          amount_poisha: row.amount_poisha,
          vat_mode: row.vat_mode,
          vat_bp: rowVatBp,
          vat_poisha: row.vat_poisha,
          commission_bp: rowCommissionBp,
          commission_mode: row.commission_mode,
          commission_poisha: row.commission_poisha,
        },
        methodRate: {
          fee_bp: method.fee_bp,
          charge_mode: method.charge_mode,
          charge_poisha: method.charge_poisha,
          charges_borne_by: method.charges_borne_by,
        },
      });

      if (resolved.grossPoisha <= 0n) continue;

      try {
        calculateEntry({
          grossPoisha: resolved.grossPoisha,
          snapshot: resolved.snapshot,
          vatInputPoisha: resolved.vatInputPoisha,
        });
      } catch (error) {
        if (error instanceof DeductionsExceedGrossError) {
          return deductionsExceeded();
        }
        throw error;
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
    p_vat_bp: vatBp,
    p_vat_poisha: vatPoisha,
    p_commission_base: commissionBase,
    p_commission_bp: commissionBp,
    p_commission_mode: parsed.data.commission.mode,
    p_commission_poisha: commissionPoisha,
    p_method_rates: parsed.data.methodRates.map((mr) => ({
      method_id: mr.payment_method_id,
      charge_bp: mr.charge_mode === 'fixed' ? 0 : mr.fee_bp,
      charge_mode: mr.charge_mode,
      charge_poisha: mr.charge_poisha,
      charges_borne_by: mr.charges_borne_by,
    })),
    p_actor_id: caller.userId,
    ...(parsed.data.feeHeadRates && parsed.data.feeHeadRates.length > 0
      ? {
          p_fee_head_rates: parsed.data.feeHeadRates.map((row) => ({
            fee_head_id: row.fee_head_id,
            amount_poisha: row.amount_poisha,
            vat_mode: row.vat_mode,
            vat_bp: row.vat_mode === 'manual' ? 0 : row.vat_bp,
            vat_poisha: row.vat_mode === 'manual' ? row.vat_poisha : '0',
            commission_mode: row.commission_mode,
            commission_bp: row.commission_mode === 'fixed' ? 0 : row.commission_bp,
            commission_poisha: row.commission_mode === 'fixed' ? row.commission_poisha : '0',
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
