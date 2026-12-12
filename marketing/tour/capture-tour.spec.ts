import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Marketing tour capture. Two steps, run in order:
 *   1. seed  - files a dozen fake entries into a DEMO centre so no screen is empty
 *   2. tour  - walks every screen at phone size and saves 3x stills to marketing/tour/shots
 *
 * It COMMITS entries to whatever backend the app points at. It refuses the production
 * host unless TOUR_ALLOW_PRODUCTION=demo-center-only is set AND the signed-in centre is
 * the DEMO centre, and it cannot see which Supabase project a dev server talks to.
 *
 * Entries are permanent (CLT-R-029: the app cannot delete them). Phased run:
 *   TOUR_SEED_LIMIT=1   file only the first seed entry (trial)
 *   TOUR_FILE_LIVE_ENTRY=0  the tour fills the 5,000.00 entry but never stamps it
 *
 * Phases 1 to 4 of the live capture were run against the live DEMO centre, so the waits
 * below are the signals the app actually emits, not guesses:
 *   after STAMP & FILE  -> a "Saved offline as ... — pending background sync." banner, the
 *                          form resets to an empty Customer name, nothing redirects;
 *                          .sync-indicator then moves from "Offline (n pending)" to "Synced".
 */

/**
 * Where the kit points. CLT-T-096: the demo site is the sanctioned target, named once
 * through TOUR_DEMO_SITE_URL. TOUR_BASE_URL stays as the local/dev escape hatch.
 */
const DEMO_SITE = (process.env.TOUR_DEMO_SITE_URL ?? '').trim();
const BASE = DEMO_SITE || process.env.TOUR_BASE_URL || 'http://localhost:5173';
const EMAIL = process.env.TOUR_EMAIL ?? '';
const PASSWORD = process.env.TOUR_PASSWORD ?? '';
const SHOTS = path.join(process.cwd(), 'marketing', 'tour', 'shots');
const PRODUCTION_HOSTS = ['payment-ledger-track.vercel.app'];
// The one production centre a capture may write to. Anything else is refused.
const DEMO_CENTER_CODE = 'DEMO';
const DEMO_CENTER_NAME = 'Demo Center';
const ALLOW_PRODUCTION_VALUE = 'demo-center-only';
const ALLOW_PRODUCTION = process.env.TOUR_ALLOW_PRODUCTION ?? '';
const IS_PRODUCTION = PRODUCTION_HOSTS.includes(new URL(BASE).hostname);
// The demo site gets the same DEMO-centre assertion as production: if the capture is
// pointed at a demo project that holds more than the demo centre, it must not file.
const IS_DEMO_SITE = (() => {
  if (!DEMO_SITE) return false;
  try {
    return new URL(BASE).origin === new URL(DEMO_SITE).origin;
  } catch {
    return false;
  }
})();
const UPDATE_GATE = 'Application Update Required';
// The month that holds the demo statement. /reconcile opens on the current month, which has
// no statements, so the still would show the empty state. Override with TOUR_RECONCILE_MONTH.
const RECONCILE_MONTH = process.env.TOUR_RECONCILE_MONTH ?? '2026-11';

test.use({
  baseURL: BASE,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3, // 1170 x 2532 stills
  isMobile: true,
  hasTouch: true,
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  const host = new URL(BASE).hostname;
  if (IS_PRODUCTION && ALLOW_PRODUCTION !== ALLOW_PRODUCTION_VALUE) {
    throw new Error(
      `Refusing to run against production (${host}). Real centre data would end up in your marketing. ` +
        `Set TOUR_ALLOW_PRODUCTION=${ALLOW_PRODUCTION_VALUE} to capture the DEMO centre only.`,
    );
  }
  if (!EMAIL || !PASSWORD) {
    throw new Error('Set TOUR_EMAIL and TOUR_PASSWORD: the OWNER login of your DEMO centre.');
  }
  fs.mkdirSync(SHOTS, { recursive: true });
});

/**
 * Playwright opens a fresh browser (and empty storage) for every test, so the PWA's
 * engine-version gate can fire on any first load: the service worker finds a newer build
 * and opens a non-dismissible "Application Update Required" dialog. Its Reload button
 * activates the waiting worker and reloads once; after that reload the gate is gone.
 * If it is still there, the run cannot continue, so fail with what is on screen.
 */
