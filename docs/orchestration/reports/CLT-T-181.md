# CLT-T-181 — Migrate, merge PR #52, and verify the seat commission flow live

- Date: 2026-12-22
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-181.md` (archived as sent)
- Result: migrate + merge + deploy PASS; Demo seat click-through BLOCKED (by design), production read-only PASS

## STAGE REPORT (A-OPS-1, condensed verbatim)

- STEP 1 Pre-merge — PASS. PR #52 head `65eca8978351f8462fa62ff3c908436996c0b07b`, CI run 51038729569 SUCCESS.
- STEP 2 Migration — PASS. Both hosted projects had exactly ONE pending migration (`20261222000027_platform_commission_draft.sql`; both ended at `20261218000026`). Applied to Demo and Prod (exit 0, version recorded, `NOTIFY pgrst 'reload schema'`). Verified on both: `rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date)`, `prosecdef = t`, `proconfig = {"search_path=public, pg_temp"}`, privileges `anon=f | authenticated=f | service_role=t`. No data rows written; `rate_profile.platform_commission` audit rows = 0 on both. Demo rate_profiles unchanged (3 rows: v1/v2 published, v3 draft); Prod 5 rows unchanged.
- STEP 3 Merge + deploy — PASS. Squash-merged to `main` at `95cc8b2200b72ddb244722406eb954bac4df3b10` (`Task: CLT-T-180`, `Rules: 1, 5, 7, 9, 11`); branch deleted; CI run 51045205464 SUCCESS; Vercel commit statuses SUCCESS on both projects (Prod `F9oHLYNkhUJkUzY1VVYAWMyiWdmV`, Demo `B8D4QP9kvZDWFdCwctQyj4aGd1AB`; READY taken from commit statuses — no Vercel CLI login available). Health 200 on both; `/admin/super/rates` loads 200; screen markers (`commission-bp-input` / `seatRates` / `rates/publish`) present in Prod `nodes/20.CI3tCFfW.js` and Demo `nodes/20.Zio4V4Lk.js`.
- STEP 4 Demo seat click-through — BLOCKED at 4a, STOPPED as instructed, nothing bypassed. Demo has only one centre (`DEMO`, no MHK) and its only `super_admin` is `demo-runner@cosmoledger.demo` with 0 MFA factors and an unheld random password — by design per `docs/runbooks/DEMO_ENVIRONMENT.md` §7. No draft, no publish, no centre-panel check, no audit row; Demo state unchanged.
- STEP 5 Production — PASS (verification only): function exists and is service_role-only; deployed route loads 200; unauthenticated `/api/v1/admin/super/rates` returns 401; bundle marker present; NO draft/save/publish; production audit rows for the new event = 0.
- Hygiene: no source edits; `.env.local`/`.env.production` hashes unchanged; temp files removed.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-22)

- `gh pr view 52` → MERGED, mergeCommit `95cc8b2…`; `git ls-remote` → `main` at `95cc8b2…`, branch absent.
- `gh run view 51045205464` → completed/success on `95cc8b2…` (settles the report's run-number typo; `…5464` is the real run).
- Direct fetch: screen markers present in both deployed Demo and Prod `nodes/20.*.js` bundles.
- Hosted-DB claims (migration version rows, `prosecdef`/`proconfig`, privilege flags, audit=0 on both projects) accepted on the executor's mutually consistent outputs — the orchestrator holds no hosted-DB credentials to reproduce them (Rule 8).

## Disposition of the blocked step

The public Demo cannot host a seat login without violating its own design: `DEMO_ENVIRONMENT.md` §7 keeps the runner account unloginable, and any published seat credential would defeat `requireAssurance(aal2)`. The click-through's purpose is UI/flow verification, which is environment-independent. Decision (orchestrator, per CLT-D-035/049): the seat click-through runs on the LOCAL dev stack (bootstrap seat, MHK centre, 2FA enrollable) under `CLT-T-182`; the Demo seat click-through is waived permanently; staging (`cdesmsdogwlvsyhfcabt`) remains the hosted fallback if local verification fails. No 2FA bypass anywhere.

Verdict: CLT-T-181 DONE with the click-through re-queued as CLT-T-182.
