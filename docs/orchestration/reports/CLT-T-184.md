# CLT-T-184 — Merge PR #53 and re-run the seat commission click-through

- Date: 2026-12-23
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-184.md` (archived as sent)
- Result: ALL PASS — closes the loop opened by CLT-T-182; the CLT-T-180 seat commission control is verified end to end

## STAGE REPORT (A-OPS-1, condensed verbatim)

- STEP 1 Pre-merge — PASS. PR #53 head `8e3ab908…`, CI run 51129109243 pass, Vercel previews pass.
- STEP 2 Merge — PASS. Squash-merged to `main` at `6f139c10048569d9b39161e61b412fd3cf8dfd85` (`Task: CLT-T-183`, `Rules: 11`); branch deleted; CI run 51218282008 success; Prod `C7BzioX22XaNoC4d9tr44E7qtsch` and Demo `FzXVoPzXoECWTt6FSFFavq7oVXmH` Vercel statuses SUCCESS on that SHA.
- STEP 3 Click-through on the MERGED code (clean worktree `/tmp/clt_t184_main` at `6f139c1`, dev on 5180, local stack only via shell overrides; `db:reset` 27 migrations, bootstrap `Centres: MHK, RMP`, MHK owner recreated locally, health 200):
  - (c) Seat sign-in → mandatory 2FA; TOTP enrolled and verified with a computed RFC 6238 code; one `totp / verified / Super Admin` factor.
  - (d) Baseline `Version 1 | 42.00% | 2026-01-01`, input `4200`.
  - (e) 4300 + ADMISSION 4450 → `POST /api/v1/admin/super/rates` **200**, body `commissionBp 4300`, heads `[4450,4200,4200,4200,4200]`; card reads `Open draft: Version 2`; no `PAGEERROR`.
  - (f) Publish → `POST …/rates/publish` **200**; `Version 2 | 43.00% | Effective 2026-12-23`.
  - (g) Fresh context, MHK owner: Admin → Rates shows `Version 2`, `Commission 43% (Gross Total)` platform-set read-only; Base/VAT carried unchanged (both zero in the fixture); 0 nav links to the seat screen; direct `/admin/super/rates` renders the refusal card "Commission is set by the Platform Super-Admin." with no controls (in-screen refusal, URL not rewritten).
  - (h) Inputs at 1280 px and 393 px: `type=text`, `inputmode=numeric`, measured `160x44`, same look as the screen.
  - (i) Audit: exactly one `rate_profile.platform_commission` row — actor platform seat, centre MHK, target the draft, before `4200/gross`, after `4300/gross/2026-12-23`; per-head ADMISSION 4200→4450, others unchanged.
- STEP 4 Evidence in `docs/orchestration/evidence/CLT-T-184/` (`run.log`, `clickthrough.log`, `db-state.txt`, `EVIDENCE.md`, screenshots 01–10). No source edit, no hosted write, no 2FA bypass.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-23)

- `gh pr view 53` → MERGED at `6f139c1…`; `git ls-remote` → `main` at that SHA, branch absent; `gh run view 51218282008` → success on it.
- Local dev database queried directly: `rate_profile.platform_commission` count = **1**; `rate_profiles` shows MHK v1 published (4200, gross, 2026-01-01) and **v2 published (4300, gross, 2026-12-23)**; RMP untouched at v1. Matches the report exactly.
- Evidence directory confirmed on disk (10 screenshots + logs + `EVIDENCE.md`).
- Ops note assessed: the owner's direct visit to `/admin/super/rates` is refused in-screen (capability branch, refusal card, no controls) rather than by a route redirect. Accepted: no data exposed, API role-gated, §6.1 capability decision satisfied.

## Arc closure

CLT-T-180 (build) → CLT-T-181 (migrate/merge; Demo click-through waived by design) → CLT-T-182 (local click-through exposed the Blocker) → CLT-T-183 (fix + component test, red-to-green) → CLT-T-184 (click-through PASS). The platform seat can now set franchisor commission through the app end to end, with audit, immutability and centre-side read-only behaviour verified in a real browser.

Stale premises cleaned during next-task selection (no task needed): the "CLT-T-158 Center-ID input defect" does not exist on `main` — the screen renders an editable input when the code is unset and an immutable display when set, and the save path sends the typed value only while unset; the "STUB badge" from CLT-T-169 item 5 does not exist anywhere in `apps/web/src` on `main`.

Verdict: CLT-T-184 DONE. CLT-T-180/182/183/184 closed.