async function dismissUpdateGate(page: Page, where: string): Promise<void> {
  const gate = page.getByText(UPDATE_GATE).first();
  // The need-refresh event lands just after the shell mounts, so give the gate a bounded
  // moment to appear before deciding it is absent.
  await gate.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {});
  if (!(await gate.isVisible().catch(() => false))) return;

  await page.locator('#btn-upgrade-reload').click();
  try {
    await expect(gate).toBeHidden({ timeout: 25_000 });
  } catch {
    throw new Error(
      `"${UPDATE_GATE}" is still on screen after one reload at ${where} (${page.url()}). ` +
        'Nothing was filed. Check the deployed build and the service worker before re-running.',
    );
  }
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await dismissUpdateGate(page, 'the login page');
  await page.fill('#login-email', EMAIL);
  await page.fill('#login-password', PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  await dismissUpdateGate(page, 'the screen after sign-in');
}

/**
 * The centre the session is actually bound to. The owner shell renders
 * "<CODE> - <Centre Name>" as the centre badge in the sidebar footer
 * (apps/web/src/routes/(app)/+layout.svelte). At phone width the sidebar is display:none,
 * so the badge is read with textContent rather than by visibility; if it is missing the
 * same value is read from /api/v1/auth/session, which is the payload the badge is built from.
 */
async function readCenterIdentity(
  page: Page,
): Promise<{ code: string; name: string; via: string }> {
  const badge = await page.evaluate(() => {
    // The badge is a Chip in the shell's footer, which is outside the <aside> and its
    // aria-label, so match the chip class and keep page content out of the search.
    const el = [...document.querySelectorAll('.chip')].find(
      (n) =>
        !n.closest('main') &&
        n.children.length === 0 &&
        /^[A-Z0-9]{2,8}\s+-\s+\S/.test((n.textContent ?? '').trim()),
    );
    return el ? (el.textContent ?? '').trim() : null;
  });
  if (badge) {
    const [code, ...rest] = badge.split(/\s+-\s+/);
    return {
      code: (code ?? '').trim(),
      name: rest.join(' - ').trim(),
      via: 'sidebar centre badge',
    };
  }

  const session = await page.evaluate(async (): Promise<Record<string, unknown> | null> => {
    const key = Object.keys(localStorage).find(
      (k) => k.includes('auth-token') || k.includes('supabase'),
    );
    if (!key) return null;
    let token: string | null = null;
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '{}');
      token = parsed?.access_token ?? parsed?.currentSession?.access_token ?? null;
    } catch {
      return null;
    }
    if (!token) return null;
    const res = await fetch('/api/v1/auth/session', {
      headers: { authorization: `Bearer ${token}` },
    });
    return res.ok ? await res.json() : null;
  });
  return {
    code: String(session?.centerCode ?? ''),
    name: String(session?.centerName ?? ''),
    via: '/api/v1/auth/session',
  };
}

/**
 * Production guard. Entries are immutable and cannot be deleted from the app, so this runs
 * immediately after sign-in and throws before any entry is filed if the session is not the
 * DEMO centre.
 */
async function assertDemoCenter(page: Page): Promise<void> {
  if (!IS_PRODUCTION && !IS_DEMO_SITE) return;
  const centre = await readCenterIdentity(page);
  if (centre.code !== DEMO_CENTER_CODE || centre.name !== DEMO_CENTER_NAME) {
    throw new Error(
      `Refusing to file entries: this session is "${centre.code} - ${centre.name}" ` +
        `(read from ${centre.via}), not "${DEMO_CENTER_CODE} / ${DEMO_CENTER_NAME}".`,
    );
  }
}

/**
 * Every page load starts a background pull, and a still caught mid-pull reads
 * "Syncing..." in the header. Wait until the indication has stopped changing for a second
 * (so a pull starting right after mount cannot slip through), then shoot immediately.
 */
async function waitForSettledSync(page: Page): Promise<void> {
  const indicator = syncIndicator(page);
  const read = async (): Promise<string> =>
    ((await indicator.textContent({ timeout: 2_000 }).catch(() => '')) ?? '').trim();
  let previous = await read();
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(500);
    const current = await read();
    if (current === previous && !/Syncing/.test(current)) return;
    previous = current;
  }
}

async function shot(page: Page, name: string): Promise<void> {
  await waitForSettledSync(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/**
 * Removes two app-side gaps from the dashboard still (README "Known gaps"): the
 * prior-month delta lines compare against an empty month and read "+100.0%", and the
 * floating NEW ENTRY pill sits on the trend card. Capture-time only — the app is not
 * changed, and the next page load puts both back.
 */
async function tidyDashboard(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const mark of document.querySelectorAll('span')) {
      if (!/^vs \d{4}-\d{2}$/.test((mark.textContent ?? '').trim())) continue;
      const line = mark.parentElement;
      if (line) line.style.display = 'none';
    }
    const pill = document.querySelector('#floating-action-menu');
    const dock = pill?.parentElement as HTMLElement | null;
    if (dock) dock.style.display = 'none';
  });
}

async function visit(page: Page, route: string, heading: string | RegExp): Promise<void> {
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: heading }).last()).toBeVisible({
    timeout: 20_000,
  });
}

