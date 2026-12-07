/**
 * CLT-T-096 — the public demo flag (docs/DEMO_ENVIRONMENT_PLAN.md §3).
 *
 * One build-time flag, `PUBLIC_DEMO_MODE`, decides whether this deployment is the
 * demo. It is unset in production, so `isDemoMode()` is false there and every guard
 * below is a no-op: the response a real user gets is byte-for-byte the one they got
 * before this file existed.
 *
 * The three guarded actions are the ones that reach outside the demo database or
 * cannot be undone by the monthly reset:
 *
 *   invite      — sends email through Supabase Auth to an address a visitor typed.
 *   upload      — writes a file into Storage that the reset would have to chase.
 *   close_month — locks a month, after which the tour's reconcile stills are empty.
 *
 * Only the server calls `isDemoMode()`. Hiding a button is not enforcement; the
 * route refuses and the caller may not know the flag exists.
 */

/** Printed on every demo screen and in the demo login panel. */
export const DEMO_BANNER_TEXT = 'Demo: data resets on the 1st of every month';

/**
 * The fixed demo login. It is published on the demo login page on purpose, so the
 * text never goes stale after a reset. The platform super-admin seat is separate and
 * is never printed anywhere.
 *
 * The literals sit behind the build-time demo flag on purpose (CLT-T-102): Vite inlines
 * `PUBLIC_DEMO_MODE`, Rollup folds the ternary, so a production bundle carries no demo
 * credentials at all — they exist only in the build that renders the demo panel.
 */
export const DEMO_LOGIN_EMAIL =
  import.meta.env.PUBLIC_DEMO_MODE === 'true' ? 'demo-owner@cosmoledger.demo' : '';
export const DEMO_LOGIN_PASSWORD =
  import.meta.env.PUBLIC_DEMO_MODE === 'true' ? 'DemoLedger2026' : '';

export type DemoBlockedFeature = 'invite' | 'upload' | 'close_month';

const BLOCKED_MESSAGES: Record<DemoBlockedFeature, string> = {
  invite:
    'The demo cannot send invitations. Sign in with the demo account printed on this page instead.',
  upload:
    'The demo does not accept file uploads. The sample statement is already reconciled for you.',
  close_month: 'The demo does not close months. The month stays open so the tour always finds it.',
};

/**
 * `PUBLIC_DEMO_MODE` is read through `import.meta.env`, which Vite replaces at build
 * time (the app already reads its other PUBLIC_* values this way). Anything that is
 * not an explicit `true` — unset, empty, `0`, `false`, whitespace — means production.
 */
export function readDemoMode(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value !== 'string') return false;
  return value.trim().toLowerCase() === 'true';
}

export function isDemoMode(): boolean {
  return readDemoMode(import.meta.env.PUBLIC_DEMO_MODE);
}

/**
 * CLT-T-100 — the "Try the live demo" link on the production login page.
 *
 * `PUBLIC_DEMO_URL` is set on the production deployment only, and only once the demo
 * exists. It is accepted when it is an absolute `https` address that `URL` can parse;
 * anything else (unset, empty, `http:`, a bare host, a typo) yields `null` and the
 * login page renders exactly as it did before this link existed.
 *
 * The demo deployment always yields `null`, whatever the value: pointing the demo at
 * itself would be a dead end for a prospect, and the task that added this link asked
 * for it never to appear there.
 */
export function resolveDemoUrl(value: unknown, demoMode: boolean): string | null {
  if (demoMode) return null;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname) return null;
  return url.toString();
}

/** The link target for this build, or `null` when it must not be shown. */
export function demoLinkUrl(): string | null {
  return resolveDemoUrl(import.meta.env.PUBLIC_DEMO_URL, isDemoMode());
}

/**
 * The refusal every guarded route returns. 403 rather than 404: the action exists
 * and is intentionally withheld, and the message is written for the person who
 * clicked, not for a log parser.
 */
export function demoBlockedResponse(feature: DemoBlockedFeature): Response {
  return new Response(
    JSON.stringify({
      error: 'demo_mode',
      feature,
      message: BLOCKED_MESSAGES[feature],
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}
