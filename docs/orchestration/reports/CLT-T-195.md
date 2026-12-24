# CLT-T-195 — Squash-merge PR #57 and run local dual-mode rates click-through

- Date: 2026-12-24
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-195.md`
- Result: **DONE — ALL PASS**

## TASK REPORT

- **STEP 1 Pre-merge — PASS.** PR #57 (`task/CLT-T-193-dual-mode-web`, head `e10f314`)
  CI green: `Lint, Typecheck, and Test` SUCCESS (run 51497062661), both Vercel previews
  SUCCESS, `mergeStateStatus CLEAN`.
- **STEP 2 Merge — PASS.** Squash-merged with branch delete. New `main`:
  `f80ea035a0a2c07e2c5af57dfdde333155747dd0`
  (`feat(web): dual-mode rate API, sync, and UI (CLT-T-193)`, body `Task: CLT-T-193`).
- **STEP 3 CI on main — PASS.** Run `51502521669` completed **success** on `f80ea03`.
  Local `main` fast-forwarded `bf551dc..f80ea03`.
- **STEP 4 Local stack — PASS.** Clean worktree `/tmp/clt-195-wt` at `f80ea03`,
  `pnpm install --frozen-lockfile`. Local overrides only (`127.0.0.1:54321/54322`,
  `BOOTSTRAP_CENTER_CODE` empty). `pnpm db:reset` exit 0 (29 migrations including 28 and 29);
  `pnpm db:bootstrap` → `Centres: MHK, RMP`; MHK owner recreated locally; dev server on
  `127.0.0.1:5181` (5173 busy), health 200. Local fixture prep only: set MHK
  `franchise_code` `MHKX1` and created one student via `POST /api/v1/students` so fee mode
  had a student to select.
- **STEP 5 Real-browser click-through as MHK owner — PASS (30/30 checks).**
  - No "Platform-Set / Read-Only" copy; no "basis point" copy; no raw basis-point inputs.
  - ADMISSION VAT: `%` 5 cleared by fixed BDT `100`. ADMISSION Commission: amount cleared
    by `%` 40. ADMISSION base `1000` → row Gross `৳1,100.00`, commission `৳440.00`.
  - bKash fixed BDT charge `20` cleared its `%` (was `1.15`); bearer switched to `customer`.
  - Save Draft POST 200; Publish POST 200 → `Version 2 (Effective: 2026-12-24)`.
  - Reload: all modes and the bKash bearer persisted (base `৳1,000.00`, VAT amount `৳100.00`
    + `%` empty, commission `40` + amount `0.00`, bKash `৳20.00` + `%` empty, `Customer borne`).
  - `/entries/new` for Admission Fee with bKash: Gross = Base + VAT = `1100.00`; breakdown
    Gross `৳1,100.00`, VAT `-৳100.00`, Commission (40.00%) `-৳440.00`,
    bKash (fixed ৳20.00) `৳20.00` customer-paid, Net `৳560.00`.
  - No `PAGEERROR` or console error. DB shows v2 published with ADMISSION 100000/10000/4000
    and bKash fixed 2000 customer, plus `rate_profile.create` and `rate_profile.publish`
    audit rows.
- **STEP 6 Cleanup — PASS.** `/tmp/clt-195-wt` removed, dev server stopped, temp files
  removed. No source edit, no hosted Demo or Prod write.

## Evidence

`docs/orchestration/evidence/CLT-T-195/` — `EVIDENCE.md`, `run.log`, `clickthrough.log`,
`db-state.txt`, `dev-server.log`, screenshots `01`–`06`.

## Note

Commission on the entry screen was 440.00 because the published profile's
`commission_base` is `gross` (unchanged from v1): 40% of 1,100.00. No change to that
setting was requested or made.
