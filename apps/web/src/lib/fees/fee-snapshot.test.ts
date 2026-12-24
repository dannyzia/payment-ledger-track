import { describe, expect, it } from 'vitest';
import { calculateEntry } from '@clt/calc';
import { resolveFeeSnapshot, headRequiresPeriodMonth, type FeeHeadRate } from './fee-snapshot';

/**
 * CLT-T-105 (plan 024 §7 step 5): the per-head resolver must reproduce the PRD fixtures
 * and the source plan §3.2 illustration in exact poisha.
 */

const PROFILE = { id: 'profile-1', version: 4, commission_base: 'gross_minus_vat' as const };
const BKASH = { fee_bp: 115, charges_borne_by: 'business' as const };

function rate(overrides: Partial<FeeHeadRate> = {}): FeeHeadRate {
  return {
    fee_head_id: 'head-tuition-1',
    amount_poisha: '250000',
    vat_mode: 'manual',
    vat_bp: 0,
    vat_poisha: '0',
    commission_bp: 4200,
    ...overrides,
  };
}

describe('resolveFeeSnapshot', () => {
  it('reproduces the source plan illustration: ৳2,500, VAT 0, 42%, bKash 1.15%', () => {
    const { snapshot, grossPoisha, vatInputPoisha } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate(),
      methodRate: BKASH,
    });

    expect(grossPoisha).toBe(250000n);
    expect(vatInputPoisha).toBe(0n);
    expect(snapshot).toEqual({
      rateProfileId: 'profile-1',
      version: 4,
      engineVersion: 1,
      vat: { mode: 'manual', bp: 0 },
      commission: { bp: 4200, base: 'gross_minus_vat' },
      chargeBp: 115,
      chargesBorneBy: 'business',
      rounding: 'half_up',
    });

    const result = calculateEntry({ grossPoisha, snapshot, vatInputPoisha });
    expect(result.commissionPoisha).toBe(105000n); // ৳1,050.00
    expect(result.chargePoisha).toBe(2875n); // ৳28.75
    expect(result.netAfterDeductionsPoisha).toBe(142125n); // ৳1,421.25
  });

  it('takes the percent VAT mode and rate from the head, not the profile', () => {
    const { snapshot } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate({ vat_mode: 'percent_of_gross', vat_bp: 500, vat_poisha: '0' }),
      methodRate: BKASH,
    });
    expect(snapshot.vat).toEqual({ mode: 'percent_of_gross', bp: 500 });
  });

  it('uses an overridden amount as the gross without touching the head rates', () => {
    const { grossPoisha, snapshot } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate(),
      methodRate: BKASH,
      grossPoisha: 200000n,
    });
    expect(grossPoisha).toBe(200000n);
    expect(snapshot.commission.bp).toBe(4200);

    const result = calculateEntry({
      grossPoisha,
      snapshot,
      vatInputPoisha: 0n,
    });
    expect(result.commissionPoisha).toBe(84000n);
    expect(result.netAfterDeductionsPoisha).toBe(113700n);
  });

  it('carries a customer-borne method charge without deducting it from net', () => {
    const { snapshot, grossPoisha } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate({ commission_bp: 0 }),
      methodRate: { fee_bp: 150, charges_borne_by: 'customer' },
    });
    const result = calculateEntry({ grossPoisha, snapshot, vatInputPoisha: 0n });
    expect(result.customerChargePoisha).toBe(3750n);
    expect(result.businessChargePoisha).toBe(0n);
    expect(result.netAfterDeductionsPoisha).toBe(250000n);
  });

  it('keeps the commission base from the profile', () => {
    const { snapshot } = resolveFeeSnapshot({
      profile: { ...PROFILE, commission_base: 'gross' },
      headRate: rate(),
      methodRate: BKASH,
    });
    expect(snapshot.commission.base).toBe('gross');
  });

  it('fixed (manual) VAT mode makes Gross = Base + VAT', () => {
    const { grossPoisha, vatInputPoisha } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate({ amount_poisha: '250000', vat_mode: 'manual', vat_poisha: '37500' }),
      methodRate: BKASH,
    });
    expect(grossPoisha).toBe(287500n);
    expect(vatInputPoisha).toBe(37500n);
  });

  it('keeps a fixed commission in poisha in the snapshot', () => {
    const { snapshot } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate({ commission_mode: 'fixed', commission_bp: 0, commission_poisha: '5000' }),
      methodRate: BKASH,
    });
    expect(snapshot.commission).toEqual({
      mode: 'fixed',
      bp: 0,
      fixedPoisha: '5000',
      base: 'gross_minus_vat',
    });
  });

  it('keeps a fixed method charge in poisha in the snapshot', () => {
    const { snapshot } = resolveFeeSnapshot({
      profile: PROFILE,
      headRate: rate(),
      methodRate: {
        fee_bp: 0,
        charge_mode: 'fixed',
        charge_poisha: '2500',
        charges_borne_by: 'business',
      },
    });
    expect(snapshot.chargeBp).toBe(0);
    expect(snapshot.chargeMode).toBe('fixed');
    expect(snapshot.chargeFixedPoisha).toBe('2500');
  });

  it('asks for a period month on tuition and half heads only', () => {
    expect(headRequiresPeriodMonth('tuition')).toBe(true);
    expect(headRequiresPeriodMonth('half')).toBe(true);
    expect(headRequiresPeriodMonth('admission')).toBe(false);
  });
});
