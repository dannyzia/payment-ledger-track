import { error, type RequestEvent } from '@sveltejs/kit';
import { getServiceSupabase } from '$lib/server/supabase';
import type { UserRole } from '@clt/shared';
import { PERMISSIONS, type Capability } from '$lib/server/capabilities';
import { decodeAssurance, type AssuranceLevel } from '$lib/server/assurance';

export interface CallerContext {
  userId: string;
  role: UserRole;
  centerId: string | null; // null strictly for platform roles (super_admin, franchisor)
  active: boolean;
  /** The role's licensed capabilities, resolved once from the registry (Plan 023 §6.1). */
  capabilities: ReadonlySet<Capability>;
  /**
   * The verified token's assurance level (Plan 023 §6.4). Read from the same token
   * `getUser` accepted, so it cannot be supplied by the client out of band.
   */
  aal: AssuranceLevel | null;
}

/**
 * Extracts and verifies the caller's JWT from the Authorization: Bearer header.
 * Throws standard SvelteKit error(401, ...) on auth failures (Hard Rule 7 & 9).
 */
export async function getCallerContext(event: RequestEvent): Promise<CallerContext> {
  const authHeader = event.request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw error(401, 'unauthorized: missing or malformed Authorization header');
  }

  const token = authHeader.substring(7).trim();
  if (!token) {
    throw error(401, 'unauthorized: empty Bearer token');
  }

  const supabase = getServiceSupabase();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token);

  if (authError || !user) {
    throw error(401, 'unauthorized: invalid or expired token');
  }

  const { data: profile, error: profError } = await supabase
    .from('profiles')
    .select('role, active, center_id')
    .eq('id', user.id)
    .single();

  if (profError || !profile) {
    throw error(401, 'unauthorized: profile not found');
  }

  if (profile.active === false) {
    throw error(403, 'user_deactivated');
  }

  // app_metadata wins (GoTrue claims are set by admin flows and re-derived into the
  // profile by fn_auth_users_sync_profile_role); fall back to the profile column.
  const appMetaCenterId = (user.app_metadata as { center_id?: string | undefined } | undefined)
    ?.center_id;
  const centerId: string | null = appMetaCenterId ?? profile.center_id ?? null;

  const role = profile.role as UserRole;
  // Platform roles (the seat and the franchisor) have no center. The franchisor keeps
  // the same NULL-center shape as the seat but holds no seat privilege.
  const platformRole = role === 'super_admin' || role === 'franchisor';
  if (!platformRole && !centerId) {
    throw error(403, 'unauthorized: profile has no center assigned');
  }

  // Plan 023 §6.3: a withheld center keeps its users' tokens valid until they expire,
  // so the center's status is enforced here, on every request that rebuilds context.
  // Platform roles are exempt: the seat may still read and act on a suspended center,
  // and the franchisor's grants are checked by each read RPC.
  if (!platformRole && centerId) {
    const { data: center, error: centerError } = await supabase
      .from('centers')
      .select('status')
      .eq('id', centerId)
      .single();

    if (centerError || !center) {
      throw error(403, 'center_not_found');
    }
    if (center.status === 'suspended') {
      throw error(403, 'center_suspended');
    }
    if (center.status === 'archived') {
      throw error(403, 'center_archived');
    }
  }

  return {
    userId: user.id,
    role,
    centerId,
    active: profile.active,
    capabilities: PERMISSIONS[role],
    aal: decodeAssurance(token),
  };
}

/**
 * Validates that caller has one of the required roles and is active.
 * Throws standard SvelteKit error(403, ...) if unauthorized.
 */
export function requireRole(caller: CallerContext, allowedRoles: UserRole[]) {
  if (!caller.active) {
    throw error(403, 'user_deactivated');
  }
  if (!allowedRoles.includes(caller.role)) {
    throw error(403, 'unauthorized: insufficient permissions');
  }
}

/**
 * Enforces that a caller belongs to the given center; super_admin passes for any center.
 */
export function assertCallerInCenter(caller: CallerContext, targetCenterId: string) {
  if (caller.role === 'super_admin') {
    return;
  }
  if (caller.centerId !== targetCenterId) {
    throw error(403, 'forbidden_tenant_mismatch');
  }
}

export function isSuperAdmin(caller: CallerContext): boolean {
  return caller.role === 'super_admin';
}
