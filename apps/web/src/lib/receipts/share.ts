import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import type { jsPDF } from 'jspdf';

/**
 * CLT-T-105 — getting the receipt PDF out of the app.
 *
 * On the phone there is no download folder to write to and `window.print()` does nothing
 * (see plan 024 §14.3), so the file goes to the app's cache and then to the Android share
 * sheet: WhatsApp, Gmail, a printer app, or "Save to Files". The cache copy is disposable —
 * the ledger row is the record, not the file.
 *
 * The plugins are declared in `apps/web/package.json`, so `cap sync` registers them in the
 * native project; `scripts/build-android.sh` fails the build if they are missing.
 */

export type SaveResult = 'shared' | 'saved' | 'cancelled';

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function isNativePlatform(): boolean {
  return typeof window !== 'undefined' && Capacitor.isNativePlatform();
}

/**
 * Shares the PDF through the phone's share sheet, or downloads it in a browser.
 *
 * A share the user dismisses is reported as `cancelled`, not as an error: the receipt was
 * built and the file exists, the user simply chose not to send it.
 */
export async function shareReceiptPdf(doc: jsPDF, fileName: string): Promise<SaveResult> {
  const base64 = toBase64(doc.output('arraybuffer'));

  if (!isNativePlatform()) {
    doc.save(fileName);
    return 'saved';
  }

  const written = await Filesystem.writeFile({
    path: fileName,
    data: base64,
    directory: Directory.Cache,
    recursive: true,
  });

  try {
    await Share.share({
      title: fileName,
      files: [written.uri],
      dialogTitle: fileName,
    });
    return 'shared';
  } catch (error) {
    // The share sheet rejects when it cannot open, or when the user goes back.
    const message = error instanceof Error ? error.message : String(error);
    if (/cancel/i.test(message)) return 'cancelled';
    throw error;
  }
}
