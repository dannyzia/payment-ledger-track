import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/database.types';

type RpcResult = { data: unknown; error: { message: string } | null };
type LooseRpc = (name: string, args: Record<string, unknown>) => Promise<RpcResult>;

/**
 * Plan 024 routines are not in the hand-maintained `database.types.ts` yet. This
 * wrapper keeps the call sites typed at the route boundary (Zod) and localised
 * here, instead of spelling the whole generated shape for four new tables.
 *
 * Bind the client instance: `@supabase/supabase-js`'s `rpc()` is a prototype
 * method that reads `this.rest`, so returning it detached makes `this` undefined
 * and throws at call time (caught by the CLT-T-116 live Preview smoke).
 */
export function feesRpc(supabase: SupabaseClient<Database>): LooseRpc {
  return supabase.rpc.bind(supabase) as unknown as LooseRpc;
}
