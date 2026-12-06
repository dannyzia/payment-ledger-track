import { Capacitor } from '@capacitor/core';

/**
 * CLT-T-100 — opening a web link from inside the packaged app.
 *
 * Capacitor's Android WebView is created without multi-window support, so a plain
 * `<a target="_blank">` inside the APK does nothing at all. What does work is a
 * top-level navigation to an origin outside the app: `BridgeWebViewClient` hands it
 * to `Bridge.launchIntent`, which starts `Intent.ACTION_VIEW` — the phone's own
 * browser — and cancels the in-app load. `server.allowNavigation` is not set in
 * `capacitor.config.ts`, so the demo origin is never kept inside the WebView.
 *
 * The `@capacitor/browser` plugin was deliberately not added: it opens Chrome
 * Custom Tabs, which is an in-app surface, and the requirement here is the
 * external browser.
 */

/** True when the page is running inside the packaged Capacitor app. */
export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && Capacitor.isNativePlatform();
}

/**
 * Sends `url` to the phone's browser when this is the native app.
 *
 * Returns `true` when it took over the click — the caller must call
 * `preventDefault()`. Returns `false` on a normal web page, where the anchor's own
 * `target="_blank"` is the right behaviour and nothing is overridden.
 */
export function openExternallyInApp(url: string): boolean {
  if (!url || !isNativeApp()) return false;
  window.location.assign(url);
  return true;
}
