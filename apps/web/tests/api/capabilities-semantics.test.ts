import { describe, it, expect } from 'vitest';
import {
  PERMISSIONS,
  hasCapability,
  hasCenterCapability,
  isCenterScoped,
  isPlatformRole,
} from '../../src/lib/capabilities';
import type { UserRole } from '@clt/shared';

/**
 * CLT-T-144 — pins the capability registry semantics (CLT-T-139 audit MINOR).
 *
 * `isCenterScoped` keeps its shipping behavior (`role !== 'super_admin'`) so no
 * call site moves; the franchisor is a NULL-center platform role whose franchise
 * surfaces gate through `hasCapability(role, 'franchisor.view')`.
 */
describe('capability registry semantics', () => {
  it('keeps isCenterScoped true for the franchisor', () => {
    expect(isCenterScoped('franchisor')).toBe(true);
  });

  it('treats super_admin and franchisor as platform roles', () => {
    expect(isPlatformRole('franchisor')).toBe(true);
    expect(isPlatformRole('super_admin')).toBe(true);
    expect(isPlatformRole('owner')).toBe(false);
    expect(isPlatformRole('admin')).toBe(false);
    expect(isPlatformRole('staff')).toBe(false);
  });

  it('licenses franchisor.view to the franchisor on both capability helpers', () => {
    expect(hasCapability('franchisor', 'franchisor.view')).toBe(true);
    expect(hasCenterCapability('franchisor', 'franchisor.view')).toBe(true);
  });

  it('defines a non-null permission set for all five roles', () => {
    const roles: UserRole[] = ['super_admin', 'owner', 'admin', 'staff', 'franchisor'];
    for (const role of roles) {
      const set = PERMISSIONS[role];
      expect(set).toBeInstanceOf(Set);
      expect(set.size).toBeGreaterThan(0);
    }
  });
});
