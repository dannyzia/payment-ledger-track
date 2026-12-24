=== TASK BRIEF ===
TASK ID:         CLT-T-189r2
TITLE:           Fix migration_redefinitions guard visibility on PR #56
ASSIGNED TO:     A-IMP-1 (Implementer)
PRIORITY:        P0
DEPENDS ON:      CLT-T-191
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: docs/orchestration/reports/CLT-T-191.md, PR #56 (`task/CLT-T-189-dual-mode-db`, head `4cdd036`)
OS / SHELL:      Linux / bash

You are A-IMP-1, role Implementer. Read AGENTS.md first. ENGLISH ONLY (`CLT-D-060`).
Work in a clean worktree on existing branch `task/CLT-T-189-dual-mode-db` (`4cdd036`).
Touch ONLY the file listed in SCOPE. No secrets (Hard Rule 8).

OBJECTIVE
Resolve the single Major finding from `CLT-T-191`: update
`tests/db/migration_redefinitions.test.ts` so it sees `public.`-qualified function
definitions and explicitly tracks `20261223000028_dual_mode_rates.sql` as the owning
migration for the redefined RPCs.

SCOPE (the ONLY file you may modify)
- `tests/db/migration_redefinitions.test.ts` — modify

REQUIREMENTS
R1. Update `definitions()` regex to match optional `public.` schema qualification
    (e.g. `create or replace function (?:public\.)?<name>\(`).
R2. Update `PUSH_RPC_OWNER` / `PUSH_RPC_DEFINITIONS` and any `REISSUED` owner entries
    to record `20261223000028_dual_mode_rates.sql` as the surviving owner where it
    redefines functions.
R3. Commit (`test(db): track dual-mode migration in redefinition guard`,
    `Task: CLT-T-189r2`) and push to `origin/task/CLT-T-189-dual-mode-db`.

VERIFICATION
1. `git worktree add /tmp/clt-189r2-wt task/CLT-T-189-dual-mode-db && cd /tmp/clt-189r2-wt && pnpm install --frozen-lockfile`
2. Apply R1–R2.
3. `CLT_TEST_DB_NAME=clt_test_189r2 pnpm exec vitest run tests/db/migration_redefinitions.test.ts` — confirm all tests pass against the real `20261223000028` bodies.
4. `git push origin task/CLT-T-189-dual-mode-db` and remove `/tmp/clt-189r2-wt`.

REPORT FORMAT: standard TASK REPORT.
=== END BRIEF ===
