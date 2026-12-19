import { jsPDF } from 'jspdf';
import { hasBengali, type ReceiptLabels, type ReceiptModel } from './receipt';

/** CLT-T-150 (CLT-D-056): the receipt labels carry the all-charges-inclusive note. */
type ReceiptPdfLabels = ReceiptLabels & {
  inclusiveNote: string;
  bn: ReceiptLabels['bn'] & { inclusiveNote: string };
};

/**
 * CLT-T-105 (plan 024 §8.5, §14.3) — the A5 receipt as a real PDF file.
 *
 * The spike showed that `window.print()` does nothing in the Android WebView, so the
 * native path builds the file here and hands it to the share sheet (./share.ts).
 *
 * Two text paths, on purpose:
 *
 *  - Latin, digits and BDT amounts are drawn as real PDF text with Noto Sans Bengali
 *    embedded in the file (jsPDF writes it as a CID TrueType subset), so they stay sharp
 *    and selectable.
 *  - Bangla is drawn from a canvas image. jsPDF places one glyph per code point and does
 *    no OpenType shaping, so `শিক্ষার্থীর` came out as `শকিষার্থীর` in a test: the vowel
 *    sign landed after the consonant and the conjunct broke apart. The WebView's own text
 *    engine does shape Bangla, so the run is rendered there at roughly 500 dpi and placed
 *    in the PDF. The result is correct on every viewer, which is the point of a receipt.
 */

export const RECEIPT_PAGE = { width: 148, height: 210, margin: 12, right: 136 } as const;

const LABEL_SIZE = 7.6;
const LABEL_EN_SIZE = 5.8;
const VALUE_SIZE = 9;
const ROW_STEP = 10.4;
const AMOUNT_SIZE = 14;

export type ReceiptOp =
  | {
      kind: 'text';
      text: string;
      x: number;
      y: number;
      size: number;
      style: 'normal' | 'bold';
      align: 'left' | 'right' | 'center';
      gray?: number | undefined;
    }
  | {
      kind: 'bangla';
      text: string;
      x: number;
      y: number;
      size: number;
      align: 'left' | 'right' | 'center';
    }
  | { kind: 'rule'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'box'; x: number; y: number; w: number; h: number };

/** Draw either a shaped Bangla run or plain text, at a baseline. */
function textOp(
  text: string,
  x: number,
  y: number,
  opts: {
    size: number;
    align?: 'left' | 'right' | 'center';
    style?: 'normal' | 'bold';
    gray?: number | undefined;
  },
): ReceiptOp {
  const align = opts.align ?? 'left';
  if (hasBengali(text)) {
    // A Bangla value is only ever left or right aligned by the layout below.
    return { kind: 'bangla', text, x, y, size: opts.size, align };
  }
  return {
    kind: 'text',
    text,
    x,
    y,
    size: opts.size,
    style: opts.style ?? 'normal',
    align,
    gray: opts.gray,
  };
}

/**
 * Lays the receipt out, in millimetres, from the model alone. Pure, so the layout can be
 * checked without a PDF viewer.
 */
