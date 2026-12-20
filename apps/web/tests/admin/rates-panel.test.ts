import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * CLT-T-176 (CLT-D-061): commission is franchisor-set. The center rate panel edits
 * Amount and VAT only; per-head Commission (BDT) is read-only, computed from the
 * stored basis points at the stored base, and center saves carry no commission fields.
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

describe('rate panel fee heads (CLT-T-176)', () => {
  const source = read(PANEL);
  const feeTableStart = source.indexOf('messages.rates.feeHeadsTitle');
  const feeTable = source.slice(
    feeTableStart,
    source.indexOf('Payment Method Charges', feeTableStart),
  );

  it('renders Amount, VAT, Gross and read-only Commission (BDT) columns per head', () => {
    expect(feeTableStart).toBeGreaterThan(-1);
    expect(feeTable).toContain('messages.rates.feeHead');
    expect(feeTable).toContain('messages.rates.amountBdt');
    expect(feeTable).toContain('messages.rates.vatBdt');
    expect(feeTable).toContain('messages.rates.gross');
    expect(feeTable).toContain('messages.rates.commissionBdt');
    expect(feeTable).not.toContain('messages.rates.commissionPct');
  });

  it('has no commission input and no commission basis-points display anywhere', () => {
    expect(source).not.toContain('commissionPctInput');
    expect(source).not.toContain('parseCommissionPct');
    expect(source).not.toContain('Commission %');
    expect(source).not.toContain('Default Commission Rate');
    expect(source).not.toMatch(/<input[^>]*commission/i);
    expect(source).not.toContain('comm-pct-input');
    expect(feeTable).not.toContain('<select');
    expect(feeTable).not.toContain('Basis Points');
    expect(feeTable).not.toContain('basis points');
    expect(feeTable).not.toContain('commissionBp}');
    expect(feeTable).not.toContain('commission_bp');
  });

  it('renders Gross read-only as Amount + VAT and Commission (BDT) from stored bps', () => {
    expect(source).toContain(
      'parsePanelMoney(row.amountInput) + parsePanelMoney(row.vatAmountInput)',
    );
    // Commission (BDT) re-derives from the current Amount at the stored bps (R1, R4).
    expect(source).toContain('mulBp(parsePanelMoney(row.amountInput), row.commissionBp)');
    expect(source).toContain('commissionBp: rate?.commission_bp ?? 0,');
    expect(feeTable).not.toMatch(/<input[^>]*rowGrossPoisha/);
    expect(feeTable).toContain('formatPoishaOrDash(rowGrossPoisha(row))');
    expect(feeTable).toContain('formatPoishaOrDash(rowCommissionPoisha(row))');
    expect(feeTable).toContain('data-testid="commission-readonly"');
    expect(feeTable).toContain('tabular-nums');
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

  it('saves manual heads as manual VAT amounts and sends no commission fields', () => {
    expect(source).toContain("vat_mode: 'manual' as const,");
    expect(source).toContain('vat_poisha: parsePanelMoney(row.vatAmountInput).toString(),');
    const saveStart = source.indexOf('async function saveDraft()');
    const saveBody = source.slice(saveStart, source.indexOf('async function publishDraft()'));
    expect(saveStart).toBeGreaterThan(-1);
    expect(saveBody).not.toContain('commission_bp');
    expect(saveBody).not.toContain('commission: {');
    expect(saveBody).not.toContain('commissionBpValue');
    expect(saveBody).not.toContain('commission:');
  });

  it('still blocks draft publish on an invalid or missing head row (amount and VAT only)', () => {
    expect(source).toContain('!validMoneyInput(row.amountInput)');
    expect(source).toContain('!validMoneyInput(row.vatAmountInput)');
    expect(source).toContain('feeHeadsIncomplete');
    expect(source).toContain(
      'exceeds100Percent || ratesInvalid || feeHeadsInvalid || feeHeadsIncomplete',
    );
    expect(source).not.toContain('parseCommissionPct(row.commissionPctInput)');
  });
});
