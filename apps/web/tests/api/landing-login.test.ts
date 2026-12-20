import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { messages } from '$lib/i18n/messages';

/**
 * CLT-T-162 — public landing page, Windows MSI download row, and the new-center
 * onboarding panel. The app has no component renderer in Vitest, so the Svelte
 * surfaces are checked by source shape, the same way `demo-link.test.ts` and
 * `gate-parity.test.ts` do it. Behaviour is covered by the Playwright evidence.
 */

const APP_ROOT = process.cwd();
const LANDING = path.join(APP_ROOT, 'src/routes/+page.svelte');
const LOGIN = path.join(APP_ROOT, 'src/routes/(auth)/login/+page.svelte');
const GUARD = path.join(APP_ROOT, 'src/lib/auth/guard.ts');
const MSI = path.join(APP_ROOT, 'static/downloads/dp-ledger-track.msi');

function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('public landing page (+)page.svelte', () => {
  const source = read(LANDING);

  it('renders Android, Windows and Login actions with the exact download targets', () => {
    expect(source).toContain('href="/downloads/dp-ledger-track.apk"');
    expect(source).toContain('download="dp-ledger-track.apk"');
    expect(source).toContain('href="/downloads/dp-ledger-track.msi"');
    expect(source).toContain('download="dp-ledger-track.msi"');
    expect(source).toContain('href="/login"');
    expect(source).toContain('data-testid="landing-android"');
    expect(source).toContain('data-testid="landing-windows"');
    expect(source).toContain('data-testid="landing-login"');
  });

  it('shows the factual About paragraph and app name', () => {
    expect(source).toContain('messages.app.title');
    expect(source).toContain('messages.landing.about');
  });

  it('renders the QR image, features heading and contact links (CLT-T-167)', () => {
    expect(source).toContain('src="/images/apk-qr.svg"');
    expect(source).toContain('messages.landing.qrAlt');
    expect(source).toContain('messages.landing.featuresTitle');
    expect(source).toContain('https://wa.me/8801613249520');
    expect(source).toContain('mailto:admin@klt.digital-papyrus.com');
    expect(source).toContain('messages.landing.features.splitsValue');
    expect(source).toContain('messages.landing.android.meta');
  });

  it('does not reference the removed landing login-card keys', () => {
    expect(source).not.toContain('landing.loginTitle');
    expect(source).not.toContain('landing.loginMeta');
    expect(messages.landing).not.toHaveProperty('loginTitle');
    expect(messages.landing).not.toHaveProperty('loginMeta');
    expect(messages.landing.bn).not.toHaveProperty('loginTitle');
    expect(messages.landing.bn).not.toHaveProperty('loginMeta');
  });

  it('keeps signed-in redirects unchanged and does not redirect unauthenticated visitors', () => {
    expect(source).toContain("goto('/admin/super/security')");
    expect(source).toContain("goto('/dashboard')");
    expect(source).not.toContain("goto('/login')");
    // The landing renders only when the session is settled and signed out.
    expect(source).toContain('{#if session.loading || signedIn}');
  });
});

describe('client guard allows the public landing page', () => {
  const source = read(GUARD);

  it('returns early for the root path before the unauthenticated redirect', () => {
    expect(source).toContain("pathname === '/'");
    const publicIndex = source.indexOf("pathname === '/'");
    const redirectIndex = source.indexOf("goto('/login')");
    expect(publicIndex).toBeGreaterThan(-1);
    expect(redirectIndex).toBeGreaterThan(publicIndex);
  });
});

describe('login page: onboarding only, no download or contact content', () => {
  const source = read(LOGIN);

  it('removes the APK, MSI, QR and contact blocks', () => {
    expect(source).not.toContain('data-testid="apk-block"');
    expect(source).not.toContain('data-testid="msi-block"');
    expect(source).not.toContain('/downloads/');
    expect(source).not.toContain('/images/apk-qr.svg');
    expect(source).not.toContain('mailto:');
    expect(source).not.toContain('wa.me');
    expect(source).not.toContain('{#if !demoMode}');
  });

  it('keeps the sign-in form and demo surfaces unchanged', () => {
    expect(source).toContain('id="login-email"');
    expect(source).toContain('id="login-password"');
    expect(source).toContain('data-testid="demo-link"');
    expect(source).toContain('data-testid="demo-login-panel"');
  });

  it('renders the onboarding panel with the three neutral steps', () => {
    expect(source).toContain('data-testid="onboarding-panel"');
    expect(source).toContain('messages.login.onboardingTitle');
    expect(source).toContain('messages.login.onboardingSteps.contact');
    expect(source).toContain('messages.login.onboardingSteps.create');
    expect(source).toContain('messages.login.onboardingSteps.setup');
    expect(source).toContain('messages.login.onboardingContact');
    // The panel carries no invented contact details; only its message keys.
    const start = source.indexOf('data-testid="onboarding-panel"');
    const panel = source.slice(start);
    expect(panel).not.toMatch(/mailto:|wa\.me|tel:|@[a-z0-9.-]+\.[a-z]{2}/i);
  });
});

