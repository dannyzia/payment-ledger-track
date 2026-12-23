import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { calculateEntry } from '../src/calculate.js';
import { InvalidCalcInputError, DeductionsExceedGrossError } from '../src/errors.js';
import type {
  RateSnapshot,
  VatMode,
  RateMode,
  CommissionBase,
  ChargesBorneBy,
  CalcInput,
} from '../src/index.js';

function baseSnapshot(): RateSnapshot {
  return {
    rateProfileId: '00000000-0000-0000-0000-000000000001',
    version: 1,
    engineVersion: 1,
    vat: { mode: 'manual', bp: 0 },
    commission: { mode: 'percent', bp: 4200, base: 'gross' },
    chargeBp: 150,
    chargesBorneBy: 'business',
    rounding: 'half_up',
  };
}

const GROSS = 100000n;
const vatModes: VatMode[] = ['manual', 'percent_of_gross', 'percent_inclusive'];
const rateModes: RateMode[] = ['percent', 'fixed'];
const expectedVatByMode: Record<VatMode, bigint> = {
  manual: 0n,
  percent_of_gross: 15000n,
  percent_inclusive: 13043n,
};

describe('CLT-D-062 dual-mode (percent or fixed BDT) calculation', () => {
  it('covers all 12 combinations of VAT x commission x charge modes with exact values', () => {
    for (const vatMode of vatModes) {
      for (const commissionMode of rateModes) {
        for (const chargeMode of rateModes) {
          const commission =
            commissionMode === 'fixed'
              ? {
                  mode: 'fixed' as const,
                  bp: 0,
                  fixedPoisha: '20000',
                  base: 'gross' as const,
                }
              : { mode: 'percent' as const, bp: 4200, base: 'gross' as const };
          const chargeFields =
            chargeMode === 'fixed'
              ? {
                  chargeMode: 'fixed' as const,
                  chargeBp: 0,
                  chargeFixedPoisha: '2500',
                }
              : { chargeMode: 'percent' as const, chargeBp: 150 };

          const snapshot: RateSnapshot = {
            rateProfileId: '00000000-0000-0000-0000-000000000001',
            version: 1,
            engineVersion: 1,
            vat: { mode: vatMode, bp: vatMode === 'manual' ? 0 : 1500 },
            commission,
            ...chargeFields,
            chargesBorneBy: 'business',
            rounding: 'half_up',
          };

          const input: CalcInput = {
            grossPoisha: GROSS,
            snapshot,
            vatInputPoisha: vatMode === 'manual' ? 0n : undefined,
          };

          const result = calculateEntry(input);
          const expectedVat = expectedVatByMode[vatMode];
          const expectedCommission = commissionMode === 'fixed' ? 20000n : 42000n;
          const expectedCharge = chargeMode === 'fixed' ? 2500n : 1500n;
          const expectedNet = GROSS - expectedVat - expectedCommission - expectedCharge;

          expect(result.vatPoisha).toBe(expectedVat);
          expect(result.commissionPoisha).toBe(expectedCommission);
          expect(result.chargePoisha).toBe(expectedCharge);
          expect(result.businessChargePoisha).toBe(expectedCharge);
          expect(result.customerChargePoisha).toBe(0n);
          expect(result.netAfterDeductionsPoisha).toBe(expectedNet);
          expect(
            result.vatPoisha +
              result.commissionPoisha +
              result.businessChargePoisha +
              result.netAfterDeductionsPoisha,
          ).toBe(result.grossPoisha);
          expect(result.businessChargePoisha + result.customerChargePoisha).toBe(
            result.chargePoisha,
          );
        }
      }
    }
  });

  it('treats customer-borne fixed charge as zero business liability and does not reduce net', () => {
    const snapshot: RateSnapshot = {
      rateProfileId: '00000000-0000-0000-0000-000000000001',
      version: 1,
      engineVersion: 1,
      vat: { mode: 'manual', bp: 0 },
      commission: { mode: 'fixed', bp: 0, fixedPoisha: '20000', base: 'gross' },
      chargeMode: 'fixed',
      chargeBp: 0,
      chargeFixedPoisha: '2500',
      chargesBorneBy: 'customer',
      rounding: 'half_up',
    };

    const result = calculateEntry({ grossPoisha: GROSS, snapshot, vatInputPoisha: 0n });

    expect(result.chargePoisha).toBe(2500n);
    expect(result.businessChargePoisha).toBe(0n);
    expect(result.customerChargePoisha).toBe(2500n);
    expect(result.commissionPoisha).toBe(20000n);
    expect(result.netAfterDeductionsPoisha).toBe(80000n);
    expect(
      result.vatPoisha +
        result.commissionPoisha +
        result.businessChargePoisha +
        result.netAfterDeductionsPoisha,
    ).toBe(result.grossPoisha);
  });

  it('gives commissionOverridePoisha precedence over fixed commission mode', () => {
    const snapshot: RateSnapshot = {
      rateProfileId: '00000000-0000-0000-0000-000000000001',
      version: 1,
      engineVersion: 1,
      vat: { mode: 'manual', bp: 0 },
      commission: { mode: 'fixed', bp: 0, fixedPoisha: '20000', base: 'gross' },
      chargeBp: 0,
      chargesBorneBy: 'business',
      rounding: 'half_up',
    };

    const result = calculateEntry({
      grossPoisha: GROSS,
      snapshot,
      vatInputPoisha: 0n,
      commissionOverridePoisha: 12345n,
      commissionOverrideReason: 'manual correction',
    });

    expect(result.commissionPoisha).toBe(12345n);
    expect(result.netAfterDeductionsPoisha).toBe(87655n);
  });

  it('accepts zero fixedPoisha omitted or zero-valued in percent mode', () => {
    const withOmitted = baseSnapshot();
    const withZero: RateSnapshot = {
      ...baseSnapshot(),
      commission: { mode: 'percent', bp: 4200, fixedPoisha: '0', base: 'gross' },
      chargeMode: 'percent',
      chargeFixedPoisha: '0',
    };

    const r1 = calculateEntry({ grossPoisha: GROSS, snapshot: withOmitted, vatInputPoisha: 0n });
    const r2 = calculateEntry({ grossPoisha: GROSS, snapshot: withZero, vatInputPoisha: 0n });
    expect(r2).toEqual(r1);
  });

  it('rejects invalid dual-mode combinations with InvalidCalcInputError', () => {
    const invalidSnapshots: Array<[string, RateSnapshot]> = [
      [
        'fixed commission with non-zero bp',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 100, fixedPoisha: '100', base: 'gross' },
        },
      ],
      [
        'percent commission with non-zero fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'percent', bp: 100, fixedPoisha: '100', base: 'gross' },
        },
      ],
      [
        'fixed commission missing fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 0, base: 'gross' },
        },
      ],
      [
        'fixed commission negative fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 0, fixedPoisha: '-1', base: 'gross' },
        },
      ],
      [
        'fixed commission non-integer fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 0, fixedPoisha: '10.5', base: 'gross' },
        },
      ],
      [
        'fixed commission non-numeric fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 0, fixedPoisha: 'abc', base: 'gross' },
        },
      ],
      [
        'fixed commission empty fixedPoisha',
        {
          ...baseSnapshot(),
          commission: { mode: 'fixed', bp: 0, fixedPoisha: '', base: 'gross' },
        },
      ],
      [
        'invalid commission mode string',
        {
          ...baseSnapshot(),
          commission: {
            mode: 'bogus' as unknown as RateMode,
            bp: 0,
            fixedPoisha: '100',
            base: 'gross',
          },
        },
      ],
      [
        'fixed charge with non-zero chargeBp',
        {
          ...baseSnapshot(),
          chargeMode: 'fixed',
          chargeBp: 150,
          chargeFixedPoisha: '100',
        },
      ],
      [
        'percent charge with non-zero chargeFixedPoisha',
        {
          ...baseSnapshot(),
          chargeMode: 'percent',
          chargeFixedPoisha: '5',
        },
      ],
      [
        'fixed charge missing chargeFixedPoisha',
        {
          ...baseSnapshot(),
          chargeMode: 'fixed',
          chargeBp: 0,
        },
      ],
      [
        'fixed charge non-integer chargeFixedPoisha',
        {
          ...baseSnapshot(),
          chargeMode: 'fixed',
          chargeBp: 0,
          chargeFixedPoisha: '1.5',
        },
      ],
      [
        'fixed charge negative chargeFixedPoisha',
        {
          ...baseSnapshot(),
          chargeMode: 'fixed',
          chargeBp: 0,
          chargeFixedPoisha: '-10',
        },
      ],
      [
        'invalid charge mode string',
        {
          ...baseSnapshot(),
          chargeMode: 'bogus' as unknown as RateMode,
          chargeBp: 0,
          chargeFixedPoisha: '100',
        },
      ],
    ];

    for (const [_label, snapshot] of invalidSnapshots) {
      expect(
        () => calculateEntry({ grossPoisha: GROSS, snapshot, vatInputPoisha: 0n }),
        _label,
      ).toThrow(InvalidCalcInputError);
    }
  });

  it('throws DeductionsExceedGrossError when fixed deductions exceed gross', () => {
    const fixedCommission: RateSnapshot = {
      rateProfileId: '00000000-0000-0000-0000-000000000001',
      version: 1,
      engineVersion: 1,
      vat: { mode: 'manual', bp: 0 },
      commission: { mode: 'fixed', bp: 0, fixedPoisha: '200000', base: 'gross' },
      chargeBp: 0,
      chargesBorneBy: 'business',
      rounding: 'half_up',
    };
    expect(() =>
      calculateEntry({ grossPoisha: GROSS, snapshot: fixedCommission, vatInputPoisha: 0n }),
    ).toThrow(DeductionsExceedGrossError);

    const fixedCommissionAndCharge: RateSnapshot = {
      rateProfileId: '00000000-0000-0000-0000-000000000001',
      version: 1,
      engineVersion: 1,
      vat: { mode: 'manual', bp: 0 },
      commission: { mode: 'fixed', bp: 0, fixedPoisha: '60000', base: 'gross' },
      chargeMode: 'fixed',
      chargeBp: 0,
      chargeFixedPoisha: '50000',
      chargesBorneBy: 'business',
      rounding: 'half_up',
    };
    expect(() =>
      calculateEntry({
        grossPoisha: GROSS,
        snapshot: fixedCommissionAndCharge,
        vatInputPoisha: 0n,
      }),
    ).toThrow(DeductionsExceedGrossError);
  });

  it('property: 600 random dual-mode runs preserve conservation, partitioning, and non-negativity', () => {
    const vatModeArb = fc.constantFrom<VatMode>('manual', 'percent_of_gross', 'percent_inclusive');
    const rateModeArb = fc.constantFrom<RateMode>('percent', 'fixed');
    const baseArb = fc.constantFrom<CommissionBase>('gross', 'gross_minus_vat');
    const borneArb = fc.constantFrom<ChargesBorneBy>('business', 'customer');

    fc.assert(
      fc.property(
        fc.bigInt({ min: 100n, max: 100_000_000n }),
        fc.integer({ min: 0, max: 2500 }), // VAT bp
        vatModeArb,
        rateModeArb,
        rateModeArb,
        baseArb,
        borneArb,
        fc.integer({ min: 0, max: 5000 }), // commission bp
        fc.integer({ min: 0, max: 1000 }), // fixed commission fraction (0..10%)
        fc.integer({ min: 0, max: 500 }), // charge bp
        fc.integer({ min: 0, max: 1000 }), // fixed charge fraction (0..10%)
        (
          grossPoisha,
          vatBp,
          vatMode,
          commissionMode,
          chargeMode,
          commissionBase,
          chargesBorneBy,
          commissionBp,
          commissionFixedPct,
          chargeBp,
          chargeFixedPct,
        ) => {
          const fixedCommission = (grossPoisha * BigInt(commissionFixedPct)) / 10000n;
          const fixedCharge = (grossPoisha * BigInt(chargeFixedPct)) / 10000n;

          const commission =
            commissionMode === 'fixed'
              ? {
                  mode: 'fixed' as const,
                  bp: 0,
                  fixedPoisha: fixedCommission.toString(),
                  base: commissionBase,
                }
              : { mode: 'percent' as const, bp: commissionBp, base: commissionBase };
          const chargeFields =
            chargeMode === 'fixed'
              ? {
                  chargeMode: 'fixed' as const,
                  chargeBp: 0,
                  chargeFixedPoisha: fixedCharge.toString(),
                }
              : { chargeMode: 'percent' as const, chargeBp };

          const snapshot: RateSnapshot = {
            rateProfileId: '00000000-0000-0000-0000-000000000001',
            version: 1,
            engineVersion: 1,
            vat: { mode: vatMode, bp: vatBp },
            commission,
            ...chargeFields,
            chargesBorneBy,
            rounding: 'half_up',
          };

          const result = calculateEntry({
            grossPoisha,
            snapshot,
            vatInputPoisha: vatMode === 'manual' ? 0n : undefined,
          });

          expect(
            result.vatPoisha +
              result.commissionPoisha +
              result.businessChargePoisha +
              result.netAfterDeductionsPoisha,
          ).toBe(grossPoisha);
          expect(result.businessChargePoisha + result.customerChargePoisha).toBe(
            result.chargePoisha,
          );
          expect(result.vatPoisha >= 0n).toBe(true);
          expect(result.commissionPoisha >= 0n).toBe(true);
          expect(result.businessChargePoisha >= 0n).toBe(true);
          expect(result.customerChargePoisha >= 0n).toBe(true);
          expect(result.netAfterDeductionsPoisha >= 0n).toBe(true);
        },
      ),
      { numRuns: 600 },
    );
  });
});
