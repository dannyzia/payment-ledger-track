# CLT-T-185 — Independent verification of Plan 023 (§8) and hosted production read-only checks

- Date: 2026-12-23
- Executor: A-AUD-1 (Auditor), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-185.md` (archived as sent; backfilled 2026-12-23)
- Worktree: `/tmp/clt-aud185-wt` at `6f139c10048569d9b39161e61b412fd3cf8dfd85` (subsequently cleared by machine reboot at ~10:01)
- Result: Local §8 criteria 1, 2, 3, 5, 6 PASS; §8 criterion 4 FAIL on literal "step 14 entry only" wording (11 matches — doc-wording discrepancy, `CLT-D-037` remains open with default `silent`); §7 test files PASS; hosted production read-only catalog and unauthenticated HTTP refusal checks PASS. Plan 023 stays **Partially Implemented**.

## STAGE REPORT (A-AUD-1, summary verbatim)

- **§8 Criterion 1 (No non-super-admin token reaches any super-admin surface) → PASS.**
  `tests/admin/super-authz.test.ts`: 22 route files, 31 handlers, all refused `403` for owner, admin, and staff; `aal1` and unreadable-assurance tokens refused `403 assurance_required`; 7/7 tests passed.
- **§8 Criterion 2 (Suspended centre cannot log in, sync, or write; queued ops kept) → PASS (local).**
  `CLT_TEST_DB_NAME=clt_test_aud185 pnpm test`: `tests/db/super_admin_suspension.test.ts` 8/8 passed (incl. retained-operation case); full root suite 36 passed / 1 skipped (407 passed / 10 skipped, bootstrap opt-in), exit 0.
- **§8 Criterion 3 (No Super Admin ledger write bypasses the chain) → PASS.**
  `grep -rc "rpc_supersede_entry\|rpc_push_sync_op" apps/web/src/routes/api/v1/admin/super/ledger --include=+server.ts`: `void/+server.ts:2`, `supersede/+server.ts:2`, all other files `0`. Both read `entries` only with `SELECT` and call the named RPCs under the month advisory lock.
- **§8 Criterion 4 (`CLT-D-037` open, literal "step 14 entry only") → FAIL on literal wording.**
  `grep -n "DECISION PENDING" docs/plans/023_super_admin_panel.md` returns 11 lines: `236, 306, 335, 365, 367, 392, 393, 394, 396, 397, 433` (step 14 plus §6.8, §8's own command, §11 heading/list, and changelog history). `CLT-D-037` remains open with default `silent`.
- **§8 Criterion 5 (Typecheck and suites green) → PASS.**
  `pnpm typecheck` exit 0 (`0 errors and 0 warnings`); root `pnpm test` exit 0 (407 passed, 10 skipped).
- **§8 Criterion 6 (No retention claim before archive works) → PASS (panel sources).**
  `pnpm exec tsx scripts/ops/backup-verify.ts --self-test` exit 0 (`backup self-test: ok`). No `7 year` / `seven year` match in panel source roots.
- **§7 test files → PASS.**
  `super-capabilities` (6), `impact-preview` (13), `audit-visibility` (14), `pull-attribution` (`tests/api` 3, `tests/db` 2), `super-overrides` (30), `super-authz` (7), `super_admin_suspension` (8).
- **Hosted production read-only checks (no sign-in, no token minting, no writes):**
  - Migrations: all 7 plan migrations (`20261029000008`, `0009`, `20261114000008`, `0009`, `20261116000010`, `0011`, `0012`) present among 29 applied.
  - Privileges: `approve_settlement_overpayment`, `maintenance_purge_entries`, `publish_rate_profile`, `reopen_month`, `review_entry_reconciliation_exception` are all `anon=f`, `authenticated=f`, `service_role=t`.
  - Centre write-guard triggers (`trg_<table>_center_writable`): 20 guarded tables (all 15 required tables from migration `20261114000009` plus 5 newer tables: `communication_log`, `expense_entries`, `expense_heads`, `fee_dues`, `message_templates`).
  - Live HTTP unauthenticated probes on `https://payment-ledger-track.vercel.app`: all 31 handlers across 22 super-admin route files returned `401`; `/api/v1/health` returned `200`.
- **Not proven on hosted production (prohibited under Scope C):**
  - `aal1` seat token `403 assurance_required` live.
  - Suspend/archive/reactivate end-to-end and suspended login/sync refusal live.
  - Override refusal paths with a seat token live.
  - Purge on a real production entry.
  - Live `403` for real owner/admin/staff tokens.
  - Production backup archive/restore drill.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-23)

Reproduced locally on `6f139c1`:
- `grep -n "DECISION PENDING" docs/plans/023_super_admin_panel.md` → exact same 11 lines (`236, 306, 335, 365, 367, 392, 393, 394, 396, 397, 433`).
- `grep -rc "rpc_supersede_entry\|rpc_push_sync_op" apps/web/src/routes/api/v1/admin/super/ledger --include=+server.ts` → `void/+server.ts:2`, `supersede/+server.ts:2`, all other 7 files `0`.
- `find apps/web/src/routes/api/v1/admin/super -name "+server.ts" | wc -l` → `22`.
- `grep -rEn "7[- ]?year|seven[- ]year"` across `lib/server`, `api/v1/admin/super`, `(app)/admin/super`, `lib/ui` → `no matches`.
- `pnpm exec tsx scripts/ops/backup-verify.ts --self-test` → `backup self-test: ok` (exit 0).
- Hosted-DB and live-HTTP outputs accepted as consistent read-only evidence (no hosted credentials held here).

## Status decision

Plan `023` (`docs/plans/000_TOC.md`) remains **`Partially Implemented`**: step 16 is still unbuilt/deferred, §8 criterion 4 fails its literal grep wording, and hosted live-token/write refusal paths remain unverified.
