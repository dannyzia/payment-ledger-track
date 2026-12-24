=== TASK BRIEF ===
TASK ID:         CLT-T-189
TITLE:           Add dual-mode rate schema, constraints, and RPC updates (Stage 2 of CLT-D-062)
ASSIGNED TO:     A-IMP-1 (Implementer)
PRIORITY:        P0
DEPENDS ON:      CLT-T-188 (conceptual; SQL migration has no TS file overlap)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, docs/orchestration/DECISIONS.md (CLT-D-062), supabase/migrations/
OS / SHELL:      Linux / bash

You are A-IMP-1, role Implementer, working on the project "dp Ledger Track" at /home/zia/Documents/My Projects/Cosmo_Ledger_Track.
1. Read AGENTS.md before anything else. Its hard rules override this brief.
2. Do exactly what this brief says. Touch only SCOPE files.
3. No floats in money/rate paths (Hard Rule 2). No secrets in output (Hard Rule 8).
4. Work in a clean git worktree branched from `origin/main` (`task/CLT-T-189-dual-mode-db`).
5. Run every step under VERIFICATION and paste real output. ENGLISH ONLY (`CLT-D-060`).

CONTEXT
Stage 2 of `CLT-D-062` (approved 2026-12-23): every center owns its own Commission,
VAT, and Payment Method Charge, each supporting EITHER a fixed BDT amount (`fixed`,
integer poisha) OR a percentage (`percent`, integer basis points), mutually exclusive.
Additionally, `method_rates` lacks per-method `charges_borne_by` (it currently lives only
on `rate_profiles`, so the UI dropdown never persisted). Existing rows MUST default to
`percent` with `*_poisha = 0` so zero historical entries change (Hard Rule 4).

OBJECTIVE
Add migration `supabase/migrations/20261223000028_dual_mode_rates.sql` implementing
dual-mode columns, mutual-exclusivity CHECK constraints, per-method `charges_borne_by`,
and updated RPCs (`create_or_update_draft_rate_profile`, `publish_rate_profile`,
`rpc_clone_center_rates`, `rpc_push_sync_op`, `rpc_supersede_entry`,
`rpc_create_expense`, `rpc_supersede_expense`), plus DB tests proving parity and refusals.

SCOPE (the ONLY files you may create or modify)
- `supabase/migrations/20261223000028_dual_mode_rates.sql` — create
- `tests/db/dual_mode_rates.test.ts` — create

OUT OF SCOPE
- Editing any existing migration file
- Editing `packages/calc/`, `packages/shared/`, `apps/web/`, or `docs/`
- Applying the migration to any hosted database (local throwaway DB only)
- Opening a PR or merging (push branch only)

REQUIREMENTS
R1. Schema additions (all backward-compatible defaults; zero historical row mutations):
    - `rate_profiles`: add `vat_poisha bigint not null default 0 check (vat_poisha >= 0)`,
      `commission_mode text not null default 'percent' check (commission_mode in ('percent', 'fixed'))`,
      `commission_poisha bigint not null default 0 check (commission_poisha >= 0)`.
      Add CHECK constraints enforcing mutual exclusivity:
      `(vat_mode = 'manual' and vat_bp = 0) or (vat_mode <> 'manual' and vat_poisha = 0)`
      `(commission_mode = 'percent' and commission_poisha = 0) or (commission_mode = 'fixed' and commission_bp = 0)`.
    - `fee_head_rates`: add `commission_mode text not null default 'percent' check (commission_mode in ('percent', 'fixed'))`,
      `commission_poisha bigint not null default 0 check (commission_poisha >= 0)`.
      Add CHECK constraints enforcing mutual exclusivity for VAT and commission (same rules as above).
    - `method_rates`: add `charge_mode text not null default 'percent' check (charge_mode in ('percent', 'fixed'))`,
      `charge_poisha bigint not null default 0 check (charge_poisha >= 0)`,
      `charges_borne_by text not null default 'business' check (charges_borne_by in ('business', 'customer'))`.
      Add CHECK constraint: `(charge_mode = 'percent' and charge_poisha = 0) or (charge_mode = 'fixed' and charge_bp = 0)`.
      Backfill `method_rates.charges_borne_by` from its parent `rate_profiles.charges_borne_by` once in this migration (no entry row touched).

R2. RPC updates (preserve lock hierarchy from AGENTS.md §4, `SECURITY DEFINER`, `search_path = public, pg_temp`, `service_role`-only EXECUTE, and in-transaction `audit_log` writes):
    - `create_or_update_draft_rate_profile`: accept optional `p_vat_poisha`, `p_commission_mode`, `p_commission_poisha`, and per-row `charge_mode`, `charge_poisha`, `charges_borne_by` in `p_method_rates`, and `commission_mode`, `commission_poisha` in `p_fee_head_rates` (with defaults preserving backward compatibility for older callers). Enforce mutual exclusivity and center ownership.
    - `publish_rate_profile`: preserve completeness/backdate/100%-guard checks; ensure fixed-mode rows pass without false positives.
    - `rpc_clone_center_rates`: copy the new dual-mode columns and per-method `charges_borne_by` when cloning a profile.
    - `rpc_push_sync_op` & `rpc_supersede_entry`: verify snapshot integrity and SQL arithmetic backstops for both `'percent'` and `'fixed'` modes on commission and method charge, reading `charges_borne_by` from `method_rates` (defaulting to `'business'`).
    - `rpc_create_expense` & `rpc_supersede_expense`: compute expense `charge_poisha` from `method_rates.charge_poisha` when `charge_mode = 'fixed'`, else existing `mul_bp` formula.

R3. Tests (`tests/db/dual_mode_rates.test.ts`):
    - Use `tests/db/helpers/test-db.ts` (never touch dev DB).
    - Verify default values on existing/cloned rows (`percent`, `poisha = 0`).
    - Verify mutual-exclusivity CHECK refusals on `rate_profiles`, `fee_head_rates`, `method_rates`.
    - Verify draft → publish with mixed fixed/percent commission, VAT, and method charges (including per-method `charges_borne_by` persistence).
    - Verify `rpc_push_sync_op` accepts valid fixed commission & fixed method charge (both business-borne and customer-borne) and rejects mismatched arithmetic (`calc_mismatch`).
    - Verify `rpc_create_expense` computes exact fixed charge when `charge_mode = 'fixed'`.

R4. Commit and push on `task/CLT-T-189-dual-mode-db` (`feat(db): ...`, `Task: CLT-T-189`, `Rules: 1, 2, 3, 4, 5, 7, 10`).

VERIFICATION
1. `git worktree add /tmp/clt-189-wt -b task/CLT-T-189-dual-mode-db origin/main && cd /tmp/clt-189-wt && pnpm install --frozen-lockfile`
2. Implement R1–R3.
3. `CLT_TEST_DB_NAME=clt_test_189 pnpm test` (redirect to log file and check exit code; confirm new `dual_mode_rates.test.ts` and all existing DB suites pass).
4. `git diff --stat origin/main...HEAD` and `git push -u origin task/CLT-T-189-dual-mode-db`.
5. `git worktree remove /tmp/clt-189-wt`.

REPORT FORMAT: standard TASK REPORT (TASK ID, AGENT ID, STATUS, SUMMARY, FILES CHANGED, COMMANDS RUN, ACCEPTANCE, DEVIATIONS, ASSUMPTIONS, OPEN ISSUES, QUESTIONS).
=== END BRIEF ===
