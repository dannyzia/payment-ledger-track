import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildReceiptPdf,
  prepareReceiptAssets,
  ReceiptFontUnavailableError,
} from '$lib/receipts/pdf';
import { buildReceipt } from '$lib/receipts/receipt';
import { messages } from '$lib/i18n/messages';

/**
 * Plan 024 §14.3: the receipt must not print Bangla in a fallback font. The font is
 * awaited before rasterisation, and a missing font is an error the counter can see.
 */

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function model() {
  return buildReceipt({
    centerName: 'Demo Center',
    legalName: 'Demo Center Ltd',
    entryNumber: 'E-DEMO-202612-000013',
    localId: '#LOCAL-abc',
    entryDate: '2026-12-14',
    customerName: 'Ayesha Rahman',
    studentName: 'Ayesha Rahman',
    rollNo: 'DEMO1261214001',
    headName: 'Monthly Tuition Fee for 2 Sub',
    periodMonth: '2026-12-01',
    amountPoisha: '250000',
    methodName: 'bKash',
    issuedBy: 'Demo Owner',
    status: 'active',
    priorPrints: 0,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('receipt PDF font handling', () => {
  it('refuses to build a receipt when the Bangla run cannot be rasterised', () => {
    expect(() =>
      buildReceiptPdf(model(), messages.receipt, {
        fontBase64: null,
        rasterize: () => null,
      }),
    ).toThrow(ReceiptFontUnavailableError);
  });

  it('builds the receipt when the rasteriser returns an image', () => {
    const doc = buildReceiptPdf(model(), messages.receipt, {
      fontBase64: null,
      rasterize: () => ({ dataUrl: PNG_1PX, widthMm: 20, heightMm: 4, baselineMm: 3 }),
    });

    expect(doc.getNumberOfPages()).toBe(1);
    expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(1000);
  });

  it('reports a missing document instead of guessing', async () => {
    await expect(prepareReceiptAssets()).rejects.toBeInstanceOf(ReceiptFontUnavailableError);
  });

  it('reports a missing Bengali face', async () => {
    vi.stubGlobal('document', {
      fonts: { load: vi.fn(async () => []), ready: Promise.resolve(), check: () => false },
      createElement: () => ({ getContext: () => null }),
    });

    await expect(prepareReceiptAssets()).rejects.toBeInstanceOf(ReceiptFontUnavailableError);
  });

  it('returns the embedded font once the face is loaded', async () => {
    vi.stubGlobal('document', {
      fonts: { load: vi.fn(async () => []), ready: Promise.resolve(), check: () => true },
      createElement: () => ({ getContext: () => null }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([0, 1, 2, 3]))),
    );

    const assets = await prepareReceiptAssets();
    expect(assets.fontBase64).toBe('AAECAw==');
    expect(typeof assets.rasterize).toBe('function');
  });
});
