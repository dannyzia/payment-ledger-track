// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { isNativeApp, openExternallyInApp } from '$lib/native/external-link';

/**
 * CLT-T-100 — the link must leave the app.
 *
 * Inside the APK the page is a WebView without multi-window support, so a
 * `target="_blank"` anchor is inert. The helper sends the URL through a top-level
 * navigation, which Capacitor's Android bridge turns into `Intent.ACTION_VIEW` (the
 * phone's browser) instead of loading it in the WebView.
 */

const URL_TO_OPEN = 'https://payment-ledger-track-demo.vercel.app';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('external links', () => {
  it('reports web, not app, in a browser', () => {
    expect(isNativeApp()).toBe(false);
  });

  it('leaves a normal web page alone so the anchor opens its own tab', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    expect(openExternallyInApp(URL_TO_OPEN)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it('navigates top-level inside the native app, which Capacitor hands to the browser', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });

    expect(isNativeApp()).toBe(true);
    expect(openExternallyInApp(URL_TO_OPEN)).toBe(true);
    expect(assign).toHaveBeenCalledWith(URL_TO_OPEN);
  });

  it('does nothing with an empty address', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    expect(openExternallyInApp('')).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
});