const syncIndicator = (page: Page) => page.locator('.sync-indicator').first();

/** True when an entry for this customer is already in the ledger (the pivot in phase 2). */
async function ledgerHasCustomer(page: Page, customer: string): Promise<boolean> {
  await page.goto('/ledger', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Ledger' }).last()).toBeVisible({
    timeout: 20_000,
  });
  // Rows come from Dexie, filled by the background pull; wait for the push/pull to settle
  // before trusting an absence.
  await expect(syncIndicator(page)).toContainText('Synced', { timeout: 60_000 });
  // An empty ledger renders its empty state instead of day groups, which is a real answer.
  await expect(
    page
      .locator('section.day-group')
      .first()
      .or(page.getByText('No transactions found matching criteria.')),
  ).toBeVisible({ timeout: 20_000 });
  return (await page.getByText(customer, { exact: false }).count()) > 0;
}

async function fillEntry(
  page: Page,
  method: RegExp,
  gross: string,
  customer: string,
  ref: string,
): Promise<void> {
  const chips = page.locator('form button[aria-pressed]');
  await expect.poll(async () => chips.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  await chips.filter({ hasText: method }).first().click();
  await page.locator('#input-gross').fill(gross);
  const txn = page.locator('#input-txn-ref');
  if (await txn.isVisible().catch(() => false)) await txn.fill(ref);
  await page.locator('#input-customer').fill(customer);
  await expect(page.locator('#btn-save')).toBeEnabled({ timeout: 15_000 });
}

/**
 * STAMP & FILE, waiting on what the app actually emits: the "Saved offline as ..." banner,
 * then the form resetting itself (customer and gross cleared, focus back on Customer name),
 * then the background push finishing. Nothing navigates.
 */
async function stampAndFile(page: Page, expectedIndicator: RegExp = /Synced/): Promise<void> {
  await page.locator('#btn-save').click();
  await expect(page.getByText(/Saved offline as/i)).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('#input-customer')).toHaveValue('', { timeout: 15_000 });
  await expect(page.locator('#input-gross')).toHaveValue('');
  await expect(syncIndicator(page)).toContainText(expectedIndicator, { timeout: 60_000 });
}

// Fake people, varied amounts. Nothing is 5,000.00: the tour uses that amount live and the
// app warns on duplicate amounts entered within 5 minutes.
const SEED = [
  { method: /cash/i, gross: '3000.00', name: 'Nusrat J.' },
  { method: /b\s*kash/i, gross: '4200.00', name: 'Tanvir H.', ref: 'BK7A91C2' },
  { method: /visa/i, gross: '6500.00', name: 'Sadia R.', ref: 'VS20931' },
  { method: /cash/i, gross: '2800.00', name: 'Mehedi A.' },
  { method: /b\s*kash/i, gross: '3600.00', name: 'Farzana K.', ref: 'BK4C77D1' },
  { method: /master\s*card/i, gross: '5400.00', name: 'Imran S.', ref: 'MC88120' },
  { method: /b\s*kash/i, gross: '4800.00', name: 'Rafi T.', ref: 'BK1D02E9' },
  { method: /cash/i, gross: '3300.00', name: 'Anika M.' },
  { method: /visa/i, gross: '7000.00', name: 'Shakib N.', ref: 'VS55012' },
  { method: /b\s*kash/i, gross: '2500.00', name: 'Lamia P.', ref: 'BK9F31A6' },
  { method: /cash/i, gross: '3900.00', name: 'Arif D.' },
  { method: /b\s*kash/i, gross: '5200.00', name: 'Tasnim B.', ref: 'BK2E64B8' },
];

/** TOUR_SEED_LIMIT: "all" (default) or a count, for the one-entry trial run. */
function seedLimit(): number {
  const raw = (process.env.TOUR_SEED_LIMIT ?? 'all').trim();
  if (raw === '' || raw === 'all') return SEED.length;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`TOUR_SEED_LIMIT must be "all" or a whole number, got "${raw}".`);
  }
  return Math.min(n, SEED.length);
}

const FILE_LIVE_ENTRY = process.env.TOUR_FILE_LIVE_ENTRY !== '0';

