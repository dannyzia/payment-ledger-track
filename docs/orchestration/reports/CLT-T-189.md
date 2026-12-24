# CLT-T-189 — Dual-mode rate schema, constraints, and RPC updates (Stage 2 of CLT-D-062)

- Date: 2026-12-24
- Executor: A-IMP-1 (Implementer), branch `task/CLT-T-189-dual-mode-db`, commit `4cdd036`
- Brief: `docs/orchestration/briefs/CLT-T-189.md`
- Result: DONE — 2 SCOPE files (`+3231`), executor reported `CLT_TEST_DB_NAME=clt_test_189 pnpm test` 39 passed / 1 skipped (`424 passed / 10 skipped`), new `dual_mode_rates.test.ts` 5/5.
- Notable deviations to audit:
  1. Altered `expense_entries.chk_expense_charge_math` to accept fixed charges.
  2. Updated `fn_rate_profiles_seed_fee_head_rates()` to copy `commission_mode` / `commission_poisha`.
  3. Schema-qualified `public.<name>` on redefined functions so `migration_redefinitions.test.ts` allowlist kept matching the prior owner.
  4. Brief accidental `psql -f` DDL on local dev DB, reverted by executor in one transaction.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-24)

- Verified `4cdd036` contains exact 2 SCOPE files.
- Opened PR for CI; independent Zero-Trust audit (`A-AUD-1`) to follow before merging.
