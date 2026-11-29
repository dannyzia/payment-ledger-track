import { defineConfig } from '@playwright/test';

// Read-only tenant-isolation probe. Separate from the capture config so a run of this
// file can never reach the seed/tour steps.
//   TOUR_BASE_URL=https://payment-ledger-track.vercel.app \
//   TOUR_EMAIL=... TOUR_PASSWORD=... TOUR_ALLOW_PRODUCTION=demo-center-only \
//   pnpm exec playwright test -c marketing/tour/playwright.isolation.config.ts
export default defineConfig({
  testDir: '.',
  testMatch: 'isolation-check.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: 'list',
  outputDir: '../../test-results/marketing-isolation',
  use: { browserName: 'chromium' },
});
