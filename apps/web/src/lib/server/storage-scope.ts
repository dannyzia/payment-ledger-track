import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/database.types';

/**
 * Storage paths are tenant-scoped by a leading center id: `<center_id>/statements/…`
 * and `<center_id>/receipts/…`. Paths written before that prefix existed have no
 * center in them, so the only safe test for those is whether a row owned by the
 * caller's center names the exact path.
 */
const CENTER_PREFIX = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i;

export function hasCenterPrefix(path: string, centerId: string | null | undefined): boolean {
  if (!centerId) return false;
  const match = CENTER_PREFIX.exec(path);
  return match?.[1]?.toLowerCase() === centerId.toLowerCase();
}

/**
 * True when the key carries another center's UUID prefix. Legacy keys carry no
 * prefix and cannot be attributed either way, so they are not foreign here.
 */
export function isForeignCenterPath(path: string, centerId: string | null | undefined): boolean {
  const match = CENTER_PREFIX.exec(path);
  if (!match) return false;
  return !centerId || match[1]?.toLowerCase() !== centerId.toLowerCase();
}

type ReferenceTable = 'statements' | 'settlement_payments';

/**
 * True when a row belonging to `centerId` references this exact legacy path.
 * False on any error, so a failed lookup denies rather than allows.
 */
export async function isLegacyPathReferencedByCenter(
  supabase: SupabaseClient<Database>,
  table: ReferenceTable,
  path: string,
  centerId: string,
): Promise<boolean> {
  if (table === 'statements') {
    const { data, error } = await supabase
      .from('statements')
      .select('id')
      .eq('center_id', centerId)
      .eq('file_storage_path', path)
      .limit(1)
      .maybeSingle();
    return !error && data !== null;
  }

  const { data, error } = await supabase
    .from('settlement_payments')
    .select('id')
    .eq('center_id', centerId)
    .eq('receipt_storage_path', path)
    .limit(1)
    .maybeSingle();
  return !error && data !== null;
}