describe('Windows installer binary', () => {
  it('ships unchanged at the static download path', () => {
    const stat = fs.statSync(MSI);
    expect(stat.size).toBe(4_366_336);
  });
});

describe('EN/BN catalog parity', () => {
  type Tree = { [key: string]: string | Tree };

  function collect(obj: Tree, prefix = ''): string[] {
    const keys: string[] = [];
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'bn') continue;
      const full = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'object') keys.push(...collect(value, full));
      else keys.push(full);
    }
    return keys;
  }

  // CLT-D-060: the owner dashboard namespace and the CLT-T-174 rate panel labels are
  // English-only by decision.
  const ENGLISH_ONLY_SECTIONS = new Set(['dashboard', 'rates']);

  it('has the same leaf keys in EN and BN for every section, including landing and login', () => {
    const missingInBn: string[] = [];
    const missingInEn: string[] = [];
    for (const [section, value] of Object.entries(messages as Record<string, unknown>)) {
      const sec = value as Tree & { bn?: Tree };
      if (!sec || typeof sec !== 'object') continue;
      if (!sec.bn) {
        if (!ENGLISH_ONLY_SECTIONS.has(section)) {
          missingInBn.push(`${section}.bn (whole section)`);
        }
        continue;
      }
      const enKeys = collect(sec);
      const bnKeys = collect(sec.bn);
      for (const key of enKeys) if (!bnKeys.includes(key)) missingInBn.push(`${section}.${key}`);
      for (const key of bnKeys) if (!enKeys.includes(key)) missingInEn.push(`${section}.${key}`);
    }
    expect(missingInBn).toEqual([]);
    expect(missingInEn).toEqual([]);
  });

  it('covers the new landing, features, contact and onboarding keys in both languages', () => {
    const landing = messages.landing;
    expect(landing.bn.about).toBeTruthy();
    expect(landing.bn.featuresTitle).toBeTruthy();
    expect(landing.features.fastEntryValue).toBeTruthy();
    expect(landing.bn.features.fastEntryValue).toBeTruthy();
    expect(landing.features.splitsValue).toBeTruthy();
    expect(landing.bn.features.splitsValue).toBeTruthy();
    expect(landing.qrTitle).toBeTruthy();
    expect(landing.bn.qrTitle).toBeTruthy();
    expect(landing.qrBody).toBeTruthy();
    expect(landing.bn.qrBody).toBeTruthy();
    expect(landing.qrAlt).toBeTruthy();
    expect(landing.bn.qrAlt).toBeTruthy();
    expect(landing.contactTitle).toBeTruthy();
    expect(landing.bn.contactTitle).toBeTruthy();
    expect(landing.contactMeta).toBeTruthy();
    expect(landing.bn.contactMeta).toBeTruthy();
    expect(landing.bn.windows.action).toBeTruthy();
    expect(landing.bn.loginAction).toBeTruthy();
    const login = messages.login;
    expect(login.onboardingTitle).toBeTruthy();
    expect(login.bn.onboardingTitle).toBeTruthy();
    expect(login.onboardingSteps.contact).toBeTruthy();
    expect(login.bn.onboardingSteps.contact).toBeTruthy();
    expect(login.onboardingSteps.create).toBeTruthy();
    expect(login.bn.onboardingSteps.create).toBeTruthy();
    expect(login.onboardingSteps.setup).toBeTruthy();
    expect(login.bn.onboardingSteps.setup).toBeTruthy();
    expect(login.onboardingContact).toBeTruthy();
    expect(login.bn.onboardingContact).toBeTruthy();
  });
});
