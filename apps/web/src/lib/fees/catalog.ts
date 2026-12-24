import { authFetch } from '$lib/api/client';
import { db, type CachedFeeHead, type CachedFeeHeadRate } from '$lib/db';

/**
 * CLT-T-105 (plan 024 §7 steps 9 and 10): the fee catalog the screens need offline — the
 * center's five heads and the head rates of the published rate profile.
 *
 * The server is the only writer; this module copies what it returns into Dexie, so a fee
 * payment and a receipt work with no network. A failed refresh leaves the cache as it is
 * and reports `false`: an offline device must not lose the rates it already has.
 */

export interface CatalogResponse {
  feeHeads?: CachedFeeHead[];
  published?: {
    id: string;
    version: number;
    fee_head_rates?: Array<{
      fee_head_id: string;
      amount_poisha: string;
      vat_mode: CachedFeeHeadRate['vat_mode'];
      vat_bp: number;
      vat_poisha: string;
      commission_bp: number;
      commission_mode?: 'percent' | 'fixed';
      commission_poisha?: string;
    }>;
  } | null;
}

/** Copies the heads and their published rates into Dexie. False when offline. */
export async function refreshFeeCatalog(): Promise<boolean> {
  try {
    const res = await authFetch('/api/v1/fees/catalog');
    if (!res.ok) return false;
    return await storeCatalog((await res.json()) as CatalogResponse);
  } catch {
    return false;
  }
}

/** Stores a catalog response. Split out so a test can exercise it without a network. */
export async function storeCatalog(data: CatalogResponse): Promise<boolean> {
  const heads = (data.feeHeads ?? []).map((head) => ({
    ...head,
    sort_order: head.sort_order ?? 0,
  }));
  if (heads.length > 0) await db.feeHeads.bulkPut(heads);

  const published = data.published;
  if (published?.id) {
    const rows: CachedFeeHeadRate[] = (published.fee_head_rates ?? []).map((rate) => ({
      id: `${published.id}:${rate.fee_head_id}`,
      rate_profile_id: published.id,
      fee_head_id: rate.fee_head_id,
      amount_poisha: String(rate.amount_poisha),
      vat_mode: rate.vat_mode,
      vat_bp: rate.vat_bp,
      vat_poisha: String(rate.vat_poisha),
      commission_bp: rate.commission_bp,
      commission_mode: rate.commission_mode === 'fixed' ? 'fixed' : 'percent',
      commission_poisha: String(rate.commission_poisha ?? '0'),
    }));
    if (rows.length > 0) await db.feeHeadRates.bulkPut(rows);
  }

  return true;
}

/** Active heads in the owner's order. */
export async function cachedFeeHeads(): Promise<CachedFeeHead[]> {
  const heads = await db.feeHeads.toArray();
  return heads
    .filter((head) => head.active)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
}

/** The head rates stored for one rate-profile version. */
export async function cachedHeadRates(profileId: string): Promise<CachedFeeHeadRate[]> {
  return db.feeHeadRates.where('rate_profile_id').equals(profileId).toArray();
}

/** One head's rate in one profile, or null when the profile does not cover it. */
export function headRateFor(
  rates: readonly CachedFeeHeadRate[],
  headId: string,
): CachedFeeHeadRate | null {
  return rates.find((rate) => rate.fee_head_id === headId) ?? null;
}
