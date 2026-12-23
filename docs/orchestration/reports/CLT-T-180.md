# CLT-T-180 — Platform-seat commission control (franchisor-set)

- Date: 2026-12-22
- Executor: A-IMP-1 (Implementer), branch `task/CLT-T-180`, commits `a261bb1` (db) + `65eca89` (web)
- Brief: `docs/orchestration/briefs/CLT-T-180.md` (archived as sent)
- PR: https://github.com/dannyzia/payment-ledger-track/pull/52 (opened by the orchestrator after verification)

## Findings (A-IMP-1, accepted — re-checked by the orchestrator)

- `rpc_clone_center_rates` (20261120000013, redefined 20261214000017) copies one centre's published profile onto a *different* centre and publishes at once, copying the source commission — cannot set commission.
- `create_or_update_draft_rate_profile` resolves the actor through `profiles.center_id = p_center_id`, which the platform seat (`center_id` NULL) can never satisfy — the seat cannot create a draft.
- `publish_rate_profile` already admits an active `super_admin` and refuses backdating (Asia/Dhaka) and incomplete drafts.
- No seat UI for rates existed (only the design-system `variant="commission"` strings).

## Implementation (10 files)

- Migration `20261222000027_platform_commission_draft.sql`: `rpc_create_center_commission_draft` — SECURITY DEFINER, `search_path = public, pg_temp`, `service_role` only; actor must be active `super_admin`; bps 0..10000 and base enum validated; backdated `effective_from` refused (Asia/Dhaka); advisory lock class 1003 on the target centre only; reuses the centre's open draft or appends a new draft cloned from its own latest published profile (method rates per active method; per-head rows via `on conflict (rate_profile_id, fee_head_id) do update` because the insert trigger pre-seeds rows); optional per-head commission overrides validated per head; audit `rate_profile.platform_commission` in-transaction; never updates a published row. Grants revoked from `public`/`anon`/`authenticated`, granted to `service_role`.
- Routes `GET/POST /api/v1/admin/super/rates`, `POST /api/v1/admin/super/rates/publish`: `requireRole(['super_admin'])` + `requireAssurance('aal2')` + `requireCapability('center.edit')` on all three handlers; Zod integer bps on client and server; publish reuses `publish_rate_profile`.
- Screen `(app)/admin/super/rates/+page.svelte` (CouponHead/Card/Button/Chip, `messages.seatRates` en+bn); nav links in `Sidebar.svelte` and `FloatingMenu.svelte` under `center.edit`; gates declared in `tests/admin/gate-parity.test.ts`.
- Tests: `tests/db/platform_commission.test.ts` (8), `apps/web/tests/api/platform-commission.test.ts` (16).

## Executor runs (claimed)

Web targeted 93 passed; DB tests 8 passed against throwaway `clt_test`; root `pnpm test` exit 0 (407 passed / 10 skipped) after dropping a polluted `clt_test`; web suite 931/931; typecheck 0; svelte-check 0/0; eslint + prettier clean; `pnpm build` exit 0. Honestly flagged: screen never opened in a browser; migration not applied to any hosted database.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-22)

- Delta re-checked: 10 files, exactly the SCOPE set, two commits on `40ad966`.
- Migration read line by line: actor guard requires `center_id is null` + active + `super_admin`; bps/base/backdate guards; lock 1003 with centre key only; draft cloned from the centre's OWN published profile; published rows never updated; audit in-transaction; grants correct (Rule 7, Hard Rule 5).
- Route guards confirmed by reading all three handlers (role + aal2 + capability + Zod, Rule 9, Rule 11).
- Clean worktree of `65eca89`: first root-suite run showed 6 file failures — diagnosed as verification-environment state, not the branch: (a) missing generated `apps/web/.svelte-kit/tsconfig.json` (4 suites failed to load), (b) leftover state in the shared throwaway `clt_test` (`409 franchisor_account_exists` and cascade `invalid input syntax for type uuid: ""`) — the exact pollution the implementer documented clearing. After `DROP DATABASE clt_test` (sanctioned throwaway, CLT-D-026) + `svelte-kit sync`, the root suite reproduced the implementer's numbers exactly: **36 files / 407 tests passed, 10 skipped**, including the new DB tests 8/8 (which had passed even in the dirty first run).
- Web suite re-run: **931/931**. `pnpm typecheck` exit 0 with svelte-check 0/0. ESLint clean on all changed web files.

Verdict: implementation verified; PR #52 open. Outstanding for CLT-T-181: apply migration `20261222000027` to Demo and Prod, merge, and live-verify the seat click-through (draft → publish → audit row) on Demo; no commission writes to production centres.