export function planReceipt(model: ReceiptModel, labels: ReceiptPdfLabels): ReceiptOp[] {
  const ops: ReceiptOp[] = [];
  const { margin, right } = RECEIPT_PAGE;

  // Header: the centre as it prints on the receipt, then the Bangla title.
  ops.push(textOp(model.legalName ?? model.centerName, margin, 17, { size: 11.5, style: 'bold' }));
  // The branch name only appears when it is not already the entity name; otherwise the
  // header printed the same line twice.
  if (model.legalName && model.legalName !== model.centerName) {
    ops.push(textOp(model.centerName, margin, 21.5, { size: 8.4, gray: 0.25 }));
  }
  if (model.address) ops.push(textOp(model.address, margin, 26, { size: 7.6, gray: 0.3 }));
  if (model.phone) ops.push(textOp(model.phone, margin, 30, { size: 7.6, gray: 0.3 }));
  ops.push(textOp(labels.bn.title, RECEIPT_PAGE.width / 2, 37.5, { size: 12.5, align: 'center' }));
  ops.push(
    textOp(labels.title, RECEIPT_PAGE.width / 2, 41.5, { size: 7.2, align: 'center', gray: 0.35 }),
  );
  ops.push({ kind: 'rule', x1: margin, y1: 44, x2: right, y2: 44 });

  let y = 52;
  for (const row of model.rows) {
    const bnLabel = labels.bn.labels[row.key];
    const enLabel = labels.labels[row.key];
    if (row.emphasis) {
      // A gap first: the box used to sit on the row above and cover its label.
      y += 4;
      ops.push({ kind: 'box', x: margin, y: y - 8.5, w: right - margin, h: 12 });
      ops.push(textOp(bnLabel, margin + 2, y - 2, { size: LABEL_SIZE }));
      ops.push(textOp(enLabel, margin + 2, y + 2, { size: LABEL_EN_SIZE, gray: 0.4 }));
      ops.push(
        textOp(row.value, right - 2, y + 1, { size: AMOUNT_SIZE, align: 'right', style: 'bold' }),
      );
      y += ROW_STEP;
      continue;
    }

    ops.push(textOp(bnLabel, margin, y - 2.4, { size: LABEL_SIZE }));
    ops.push(textOp(enLabel, margin, y + 2.2, { size: LABEL_EN_SIZE, gray: 0.4 }));
    ops.push(textOp(row.value, right, y, { size: VALUE_SIZE, align: 'right' }));
    ops.push({ kind: 'rule', x1: margin, y1: y + 4, x2: right, y2: y + 4 });
    y += ROW_STEP;
  }

  // CLT-T-150 (CLT-D-056): receipts are all-charges-inclusive, with no breakdown.
  y += 2;
  ops.push(textOp(labels.bn.inclusiveNote, margin, y, { size: LABEL_SIZE }));
  ops.push(textOp(labels.inclusiveNote, margin, y + 3.6, { size: LABEL_EN_SIZE, gray: 0.4 }));
  y += ROW_STEP;

  if (model.pendingNumber) {
    ops.push(textOp(labels.pendingNumber, margin, y + 1, { size: 6.6, gray: 0.45 }));
    y += 6;
  }

  if (model.footer) ops.push(textOp(model.footer, margin, 197, { size: 6.8, gray: 0.35 }));

  // Stamps sit above the footer, so a voided receipt is obvious at a glance.
  if (model.stamps.includes('void')) {
    ops.push({ kind: 'box', x: 34, y: y + 6, w: 80, h: 16 });
    ops.push(textOp(labels.bn.void, RECEIPT_PAGE.width / 2, y + 15, { size: 13, align: 'center' }));
    ops.push(
      textOp(labels.void, RECEIPT_PAGE.width / 2, y + 20, {
        size: 7.4,
        align: 'center',
        gray: 0.35,
      }),
    );
  }
  if (model.stamps.includes('duplicate')) {
    const stampY = model.stamps.includes('void') ? y + 30 : y + 10;
    ops.push({ kind: 'box', x: 34, y: stampY - 8, w: 80, h: 14 });
    ops.push(
      textOp(labels.bn.duplicate, RECEIPT_PAGE.width / 2, stampY, { size: 12, align: 'center' }),
    );
    ops.push(
      textOp(labels.duplicate, RECEIPT_PAGE.width / 2, stampY + 4.6, {
        size: 7.2,
        align: 'center',
        gray: 0.35,
      }),
    );
  }

  return ops;
}

export interface Raster {
  /** A PNG data URL of the shaped run. */
  dataUrl: string;
  widthMm: number;
  heightMm: number;
  /** Distance from the top of the image down to the text baseline. */
  baselineMm: number;
}

export type Rasterizer = (text: string, sizePt: number) => Raster | null;

/**
 * Renders a Bangla run through the platform text engine, which is the only thing on the
 * phone that shapes Bengali correctly. Returns null when there is no canvas (the test
 * runner, or a prerender pass), and the caller then leaves the run out rather than
 * printing broken glyphs.
 */
