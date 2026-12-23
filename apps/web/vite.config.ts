import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { SvelteKitPWA } from '@vite-pwa/sveltekit';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import { devOfflineShell } from './dev-offline-sw';

const require = createRequire(import.meta.url);
const APK_PATH = fileURLToPath(new URL('./static/downloads/dp-ledger-track.apk', import.meta.url));
const APK_MODULE_ID = 'virtual:apk-size';

/**
 * The download size printed on the login and download pages is read from the APK that
 * ships in `static/downloads/`, so a new release cannot leave a stale figure behind.
 * Decimal MB (1 MB = 1,000,000 B), one decimal place, resolved at build time.
 */
function apkSize(): Plugin {
  return {
    name: 'clt-apk-size',
    resolveId(id) {
      return id === APK_MODULE_ID ? `\0${APK_MODULE_ID}` : null;
    },
    load(id) {
      if (id !== `\0${APK_MODULE_ID}`) return null;
      const bytes = statSync(APK_PATH).size;
      const label = `${(bytes / 1_000_000).toFixed(1)} MB`;
      return `export const APK_BYTES = ${bytes};\nexport const APK_SIZE_LABEL = ${JSON.stringify(label)};\n`;
    },
  };
}

export default defineConfig({
  // Server-private env (SUPABASE_SERVICE_ROLE_KEY, bootstrap owner creds)
  // lives in the untracked root .env/.env.local that db:bootstrap also reads;
  // dev servers are spawned from apps/web, so the monorepo root is the env
  // base rather than leaving Vite to look for cwd-relative .env files.
  envDir: '../../',
  // CLT-T-183: Vitest resolves modules through the SSR pipeline, where the `svelte`
  // package root points at its server build and `mount` is not available. Component
  // tests need the client entry, so only the bare `svelte` import is pointed at it.
  // A full `browser` export condition would also pull SvelteKit's client runtime
  // into the node-environment suites, which needs `window`. Guarded by VITEST so
  // app builds and the dev server keep their normal resolution.
  resolve: process.env.VITEST
    ? {
        alias: [
          {
            find: /^svelte$/,
            replacement: require.resolve('svelte').replace(/index-server\.js$/, 'index-client.js'),
          },
        ],
      }
    : undefined,
  // Vite exposes only VITE_* by default. The app reads import.meta.env.PUBLIC_*
  // for the API base and the Supabase URL (src/hooks.client.ts, src/lib/api.ts,
  // src/lib/supabase/client.ts), so without this the packaged native build got
  // no API base at all and every /api/v1 call fell through to the asset server
  // (CLT-R-012). VITE_ is kept for the legacy fallbacks in those modules.
  envPrefix: ['PUBLIC_', 'VITE_'],
  plugins: [
    // Dev-only worker (/dev-offline-sw.js) so an offline reload can be exercised
    // locally; production precaching stays with SvelteKitPWA below.
    devOfflineShell(),
    apkSize(),
    tailwindcss(),
    sveltekit(),
    SvelteKitPWA({
      srcDir: 'src',
      strategies: 'generateSW',
      // CLT-R-035: a new worker must take control and reload the stale shell once.
      // With autoUpdate plus skipWaiting/clientsClaim, a returning browser never
      // keeps serving an old precached bundle (e.g. one baked with a dead backend URL).
      registerType: 'autoUpdate',
      // SvelteKit builds with relative asset paths (`vite.base = './'`), and the
      // plugin derives the worker URL from that base: `new Workbox("./sw.js")`.
      // Resolved against the current page it asks nested routes for
      // `/entries/sw.js`, `/ledger/sw.js`, … and every one of those 404s, so the
      // PWA never installs off the root. Both values must stay origin-absolute.
      base: '/',
      scope: '/',
      manifest: false, // External static/manifest.webmanifest, linked from app.html
      workbox: {
        // Precache all client chunks, styles, HTML shells, fonts, and icons (PRD §9.2);
        // the plugin auto-appends 'prerendered/**/*.{html,json}' for this globDirectory.
        // `ttf` is here for the receipt PDF: jsPDF embeds the TrueType file, and a
        // receipt must print offline (plan 024 §14.3).
        globPatterns: ['client/**/*.{js,css,html,ico,png,svg,webp,webmanifest,woff,woff2,ttf}'],
        // Single Page App offline fallback serving the precached root shell
        navigateFallback: '/',
        navigateFallbackDenylist: [/^\/api\/.*/, /^\/auth\/.*/],
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        runtimeCaching: [
          // Never intercept or cache mutating API requests (Hard Rule 6)
          {
            urlPattern: /^\/api\/.*/,
            handler: 'NetworkOnly',
          },
          // Never cache Supabase authentication or edge functions
          {
            urlPattern: /^https:\/\/[^/]*supabase\.co\/.*/,
            handler: 'NetworkOnly',
          },
          // Cache immutable fonts, images, and static assets
          {
            urlPattern: ({ request }) =>
              request.destination === 'style' ||
              request.destination === 'script' ||
              request.destination === 'font' ||
              request.destination === 'image',
            handler: 'CacheFirst',
            options: {
              cacheName: 'clt-static-assets',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 30 * 24 * 60 * 60, // 30 Days
              },
            },
          },
        ],
      },
      // Native builds disable service worker (managed by Plan 019)
      disable: process.env.CAPACITOR_BUILD === 'true',
    }),
  ],
  test: {
    // Vitest collects web-app unit tests from src plus the Plan 020 test suites
    // (tests/admin, tests/calc, tests/reports, tests/regression); Playwright specs in
    // tests/e2e are executed separately via `pnpm test:e2e`.
    // Scope test globs to this app's own suites: a bare 'tests/**/*.test.ts'
    // resolves from the workspace root and double-collects root-level
    // tests/ops (Plan 021) in this project as well.
    include: [
      'src/**/*.{test,spec}.?(c|m)[jt]s?(x)',
      'tests/admin/**/*.test.ts',
      'tests/api/**/*.test.ts',
      'tests/calc/**/*.test.ts',
      'tests/reports/**/*.test.ts',
      'tests/regression/**/*.test.ts',
      'tests/receipts/**/*.test.ts',
      'tests/pwa/**/*.test.ts',
    ],
    exclude: ['tests/e2e/**', 'node_modules/**'],
    environment: 'node',
  },
});