test('1. seed the demo ledger', async ({ page }) => {
  const limit = seedLimit();
  console.log(`Seeding ${limit} of ${SEED.length} entries (TOUR_SEED_LIMIT).`);
  await signIn(page);
  await assertDemoCenter(page);

  let filed = 0;
  let skipped = 0;
  for (const entry of SEED.slice(0, limit)) {
    // Entries cannot be deleted, so never file one that is already there (this is also how
    // a full seed run skips the entry the trial run filed).
    if (await ledgerHasCustomer(page, entry.name)) {
      skipped += 1;
      console.log(`Skipping ${entry.name}: already in the ledger.`);
      continue;
    }
    await page.goto('/entries/new', { waitUntil: 'domcontentloaded' });
    await dismissUpdateGate(page, '/entries/new');
    await fillEntry(page, entry.method, entry.gross, entry.name, entry.ref ?? '');
    await stampAndFile(page);
    filed += 1;
    console.log(`Filed ${filed}: ${entry.name} ${entry.gross}`);
  }
  console.log(`Seed done: filed ${filed}, skipped ${skipped} already present.`);
});

test('2. capture the tour', async ({ page, context }) => {
  // No login still: the demo login panel prints the demo credentials on purpose, and a
  // screenshot of it would put them in the repository. The tour does not use this screen.
  await signIn(page);
  await assertDemoCenter(page);

  // 02 dashboard
  await visit(page, '/dashboard', /Executive Summary/);
  await expect(syncIndicator(page)).toContainText('Synced', { timeout: 60_000 });
  await tidyDashboard(page);
  await shot(page, '02-dashboard');

  // 03 new entry: empty -> method chosen -> live breakdown
  await page.goto('/entries/new', { waitUntil: 'domcontentloaded' });
  await dismissUpdateGate(page, '/entries/new');
  await expect(page.locator('#input-gross')).toBeVisible({ timeout: 20_000 });
  await shot(page, '03a-entry-empty');

  const chips = page.locator('form button[aria-pressed]');
  await expect.poll(async () => chips.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  await chips
    .filter({ hasText: /b\s*kash/i })
    .first()
    .click();
  await shot(page, '03b-entry-method');

  await fillEntry(page, /b\s*kash/i, '5000.00', 'Demo Parent', 'BKTOUR001');
  const breakdown = page.locator('.receipt-breakdown');
  await breakdown.scrollIntoViewIfNeeded();
  // The published demo rates: 40% commission on 5,000, bKash at 1.15%, no VAT.
  await expect(breakdown).toContainText('5,000.00');
  await expect(breakdown).toContainText('2,000.00');
  await expect(breakdown).toContainText('57.50');
  await expect(breakdown).toContainText('2,942.50');
  await shot(page, '03c-entry-breakdown');

  if (!FILE_LIVE_ENTRY) {
    // Everything else below is read-only, so a no-file run still re-shoots those screens.
    console.log('TOUR_FILE_LIVE_ENTRY=0: breakdown captured, nothing stamped.');
  } else {
    // 04 offline: the entry is filed with the network down, then syncs on reconnect.
    // Entries are permanent, so this runs once; TOUR_FILE_LIVE_ENTRY=0 re-shoots without it.
    await context.setOffline(true);
    await expect(syncIndicator(page)).toContainText('Offline', { timeout: 30_000 });
    await page.locator('#btn-save').click();
    await expect(page.getByText(/Saved offline as/i)).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('#input-customer')).toHaveValue('', { timeout: 15_000 });
    await shot(page, '04-offline-saved');

    // 04b-reconnected is not shot on purpose: the pill reads "Online" while the banner
    // still says "pending background sync", and the tour does not use it.
    await context.setOffline(false);
    await expect(syncIndicator(page)).toContainText('Synced', { timeout: 90_000 });
  }

  // 05 ledger + filters
  await visit(page, '/ledger', 'Ledger');
  await expect(syncIndicator(page)).toContainText('Synced', { timeout: 60_000 });
  await expect(page.locator('section.day-group').first()).toBeVisible({ timeout: 20_000 });
  await shot(page, '05-ledger');
  await page.getByRole('button', { name: /^Filters/ }).click();
  await shot(page, '05b-ledger-filters');
  await page.keyboard.press('Escape');

  // 06 settlements, 07 reconcile, 08 reports, 09 month close
  await visit(page, '/settlements', 'Monthly Settlements');
  await shot(page, '06-settlements');
  // The overview opens on the current month, which has no statements. Deep-link the month
  // that holds the demo statement rather than typing into the field, so the still has no
  // focus ring in it.
  await visit(page, `/reconcile?month=${RECONCILE_MONTH}`, 'Statement Reconciliation');
  await expect(page.getByText('Reconciled').first()).toBeVisible({ timeout: 20_000 });
  await shot(page, '07-reconcile');
  await visit(page, '/reports', 'Monthly Reports');
  await shot(page, '08-reports');
  await visit(page, '/months/close', 'Month Close Controls');
  await shot(page, '09-month-close');

  // 10 admin
  await visit(page, '/admin', 'Admin Hub');
  await shot(page, '10-admin-hub');
  await visit(page, '/admin/rates', 'Rate Profiles & Rules');
  await shot(page, '10b-admin-rates');
});
