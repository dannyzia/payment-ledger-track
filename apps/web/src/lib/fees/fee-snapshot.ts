import type { ChargesBorneBy, RateSnapshot, VatMode } from '@clt/calc';

/**
 * CLT-T-105 (plan 024 §5 decision 1, §8.3): a fee head carries its own amount, VAT and
 * commission. The entry still stores the existing `RateSnapshot` shape, so
 * `calculateEntry` (Hard Rule 3) is called unchanged and `ENGINE_VERSION` stays 1 — no
 * installed build is locked out.
 *
 * The server resolves the same values from the published profile when the entry syncs,
 * so this module must agree with `create_entry` in
 * `supabase/migrations/20261214000017_fee_entries_sync.sql` field for field.
 */

/** One `fee_head_rates` row as it travels over JSON (poisha are decimal strings, Rule 2). */
export interface FeeHeadRate {
  fee_head_id: string;
  /** The head's scheduled fee, in poisha. */
  amount_poisha: string;
  vat_mode: VatMode;
  /** Rate for the percent modes; ignored when `vat_mode` is `manual`. */
  vat_bp: number;
  /** Fixed VAT for `manual` mode, in poisha. */
  vat_poisha: string;
  commission_bp: number;
}

export interface FeeHeadIdentity {
  id: string;
  code: string;
  kind: 'admission' | 'tuition' | 'half';
}

export interface FeeProfileIdentity {
  id: string;
  version: number;
  commission_base: 'gross_minus_vat' | 'gross';
}

export interface FeeMethodRate {
  fee_bp: number;
  charges_borne_by: ChargesBorneBy;
}

export interface ResolvedFee {
  /** The snapshot to store on the entry. */
  snapshot: RateSnapshot;
  /** The amount the head schedules, or the overridden amount when one is passed. */
  grossPoisha: bigint;
  /** Manual-mode VAT input, which `calculateEntry` requires. */
  vatInputPoisha?: bigint | undefined;
}

/** A tuition or half head must say which month it pays for; an admission head must not. */
export function headRequiresPeriodMonth(kind: FeeHeadIdentity['kind']): boolean {
  return kind === 'tuition' || kind === 'half';
}

/**
 * Builds the entry's rate snapshot from the head's published rate and the method's charge.
 *
 * `grossPoisha` is an override: a counter may collect more or less than the schedule, and
 * plan 024 §8.3 requires a reason for that. It never changes the head's VAT or commission
 * percentage, only the amount they are computed from.
 */
export function resolveFeeSnapshot(input: {
  profile: FeeProfileIdentity;
  headRate: FeeHeadRate;
  methodRate: FeeMethodRate;
  grossPoisha?: bigint | undefined;
}): ResolvedFee {
  const { profile, headRate, methodRate } = input;
  const grossPoisha = input.grossPoisha ?? BigInt(headRate.amount_poisha);

  const snapshot: RateSnapshot = {
    rateProfileId: profile.id,
    version: profile.version,
    engineVersion: 1,
    vat: { mode: headRate.vat_mode, bp: headRate.vat_mode === 'manual' ? 0 : headRate.vat_bp },
    commission: { bp: headRate.commission_bp, base: profile.commission_base },
    chargeBp: methodRate.fee_bp,
    chargesBorneBy: methodRate.charges_borne_by,
    rounding: 'half_up',
  };

  return {
    snapshot,
    grossPoisha,
    vatInputPoisha:
      headRate.vat_mode === 'manual' ? BigInt(headRate.vat_poisha) : (undefined as undefined),
  };
}