export function createCanvasRasterizer(): Rasterizer {
  if (typeof document === 'undefined') return () => null;

  const FONT_PX = 72;
  const FAMILY = '"Noto Sans Bengali", "Noto Sans", sans-serif';
  const WEIGHT = 600;

  return (text, sizePt) => {
    const canvas = document.createElement('canvas');
    const measureCtx = canvas.getContext('2d');
    if (!measureCtx) return null;

    measureCtx.font = `${WEIGHT} ${FONT_PX}px ${FAMILY}`;
    const metrics = measureCtx.measureText(text);
    const ascent = Math.ceil(metrics.actualBoundingBoxAscent || FONT_PX * 0.75);
    const descent = Math.ceil(metrics.actualBoundingBoxDescent || FONT_PX * 0.3);
    const pad = 4;
    const width = Math.ceil(metrics.width) + pad * 2;
    const height = ascent + descent + pad * 2;

    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.font = `${WEIGHT} ${FONT_PX}px ${FAMILY}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#111111';
    ctx.fillText(text, pad, pad + ascent);

    const mmPerPx = (sizePt * (25.4 / 72)) / FONT_PX;
    return {
      dataUrl: canvas.toDataURL('image/png'),
      widthMm: width * mmPerPx,
      heightMm: height * mmPerPx,
      baselineMm: (pad + ascent) * mmPerPx,
    };
  };
}

/** The embedded font: a TrueType file, because jsPDF cannot read the served woff2. */
export const BENGALI_FONT_URL = '/fonts/NotoSansBengali-Regular.ttf';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function fetchBengaliFontBase64(): Promise<string | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const response = await fetch(BENGALI_FONT_URL);
    if (!response.ok) return null;
    return toBase64(new Uint8Array(await response.arrayBuffer()));
  } catch {
    return null;
  }
}

/** The receipt cannot be built without the Bengali face; the caller shows a message. */
export class ReceiptFontUnavailableError extends Error {
  constructor(message = 'bengali_font_unavailable') {
    super(message);
    this.name = 'ReceiptFontUnavailableError';
  }
}

const BENGALI_SAMPLE = 'শিক্ষার্থী';

/**
 * Loads everything a receipt needs before the first glyph is drawn: the Bengali face in
 * the document (the canvas rasteriser draws with it) and the TrueType file jsPDF embeds.
 *
 * The face is awaited, not assumed. A canvas that draws before `document.fonts.load`
 * resolves silently uses the system font, which is exactly the fallback that produced
 * broken conjuncts in the spike. Throws when either asset is missing, so the caller can
 * say so instead of printing a receipt that may be wrong.
 */
export async function prepareReceiptAssets(): Promise<{
  fontBase64: string;
  rasterize: Rasterizer;
}> {
  if (typeof document === 'undefined' || !document.fonts) {
    throw new ReceiptFontUnavailableError('no_document');
  }

  const face = '600 72px "Noto Sans Bengali"';
  try {
    await document.fonts.load(face, BENGALI_SAMPLE);
    await document.fonts.ready;
  } catch {
    // `check` below decides; a rejected load is the same as a missing face.
  }

  if (!document.fonts.check(face, BENGALI_SAMPLE)) {
    throw new ReceiptFontUnavailableError('bengali_face_missing');
  }

  const fontBase64 = await fetchBengaliFontBase64();
  if (!fontBase64) {
    throw new ReceiptFontUnavailableError('bengali_font_file_missing');
  }

  return { fontBase64, rasterize: createCanvasRasterizer() };
}

export interface ReceiptPdfOptions {
  /** Defaults to the canvas rasterizer. */
  rasterize?: Rasterizer | undefined;
  /** Defaults to fetching `BENGALI_FONT_URL`. */
  fontBase64?: string | null | undefined;
}

/**
 * Builds the receipt. Pass `fontBase64` and `rasterize` to reuse them across receipts —
 * the font is ~460 KB and both are expensive to prepare.
 */
export function buildReceiptPdf(
  model: ReceiptModel,
  labels: ReceiptPdfLabels,
  options: ReceiptPdfOptions = {},
): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a5', orientation: 'portrait', compress: true });
  const rasterize = options.rasterize ?? createCanvasRasterizer();
  const fontBase64 = options.fontBase64 ?? null;

  let fontName = 'helvetica';
  if (fontBase64) {
    doc.addFileToVFS('NotoSansBengali-Regular.ttf', fontBase64);
    doc.addFont('NotoSansBengali-Regular.ttf', 'NotoBengali', 'normal');
    fontName = 'NotoBengali';
  }

  for (const op of planReceipt(model, labels)) {
    if (op.kind === 'rule') {
      doc.setDrawColor(190);
      doc.setLineWidth(0.2);
      doc.line(op.x1, op.y1, op.x2, op.y2);
      continue;
    }
    if (op.kind === 'box') {
      doc.setDrawColor(120);
      doc.setLineWidth(0.4);
      doc.rect(op.x, op.y, op.w, op.h);
      continue;
    }
    if (op.kind === 'text') {
      // Only the regular weight of the Bengali font is embedded, so a "bold" request
      // would silently fall back to Helvetica and lose the Bengali glyphs.
      doc.setFont(fontName, fontName === 'helvetica' ? op.style : 'normal');
      doc.setFontSize(op.size);
      const tone = op.gray === undefined ? 20 : Math.round(255 * op.gray);
      doc.setTextColor(tone, tone, tone);
      doc.text(op.text, op.x, op.y, { align: op.align });
      continue;
    }

    const raster = rasterize(op.text, op.size);
    if (!raster) {
      // Never print a Bangla run in a fallback font: a receipt with broken conjuncts is
      // worse than a clear message (plan 024 §14.3).
      throw new ReceiptFontUnavailableError('bengali_rasterizer_unavailable');
    }
    const left =
      op.align === 'right'
        ? op.x - raster.widthMm
        : op.align === 'center'
          ? op.x - raster.widthMm / 2
          : op.x;
    doc.addImage(
      raster.dataUrl,
      'PNG',
      left,
      op.y - raster.baselineMm,
      raster.widthMm,
      raster.heightMm,
    );
  }

  return doc;
}

/** `receipt-BANS2261213001.pdf` — the entry number when it has one. */
export function receiptFileName(entryNumber: string | null | undefined, localId: string): string {
  const safe = (entryNumber && entryNumber.trim() !== '' ? entryNumber : localId)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `receipt-${safe}.pdf`;
}
