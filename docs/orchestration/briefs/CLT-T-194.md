=== TASK BRIEF ===
TASK ID:         CLT-T-194
TITLE:           Zero-Trust audit of PR #57 (CLT-T-193 dual-mode web + migration 29)
ASSIGNED TO:     A-AUD-1 (Auditor)
PRIORITY:        P0
DEPENDS ON:      CLT-T-193
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, docs/orchestration/DECISIONS.md (CLT-D-062), PR #57 (`e10f314`)
OS / SHELL:      Linux / bash

You are A-AUD-1, role Auditor. You did NOT write PR #57. Read-only audit: do NOT edit
any files. Zero-trust: re-run checks yourself on a clean worktree of
`origin/task/CLT-T-193-dual-mode-web` (`e10f314`). ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8).

OBJECTIVE
Audit PR #57 (`e10f314`, 29 files, Stage 3 of `CLT-D-062` plus migration
`20261223000029_platform_commission_dual_mode.sql`) and return `VERDICT: PASS | FAIL`
with findings classified Blocker / Major / Minor.

CHECKS
1. Center commission control & mutual exclusivity:
   - `POST /api/v1/admin/rates/draft` allows `admin`/`owner` to edit commission,
     enforces mutual exclusivity via Zod on VAT, commission, and method charge,
     and persists per-method `charges_borne_by`.
   - Zero floats in money/rate parsing or calculations (Hard Rule 2).
2. `resolveFeeSnapshot()` fix:
   - Confirm `grossPoisha = amount_poisha + vat_poisha` in fixed/manual VAT mode.
3. Migration `20261223000029_platform_commission_dual_mode.sql`:
   - `SECURITY DEFINER`, `set search_path = public, pg_temp`, `service_role`-only EXECUTE,
     lock hierarchy preserved, in-transaction `audit_log` write, backward-compatible
     6-arg legacy calls.
4. No remaining "Platform-Set / Read-Only" commission wording or raw basis-points inputs
   on `/admin/rates` or `/admin/super/rates`, and `dp-ledger-guide.html` updated.
5. Re-run in clean worktree `/tmp/clt-aud194-wt`:
   - `pnpm --filter @clt/web exec svelte-kit sync && pnpm typecheck`
   - `pnpm --filter @clt/web exec vitest run --no-file-parallelism`
   - `CLT_TEST_DB_NAME=clt_test_aud194 pnpm test`
   Paste exact summaries, then remove `/tmp/clt-aud194-wt`.

REPORT FORMAT: standard TASK REPORT with `VERDICT: PASS | FAIL` and findings by severity (Blocker / Major / Minor).
=== END BRIEF ===
