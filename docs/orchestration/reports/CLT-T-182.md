# CLT-T-182 — Seat commission click-through on the local dev stack

- Date: 2026-12-22
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-182.md` (archived as sent)
- Result: environment + seat + aal2 + baseline PASS; **draft save FAILED — Blocker defect in the CLT-T-180 screen**; steps 3c–5 not run, stopped as directed

## STAGE REPORT (A-OPS-1, condensed verbatim)

- STEP 1 Local stack — PASS. `pnpm db:reset` exit 0 (all 27 migrations incl. `20261222000027`); bootstrap `Centres: MHK, RMP`; dev on port 5180 (5173 held by an unrelated app), health 200. Two local-only env deviations, both necessary: `.env.local` points at the hosted **staging** project, so every command ran with shell overrides to `127.0.0.1:54321/54322`; `.env.local` sets `BOOTSTRAP_CENTER_CODE=STG`, which was emptied for the bootstrap run to get the MHK/RMP fixtures.
- STEP 2 Seat sign-in + 2FA — PASS. Redirect to `/admin/super/security?from=/login` (aal2 as designed); TOTP computed locally, enrolment verified, recovery codes issued. Screenshots 01–03.
- STEP 3a Baseline — PASS. MHK v1 published at **4200 bp** (not the 4000 the brief expected — the fixture seeds 4200), base `gross`, effective 2026-01-01; five heads at 4200, zero amounts. Screenshot 04.
- STEP 3b Save draft — **FAILED (Blocker)**. Commission 4300 + ADMISSION 4450 entered; clicking `Save draft` sent NO request; `PAGEERROR value.trim is not a function`; no `POST /api/v1/admin/super/rates` in the server log; no draft row in the DB. Root cause read from `(app)/admin/super/rates/+page.svelte`: `parseBp(value: string)` calls `value.trim()`, but `commissionBp` and `headBp[...]` are bound with `bind:value` to `<input type="number">` (Svelte coerces to `number`), and the template also calls `pctText(parseBp(commissionBp))` on render — the screen cannot save a draft at all. Diagnostic log + screenshot 09. Publish, centre-owner view, audit row: NOT RUN (blocked).
- STEP 5 partial — 0 `rate_profile.platform_commission` audit rows; MHK/RMP unchanged (`v1 4200 gross 2026-01-01`).
- Hygiene: temp scripts/env-override/TOTP secret deleted; stack left up with evidence in `docs/orchestration/evidence/CLT-T-182/`. No 2FA bypass, no hosted write, no source edit.
- Notes: (a) the fixture path creates centres and fee heads but no owner accounts — the executor created the MHK owner locally (GoTrue user + `profiles` row, role `owner`); `admin_invite_user` refuses a platform seat as actor, so the invite path was unavailable to the seat; (b) the seat's local TOTP factor was deleted twice to force clean re-enrolments; aal2 stayed enforced on every call.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-22)

- Read the merged screen source at `origin/main`: `parseBp(value: string)` at line 133; `type="number"` + `bind:value={commissionBp}` (lines 271/278) and `bind:value={headBp[...]}` (lines 342/348); `parseBp` used on both the save path (143, 151) and the render path (282). The defect is exactly as reported — every typable value throws.
- Evidence artifacts confirmed on disk in `docs/orchestration/evidence/CLT-T-182/` (screenshots 01–04, 09, `diagnostic.log`).

## Disposition

- Blocker finding against CLT-T-180's screen: the API/DB suites covered routes and SQL, but nothing exercised the rendered component — the exact gap the implementer honestly flagged. Defect loop opens **CLT-T-183** (fix + a component test that fails on the old code).
- CLT-T-182 is closed as BLOCKED (environment, seat, aal2, baseline verified; the acceptance flow itself unmet through no fault of the executor). The click-through re-runs after CLT-T-183 merges (CLT-T-184).
- Observations recorded, no task: fixture centres ship without owner accounts (dev owners come from the `scripts/e2e` fixture scripts); `.env.local` currently points at hosted staging — dangerous for future local runs; recommend the ops runbook gain a "local-mode override" note.

Verdict: CLT-T-182 BLOCKED (defect external to the executor); CLT-T-183 issued.
