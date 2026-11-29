import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';

/**
 * READ-ONLY tenant-isolation probe for the live DEMO centre.
 *
 * Signs in as the demo owner and makes GET requests only: the seven center-admin read
 * routes plus the Admin Hub screen. It never posts, files, voids, invites, closes or edits
 * anything, and it never visits /admin/super.
 *
 * Output policy: it prints counts and DEMO-owned values only. A row is classified as
 * foreign by comparing `center_id` with the centre the session is bound to; when a payload
 * carries no `center_id`, only the count and the DEMO-visible fields are printed. No row
 * belonging to another centre is ever printed.
 */

const BASE = process.env.TOUR_BASE_URL ?? 'http://localhost:5173';
const EMAIL = process.env.TOUR_EMAIL ?? '';
const PASSWORD = process.env.TOUR_PASSWORD ?? '';
const ALLOW_PRODUCTION = process.env.TOUR_ALLOW_PRODUCTION ?? '';
const IS_PRODUCTION = new URL(BASE).hostname === 'payment-ledger-track.vercel.app';
const UPDATE_GATE = 'Application Update Required';

test.use({
  baseURL: BASE,
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});

test.beforeAll(() => {
  if (IS_PRODUCTION && ALLOW_PRODUCTION !== 'demo-center-only') {
    throw new Error('Refusing a production probe without TOUR_ALLOW_PRODUCTION=demo-center-only.');
  }
  if (!EMAIL || !PASSWORD) throw new Error('Set TOUR_EMAIL and TOUR_PASSWORD.');
});

async function dismissUpdateGate(page: Page): Promise<void> {
  const gate = page.getByText(UPDATE_GATE).first();
  await gate.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {});
  if (!(await gate.isVisible().catch(() => false))) return;
  await page.locator('#btn-upgrade-reload').click();
  await expect(gate).toBeHidden({ timeout: 25_000 });
}

async function sessionToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (k) => k.includes('auth-token') || k.includes('supabase'),
    );
    if (!key) return null;
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '{}');
      return parsed?.access_token ?? parsed?.currentSession?.access_token ?? null;
    } catch {
      return null;
    }
  });
  if (!token) throw new Error('no access token in localStorage after sign-in');
  return token;
}

interface ApiResult {
  status: number;
  body: Record<string, unknown> | null;
}

async function get(page: Page, token: string, path: string): Promise<ApiResult> {
  return page.evaluate(
    async ({ path, token }) => {
      const res = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
      let body: Record<string, unknown> | null = null;
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        body = null;
      }
      return { status: res.status, body };
    },
    { path, token },
  );
}

type Row = Record<string, unknown>;

const rowsOf = (result: ApiResult, key: string): Row[] =>
  Array.isArray(result.body?.[key]) ? (result.body?.[key] as Row[]) : [];

/** Rows whose center_id is not the demo centre, when the payload carries that column. */
const foreignRows = (rows: Row[], demoCenterId: string | null): Row[] =>
  demoCenterId === null ? [] : rows.filter((row) => String(row.center_id ?? '') !== demoCenterId);

