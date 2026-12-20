import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { messages } from '$lib/i18n/messages';

/**
 * CLT-T-174 (CLT-D-061): the rate panel edits fee-head amounts only.
 *
 * The app has no component renderer in Vitest, so the screen is checked by source shape,
 * the same way `landing-login.test.ts` and `security-return.test.ts` do it. Behaviour is
 * covered by the Playwright evidence in the task report.
 */

const APP_ROOT = process.cwd();
const PANEL = path.join(APP_ROOT, 'src/routes/(app)/admin/rates/+page.svelte');

function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('rate panel fee heads (CLT-T-174)', () => {
  const source = read(PANEL);
  const feeTableStart = source.indexOf('messages.rates.feeHeadsTitle');
  const feeTable = source.slice(
    feeTableStart,
    source.indexOf('Payment Method Charges', feeTableStart),
  );

  it('renders Amount, VAT, Gross, Commission % and Commission (BDT) columns per head', () => {
    expect(feeTableStart).toBeGreaterThan(-1);
    expect(feeTable).toContain('messages.rates.feeHead');
    expect(feeTable).toContain('messages.rates.amountBdt');
    expect(feeTable).toContain('messages.rates.vatBdt');
    expect(feeTable).toContain('messages.rates.gross');
    expect(feeTable).toContain('messages.rates.commissionPct');
    expect(feeTable).toContain('messages.rates.commissionBdt');
  });

  it('has no VAT-mode dropdown and no basis-points input or column', () => {
    expect(source).not.toContain('vat-mode-select');
    expect(source).not.toContain('VAT Calculation Mode');
    expect(source).not.toContain('Manual amount');
    expect(feeTable).not.toContain('<select');
    expect(feeTable).not.toContain('Basis Points');
    expect(feeTable).not.toContain('basis points');
    expect(feeTable).not.toContain('commissionBp}');
  });

  it('renders Gross read-only as Amount + VAT and Commission (BDT) as Amount x %/100', () => {
    expect(source).toContain(
      'parsePanelMoney(row.amountInput) + parsePanelMoney(row.vatAmountInput)',
    );
    expect(source).toContain('mulBp(parsePanelMoney(row.amountInput), bp)');
    expect(feeTable).not.toMatch(/<input[^>]*rowGrossPoisha/);
    expect(feeTable).toContain('formatPoishaOrDash(rowGrossPoisha(row))');
    expect(feeTable).toContain('formatPoishaOrDash(rowCommissionPoisha(row))');
  });

  it('renders percent-mode heads as read-only mode text without converting them', () => {
    expect(feeTable).toContain("row.vatMode === 'manual'");
    expect(feeTable).toContain('data-testid="vat-readonly"');
    expect(feeTable).toContain('vatModeLabel(row.vatMode)');
    expect(feeTable).toContain('bpToPct(row.vatBp)');
    // Saving a percent-mode row preserves its stored mode and basis points.
    expect(source).toContain('vat_mode: row.vatMode,');
    expect(source).toContain('vat_bp: row.vatBp,');
  });

  it('saves manual heads as manual VAT amounts and converts commission % to basis points', () => {
    expect(source).toContain("vat_mode: 'manual' as const,");
    expect(source).toContain('vat_poisha: parsePanelMoney(row.vatAmountInput).toString(),');
    expect(source).toContain(
      'const commissionBpValue = parseCommissionPct(row.commissionPctInput) ?? 0;',
    );
    expect(source).toContain('commission_bp: commissionBpValue,');
  });

  it('still blocks draft publish on an invalid or missing head row', () => {
    expect(source).toContain('parseCommissionPct(row.commissionPctInput) === null');
    expect(source).toContain('feeHeadsIncomplete');
    expect(source).toContain(
      'exceeds100Percent || ratesInvalid || feeHeadsInvalid || feeHeadsIncomplete',
    );
  });
});

describe('rate panel message keys (CLT-T-174, CLT-D-060)', () => {
  it('defines the English column labels and no Bengali text', () => {
    expect(messages.rates.amountBdt).toBe('Amount (BDT)');
    expect(messages.rates.vatBdt).toBe('VAT (BDT)');
    expect(messages.rates.gross).toBe('Gross');
    expect(messages.rates.commissionPct).toBe('Commission %');
    expect(messages.rates.commissionBdt).toBe('Commission (BDT)');
    expect(messages.rates).not.toHaveProperty('bn');
    for (const value of Object.values(messages.rates)) {
      expect(value).not.toMatch(/[\u0980-\u09FF]/);
    }
  });
});
