# CLT-T-178 — PWA service-worker update recovery (CLT-R-035)

- Date: 2026-12-21
- Executor: A-IMP-1 (Implementer), branch `task/CLT-T-178`, commit `b6720cc`
- Brief: `docs/orchestration/briefs/CLT-T-178.md` (archived as sent)
- PR: https://github.com/dannyzia/payment-ledger-track/pull/51 (opened by the orchestrator after verification, so CI runs on the head)

## Diagnosis (A-IMP-1)

`apps/web/vite.config.ts` set `registerType: 'prompt'`, and the generated Workbox worker had no `skipWaiting` or `clientsClaim`. `+layout.svelte` registered with `virtual:pwa-register` and `onNeedRefresh` only opened `showUpgradeModal` — the calculation-engine upgrade prompt (PRD §9.2.2, `clt:upgrade-required`); the service-worker update path showed it and waited for the user to press "Reload Application". A staff device that never pressed it kept its old worker and old precache. `navigateFallback: '/'` then served the stale shell again on every launch, so a bundle baked with the retired Supabase origin stayed in control until site data was cleared. No code checked for or activated a waiting worker on startup.

## Fix (4 files, one commit)

- `apps/web/vite.config.ts`: `registerType: 'autoUpdate'`, `workbox.skipWaiting: true`, `workbox.clientsClaim: true`.
- `apps/web/src/lib/pwa/update.ts` (new): dead-backend guard. When online, `${PUBLIC_SUPABASE_URL}/auth/v1/health` unreachable (`no-cors` probe, 5 s timeout), a controller exists, and a newer worker is available: set `sessionStorage['clt_sw_dead_backend_recovery_attempted']` before touching the worker, `registration.update()`, SKIP_WAITING, reload once via fallback timer (no duplicate `controllerchange` listener; autoUpdate already reloads once). No newer worker → no reload, normal error state. First install (`no_controller`) → never triggers. Offline → `'offline'` before any probe (Hard Rule 6).
- `apps/web/src/routes/+layout.svelte`: guard wired at startup; engine-version modal kept for `clt:upgrade-required`.
- `apps/web/tests/pwa/update.test.ts` (new): 10 unit tests; added to the vitest include list.

## Executor evidence (highlights)

- Unit: `tests/pwa/update.test.ts` 10/10; full suite `Test Files 72 passed (72)`, `Tests 912 passed (912)`.
- svelte-check 0 errors / 0 warnings; ESLint and Prettier clean on the 4 files.
- Browser proofs (Playwright, `/tmp/clt178-proof-final.log`): upgrade and dead-host scenarios each show exactly one recovery reload after the swap (2 document requests total incl. the user reload) and a second reload shows 1 (no loop); offline reload never triggers the guard; a first install never triggers recovery.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-21)

- Delta re-checked: `git diff --stat 9c322f4..origin/task/CLT-T-178` → exactly the 4 claimed files; single commit `b6720cc` on `9c322f4`.
- Guard code read line by line: loop-guard flag set before any worker interaction; single `reloadOnce`; offline and first-install short-circuits; no money/sync/server files touched.
- Full web suite re-run in a clean `git worktree` of `b6720cc`: **72 files / 912 tests passed** (matches the executor's numbers).
- ESLint re-run on all 4 changed files: clean.
- CI on the branch: no run (workflow triggers on PR/push to main only) — PR #51 opened so CI runs on `b6720cc`.

Verdict: implementation verified, PR #51 open; merge + deployment verification follow under CLT-T-179.