test('tenant isolation, live DEMO centre', async ({ page }) => {
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await dismissUpdateGate(page);
  await page.fill('#login-email', EMAIL);
  await page.fill('#login-password', PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  await dismissUpdateGate(page);

  const token = await sessionToken(page);
  const session = (await get(page, token, '/api/v1/auth/session')).body ?? {};
  const demoCenterId = session.centerId ? String(session.centerId) : null;
  const report: Record<string, unknown> = {
    signedInAs: session.role,
    centre: `${session.centerCode} / ${session.centerName}`,
  };

  // 1. methods — payload carries center_id, so foreign rows are countable.
  const methods = await get(page, token, '/api/v1/admin/methods');
  const methodRows = rowsOf(methods, 'methods');
  report.methods = {
    status: methods.status,
    count: methodRows.length,
    foreign: foreignRows(methodRows, demoCenterId).length,
    distinctCenters: new Set(methodRows.map((row) => String(row.center_id ?? ''))).size,
  };

  // 2. payables — payload carries center_id.
  const payables = await get(page, token, '/api/v1/admin/payables');
  const payableRows = rowsOf(payables, 'payables');
  report.payables = {
    status: payables.status,
    count: payableRows.length,
    foreign: foreignRows(payableRows, demoCenterId).length,
    distinctCenters: new Set(payableRows.map((row) => String(row.center_id ?? ''))).size,
  };

  // 3. rates/draft — formatted payload, no center_id: report versions only.
  const rates = await get(page, token, '/api/v1/admin/rates/draft');
  const published = rates.body?.published as Row | null | undefined;
  const draft = rates.body?.draft as Row | null | undefined;
  report.ratesDraft = {
    status: rates.status,
    published: published
      ? {
          version: published.version,
          effectiveFrom: published.effective_from,
          commissionBp: published.commission_bp,
          vatMode: published.vat_mode,
          vatBp: published.vat_bp,
          methodRateCount: Array.isArray(published.method_rates)
            ? published.method_rates.length
            : 0,
        }
      : null,
    draft: draft
      ? {
          version: draft.version,
          effectiveFrom: draft.effective_from,
          commissionBp: draft.commission_bp,
          vatMode: draft.vat_mode,
          methodRateCount: Array.isArray(draft.method_rates) ? draft.method_rates.length : 0,
        }
      : null,
  };

  // 4. users — email is the only cross-tenant signal; print the demo account plus a flag.
  const users = await get(page, token, '/api/v1/admin/users');
  const userRows = rowsOf(users, 'users');
  report.users = {
    status: users.status,
    count: userRows.length,
    callerRole: users.body?.callerRole,
    demoEmailPresent: userRows.some(
      (row) => String(row.email).toLowerCase() === EMAIL.toLowerCase(),
    ),
    onlyDemoEmail: userRows.every((row) => String(row.email).toLowerCase() === EMAIL.toLowerCase()),
    roles: userRows.map((row) => String(row.role)).sort(),
  };

  // 5. devices — no center_id in the payload: count and shape only.
  const devices = await get(page, token, '/api/v1/admin/devices');
  const deviceRows = rowsOf(devices, 'devices');
  report.devices = {
    status: devices.status,
    count: deviceRows.length,
    activeUserEntries: deviceRows.reduce(
      (sum, row) => sum + (Array.isArray(row.active_users) ? row.active_users.length : 0),
      0,
    ),
  };

  // 6. stale reviews — entries payload, no center_id: count only.
  const staleReviews = await get(page, token, '/api/v1/admin/entries/stale-reviews');
  report.staleReviews = {
    status: staleReviews.status,
    count: rowsOf(staleReviews, 'entries').length,
  };

  // 7. stale anomalies — view payload carries center_id.
  const anomalies = await get(page, token, '/api/v1/admin/entries/stale-anomalies');
  const anomalyRows = rowsOf(anomalies, 'anomalies');
  report.staleAnomalies = {
    status: anomalies.status,
    count: anomalyRows.length,
    foreign: foreignRows(anomalyRows, demoCenterId).length,
  };

  // 8. Admin Hub: the card the tour shoots. The cards are filled from the background pull,
  // so read them only once the sync indicator has stopped moving.
  await page.goto('/admin', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Admin Hub' }).last()).toBeVisible({
    timeout: 20_000,
  });
  const indicator = page.locator('.sync-indicator').first();
  let previous = ((await indicator.textContent({ timeout: 2_000 }).catch(() => '')) ?? '').trim();
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(500);
    const current = (
      (await indicator.textContent({ timeout: 2_000 }).catch(() => '')) ?? ''
    ).trim();
    if (current === previous && !/Syncing/.test(current)) break;
    previous = current;
  }
  const hubText = ((await page.locator('main').innerText()) ?? '').split('\n');
  const methodLine =
    hubText.find((line) => /\d+\s+active payment method/i.test(line)) ??
    hubText.find((line) => /active payment method/i.test(line)) ??
    null;
  const methodBlock = await page.evaluate(() => {
    const el = [...document.querySelectorAll('main *')].find(
      (node) =>
        /payment methods/i.test((node.textContent ?? '').trim()) &&
        (node.children.length <= 3 || node.textContent!.length < 80),
    );
    return el ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : null;
  });
  report.adminHub = { syncedAs: previous, methodLine: methodLine?.trim() ?? null, methodBlock };
  await page.screenshot({ path: path.join(process.cwd(), 'test-results', 'admin-hub-probe.png') });

  console.log('ISOLATION_REPORT ' + JSON.stringify(report, null, 2));
});
