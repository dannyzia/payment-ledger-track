import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * CLT-T-193 (CLT-D-062 Stage 3): the center rate panel is dual-mode. Every center
 * owns and edits Commission, VAT and Payment Method Charge as EITHER a fixed BDT
 * amount OR a percentage, with two inputs per component that clear each other.
 * Commission is editable again (replacing the CLT-T-176 read-only strip), per-method
 * `charges_borne_by` is persisted, and Gross = Base + VAT is computed per head.
 *
 * The screen is checked by source shape, the same way the other screen tests do it.
 */

const APP_ROOT = process.cwd();
const PANEL = path.join(APP_ROOT, 'src/routes/(app)/admin/rates/+page.svelte');

function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('rate panel dual-mode (CLT-T-193)', () => {
  const source = read(PANEL);
  const saveStart = source.indexOf('async function saveDraft()');
  const saveBody = source.slice(saveStart, source.indexOf('async function publishDraft()'));
  const feeTableStart = source.indexOf('messages.rates.feeHeadsTitle');
  const methodTableStart = source.indexOf('Payment Method Charges', feeTableStart);
  const feeTable = source.slice(feeTableStart, methodTableStart);

  it('keeps the center-editable commission inputs and removes the CLT-T-176 read-only strip', () => {
    expect(source).not.toContain('Platform-Set');
    expect(source).not.toContain('Read-Only');
    expect(source).not.toContain('read-only');
    expect(source).not.toContain('commissionBp}');
    expect(source).not.toContain('headCommission');
    expect(source).toContain('data-testid="profile-commission-amount"');
    expect(source).toContain('data-testid="profile-commission-rate"');
    expect(source).toContain('data-testid={`head-commission-amount-${row.code}`}');
    expect(source).toContain('data-testid={`head-commission-rate-${row.code}`}');
    expect(saveBody).toContain('commission: {');
    expect(saveBody).toContain('commission_mode:');
    expect(saveBody).toContain('commission_poisha:');
  });

  it('gives VAT, Commission and Payment Method Charge two inputs each (Amount BDT + Rate %)', () => {
    for (const testId of [
      'profile-vat-amount',
      'profile-vat-rate',
      'profile-commission-amount',
      'profile-commission-rate',
    ]) {
      expect(source).toContain(`data-testid="${testId}"`);
    }
    expect(feeTable).toContain('VAT Amount (BDT)');
    expect(feeTable).toContain('VAT Rate (%)');
    expect(feeTable).toContain('Commission Amount (BDT)');
    expect(feeTable).toContain('Commission Rate (%)');
    expect(source).toContain('data-testid={`method-charge-amount-${mr.code}`}');
    expect(source).toContain('data-testid={`method-charge-rate-${mr.code}`}');
  });

  it('cross-clears the other input when one of Amount or Rate is entered', () => {
    // Profile VAT
    expect(source).toContain("if (vatAmountInput.trim() !== '') vatRateInput = '';");
    expect(source).toContain("if (vatRateInput.trim() !== '') vatAmountInput = '';");
    // Profile Commission
    expect(source).toContain("if (commissionAmountInput.trim() !== '') commissionRateInput = '';");
    expect(source).toContain("if (commissionRateInput.trim() !== '') commissionAmountInput = '';");
    // Fee head VAT and Commission
    expect(source).toContain("if (row.vatAmountInput.trim() !== '') row.vatRateInput = '';");
    expect(source).toContain("if (row.vatRateInput.trim() !== '') row.vatAmountInput = '';");
    expect(source).toContain(
      "if (row.commissionAmountInput.trim() !== '') row.commissionRateInput = '';",
    );
    expect(source).toContain(
      "if (row.commissionRateInput.trim() !== '') row.commissionAmountInput = '';",
    );
    // Payment method charge
    expect(source).toContain("if (mr.amountInput.trim() !== '') mr.rateInput = '';");
    expect(source).toContain("if (mr.rateInput.trim() !== '') mr.amountInput = '';");
  });

  it('has no raw basis-point inputs anywhere', () => {
    expect(source).not.toContain('basis points');
    expect(source).not.toContain('Basis Points');
    expect(source).not.toContain('commission-bp-input');
    expect(source).not.toContain('fee-bp-input');
    expect(source).not.toContain('vat-bp-input');
  });

  it('computes Gross = Base + VAT and computed Commission (BDT) per head', () => {
    expect(source).toContain('return { gross: base + vat, vat };');
    expect(feeTable).toContain('formatPoishaOrDash(rowGrossPoisha(row))');
    expect(feeTable).toContain('formatPoishaOrDash(rowCommissionPoisha(row))');
    expect(feeTable).toContain('data-testid="commission-readonly"');
    expect(feeTable).toContain('Gross is Base + VAT');
    expect(feeTable).toContain('messages.rates.amountBdt');
    expect(feeTable).toContain('messages.rates.gross');
    expect(feeTable).toContain('messages.rates.commissionBdt');
  });

  it('persists per-method charges_borne_by from the dropdown', () => {
    expect(source).toContain('data-testid={`method-borne-${mr.code}`}');
    expect(source).toContain('value="business"');
    expect(source).toContain('value="customer"');
    expect(saveBody).toContain('charges_borne_by: m.charges_borne_by,');
    expect(saveBody).toContain("charge_mode: isPercent ? 'percent' : 'fixed',");
    expect(saveBody).toContain('charge_poisha:');
  });

  it('sends dual-mode profile VAT/commission and per-head fields', () => {
    expect(saveBody).toContain('vat: {');
    expect(saveBody).toContain("mode: vatIsManual ? 'manual' : vatPercentMode,");
    expect(saveBody).toContain('amountPoisha: vatPoisha,');
    expect(saveBody).toContain("mode: commIsFixed ? 'fixed' : 'percent',");
    expect(saveBody).toContain('amountPoisha: commPoisha,');
    expect(saveBody).toContain("vat_poisha: vatIsPercent ? '0'");
    expect(saveBody).toContain("commission_mode: commIsPercent ? 'percent' : 'fixed',");
    expect(saveBody).toContain('commission_poisha: commIsPercent');
  });

  it('still blocks draft publish on an invalid or missing head row', () => {
    expect(source).toContain('feeHeadsIncomplete');
    expect(source).toContain(
      'exceeds100Percent || ratesInvalid || feeHeadsInvalid || feeHeadsIncomplete',
    );
    expect(source).toContain('rowVatInvalid(row)');
    expect(source).toContain('rowCommissionInvalid(row)');
  });
});
