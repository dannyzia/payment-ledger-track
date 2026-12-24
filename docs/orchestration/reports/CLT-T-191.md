# CLT-T-191 — Zero-Trust audit of PR #56 (CLT-T-189 dual-mode DB migration)

- Date: 2026-12-24
- Executor: A-AUD-1 (Auditor), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-191.md`
- Head audited: `4cdd036f3a78f2094168b99f8136b86616519159` (PR #56)
- **VERDICT: FAIL** (0 Blocker / 1 Major / 2 Minor)
- Major: `public.<name>` qualification on all 8 function redefinitions hides them from `tests/db/migration_redefinitions.test.ts`'s regex, so the guard inspects stale `20261214000017` bodies instead of the surviving `20261223000028` bodies.
- Minor 1: `chk_expense_charge_math` relaxes `charge_bp = 0` check (acceptable trade-off for fixed charges; table writes revoked, RPCs compute correctly).
- Minor 2: profile-level fixed VAT is not checked by sync backstop for free-text entries (`fee_head_id IS NULL`) — noted for Stage 3.
- Verified PASS: schema/constraints/backfill, `SECURITY DEFINER` + `search_path` + `service_role`-only EXECUTE on all 8 functions, lock ordering, in-transaction `audit_log` writes, local dev DB revert clean, `CLT_TEST_DB_NAME=clt_test_aud191 pnpm test` 39 passed / 1 skipped (`424 passed / 10 skipped`).
