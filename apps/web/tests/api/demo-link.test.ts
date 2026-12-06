import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * CLT-T-100 — the demo link and the APK block on the login page.
 *
 * Two halves: the pure decision (`resolveDemoUrl` / `demoLinkUrl`) and the shape of
 * `(auth)/login/+page.svelte`, which is what actually puts the link on screen and
 * takes the APK block off the demo deployment. The page is checked the same way
 * `tests/admin/gate-parity.test.ts` checks navigation: by reading the source, because
 * this app has no component renderer in Vitest.
 */

const DEMO_URL = 'https://payment-ledger-track-demo.vercel.app';

import { demoLinkUrl, isDemoMode, resolveDemoUrl } from '$lib/demo';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('resolveDemoUrl', () => {
  it('offers a valid https address when the deployment is production', () => {
    expect(resolveDemoUrl(DEMO_URL, false)).toBe(`${DEMO_URL}/`);
    expect(resolveDemoUrl(`  ${DEMO_URL}  `, false)).toBe(`${DEMO_URL}/`);
    expect(resolveDemoUrl('https://demo.example.com/ledger?ref=site', false)).toBe(
      'https://demo.example.com/ledger?ref=site',
    );
  });

  it('offers nothing when the value is unset, empty or the wrong type', () => {
    expect(resolveDemoUrl(undefined, false)).toBeNull();
    expect(resolveDemoUrl(null, false)).toBeNull();
    expect(resolveDemoUrl(true, false)).toBeNull();
    expect(resolveDemoUrl('', false)).toBeNull();
    expect(resolveDemoUrl('   ', false)).toBeNull();
  });

  it('offers nothing that is not an absolute https address', () => {
    // A bare host is the mistake a copy-paste makes: no scheme, no link.
    expect(resolveDemoUrl('payment-ledger-track-demo.vercel.app', false)).toBeNull();
    expect(resolveDemoUrl('http://payment-ledger-track-demo.vercel.app', false)).toBeNull();
    expect(resolveDemoUrl('javascript:alert(1)', false)).toBeNull();
    expect(resolveDemoUrl('https://', false)).toBeNull();
    expect(resolveDemoUrl('not a url at all', false)).toBeNull();
  });

  it('never offers the link on the demo deployment, whatever the value', () => {
    expect(resolveDemoUrl(DEMO_URL, true)).toBeNull();
    expect(resolveDemoUrl('https://anything.example.com', true)).toBeNull();
    expect(resolveDemoUrl(undefined, true)).toBeNull();
  });
});

describe('demoLinkUrl', () => {
  it('is null in this run, where PUBLIC_DEMO_URL is unset like production today', () => {
    vi.stubEnv('PUBLIC_DEMO_URL', '');
    expect(demoLinkUrl()).toBeNull();
    expect(isDemoMode()).toBe(false);
  });

  it('is the demo address once PUBLIC_DEMO_URL is set on a production build', () => {
    vi.stubEnv('PUBLIC_DEMO_URL', DEMO_URL);
    vi.stubEnv('PUBLIC_DEMO_MODE', '');
    expect(demoLinkUrl()).toBe(`${DEMO_URL}/`);
  });

  it('is null on a demo build even with the variable set', () => {
    vi.stubEnv('PUBLIC_DEMO_URL', DEMO_URL);
    vi.stubEnv('PUBLIC_DEMO_MODE', 'true');
    expect(demoLinkUrl()).toBeNull();
  });
});

describe('(auth)/login/+page.svelte', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/routes/(auth)/login/+page.svelte'),
    'utf8',
  );

  function guardedBlock(open: string): string {
    const start = source.indexOf(open);
    expect(start, `${open} is missing`).toBeGreaterThan(-1);
    const end = source.indexOf('{/if}', start);
    expect(end, `${open} is not closed`).toBeGreaterThan(start);
    return source.slice(start, end);
  }

  it('renders the APK download block only when the demo flag is off', () => {
    const block = guardedBlock('{#if !demoMode}');
    expect(block).toContain('data-testid="apk-block"');
    expect(block).toContain('/downloads/kumon-ledger-track.apk');
    // The contact channels sit outside this guard: they must survive the demo.
    expect(block).not.toContain('messages.login.supportTitle');
  });

  it('renders the demo link only when a target was resolved, opening a new tab', () => {
    const block = guardedBlock('{#if demoLink}');
    expect(block).toContain('data-testid="demo-link"');
    expect(block).toContain('href={demoLink}');
    expect(block).toContain('target="_blank"');
    expect(block).toContain('rel="noopener noreferrer"');
    // A focus ring keeps it keyboard-visible, and the click is only intercepted in
    // the packaged app; on the web the anchor's own target handles it.
    expect(block).toContain('focus-visible:ring-2');
    expect(block).toContain('openExternallyInApp(demoLink)');
  });
});
