# CLT-T-183 — Fix the seat rates screen save defect (Blocker)

- Date: 2026-12-22
- Executor: A-IMP-1 (Implementer), branch `task/CLT-T-183`, commits `c5a5d4c` (fix) + `8e3ab90` (test)
- Brief: `docs/orchestration/briefs/CLT-T-183.md` (archived as sent)
- PR: https://github.com/dannyzia/payment-ledger-track/pull/53 (opened by the orchestrator after verification)
- Defect origin: CLT-T-180 screen, exposed by the CLT-T-182 click-through

## Fix (3 files)

- `+page.svelte`: `parseBp(value: unknown)` normalised with `String(value ?? '').trim()` (second layer of defence); commission and per-head inputs changed from `type="number" bind:value` (Svelte coerces to `number`) to `type="text"` with `inputmode="numeric"` + `pattern="[0-9]*"`, so bound state stays a string. Validation regex (`^\d{1,5}$`) + range + server-side Zod unchanged; labels, layout, GET/POST contracts unchanged; `parseBp` confirmed the only parse of a bound value in the file; publish flow sends no typed field.
- `tests/admin/seat-rates-save.test.ts` (new, 245 lines): mounts the real route screen with mocked `authFetch`; baseline render without page error; save click POSTs parsed integers (4300 / head 4450 / others 4200); `abc` and `10001` POST nothing and show the invalid message.
- `vite.config.ts`: VITEST-only resolve alias (bare `svelte` import → client entry) so component tests can `mount`; a full `browser` condition was tried and rejected because it pulled SvelteKit's client runtime into node suites; the guard is `process.env.VITEST ? … : undefined`, so app builds and the dev server keep normal resolution.

## Executor evidence

Red-to-green on the same test file: RED on `95cc8b2` (2 failed, `value.trim is not a function` / `Cannot read properties of null (reading 'trim')`), GREEN on the branch (3 passed). Regression: web 74 files / 934 tests; root `pnpm test` 407 / 10 skipped on a fresh throwaway DB (`CLT_TEST_DB_NAME=clt_test_clt183`); typecheck + svelte-check 0/0; eslint + prettier clean. Honest flags: click-through not re-run (CLT-T-184), screen's visual look unverified in a browser.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-22)

- Delta re-checked: exactly 3 files, two commits on `95cc8b2`. Fix and harness-guard diffs read line by line; the guard cannot affect builds or the dev server.
- Red-to-green reproduced in a clean worktree: reverting the screen to `origin/main`'s version with the test kept → **2 failed** with the exact defect messages; restoring the fix → **3 passed** (working tree clean against HEAD before the green run).
- Web suite re-run: **934/934**. Root `pnpm test` with a virgin throwaway DB name: **407 passed / 10 skipped** (matches the executor; the orchestrator's first root run failed on a reused dirty `clt_test` — the same documented pollution class — and a fresh name reproduced the green numbers).
- `pnpm typecheck` exit 0 (svelte-check 0/0); eslint clean on all three changed files.

Verdict: implementation verified; PR #53 open. Remaining: merge (CI green), then the CLT-T-184 click-through re-run on the local stack closes the loop opened by CLT-T-182.
