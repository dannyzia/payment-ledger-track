=== TASK BRIEF ===
TASK ID:         CLT-T-191
TITLE:           Zero-Trust audit of PR #56 (CLT-T-189 dual-mode DB migration)
ASSIGNED TO:     A-AUD-1 (Auditor)
PRIORITY:        P0
DEPENDS ON:      CLT-T-189
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, docs/orchestration/DECISIONS.md (CLT-D-062), PR #56 (`4cdd036`)
OS / SHELL:      Linux / bash

You are A-AUD-1, role Auditor. You did NOT write PR #56. Read-only audit: do NOT edit
any files. Zero-trust: re-run checks yourself on a clean worktree of
`origin/task/CLT-T-189-dual-mode-db` (`4cdd036`). ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8).

OBJECTIVE
Audit PR #56 (`supabase/migrations/20261223000028_dual_mode_rates.sql` and
`tests/db/dual_mode_rates.test.ts`) and return `VERDICT: PASS | FAIL` with findings
classified Blocker / Major / Minor.

CHECKS
1. Schema & constraints: verify `rate_profiles`, `fee_head_rates`, and `method_rates`
   dual-mode columns, defaults (`percent`, `0`), mutual-exclusivity CHECKs, and
   `method_rates.charges_borne_by` one-time backfill (zero entry mutations).
2. Security & lock hierarchy: confirm all 7 RPCs + trigger function have
   `SECURITY DEFINER`, `set search_path = public, pg_temp`, `revoke all` from
   `public`/`anon`/`authenticated`, `grant execute` to `service_role` only, preserve
   lock ordering (AGENTS.md §4), and write `audit_log` in-transaction.
3. Deviations reported by `A-IMP-1`:
   - `expense_entries.chk_expense_charge_math` change (confirm safe for percent rows).
   - `fn_rate_profiles_seed_fee_head_rates()` update.
   - Schema-qualified `public.<name>` redefinitions (flag whether this masks a
     `migration_redefinitions.test.ts` allowlist update that should be done explicitly).
   - Local dev DB (`127.0.0.1:54322`): read-only check that none of the reverted
     columns/constraints (`commission_mode`, `charge_mode`, `vat_poisha` on
     `rate_profiles`) remain on the dev DB.
4. Re-run `CLT_TEST_DB_NAME=clt_test_aud191 pnpm test` in the clean worktree (after
   `pnpm --filter @clt/web exec svelte-kit sync`); paste exact summary.
5. Remove `/tmp/clt-aud191-wt` when done.

REPORT FORMAT: standard TASK REPORT with `VERDICT: PASS | FAIL` and findings by severity (Blocker / Major / Minor).
=== END BRIEF ===
