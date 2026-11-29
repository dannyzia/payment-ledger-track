import { defineConfig } from '@playwright/test';

// Separate from the root playwright.config.ts (which only runs tests/e2e).
// Run from the repo root:
//   TOUR_BASE_URL=http://localhost:5173 TOUR_EMAIL=... TOUR_PASSWORD=... \
//   pnpm exec playwright test -c marketing/tour/playwright.tour.config.ts --headed
export default defineConfig({
  testDir: '.',
  testMatch: 'capture-tour.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: 'list',
  outputDir: '../../test-results/marketing-tour',
  use: {
    browserName: 'chromium',
  },
});
