=== TASK BRIEF ===
TASK ID:         CLT-T-196
TITLE:           Apply migrations 28–29 to Demo & Prod and verify CLT-D-062 live
ASSIGNED TO:     A-OPS-1 (DevOps)
PRIORITY:        P0
DEPENDS ON:      CLT-T-195 (PASS)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, Hard Rule 19 (`CLT-D-055`), CLT-D-062
OS / SHELL:      Linux / bash

You are A-OPS-1, role DevOps. Read AGENTS.md first. ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8). Authority: `CLT-D-055` (autonomous release with
recorded evidence chain).

CONTEXT
All three stages of `CLT-D-062` (dual-mode percent or fixed BDT rates for Commission,
VAT, and Payment Method Charge, center-owned) are merged on `main` at `f80ea03`
(CI run `51502521669` green; audit `CLT-T-194` PASS; local browser click-through
`CLT-T-195` 30/30 PASS). Migrations `20261223000028_dual_mode_rates.sql` and
`20261223000029_platform_commission_dual_mode.sql` have NOT been applied to hosted
Demo (`evdcovnjzzbjbszqlngn`) or Production (`tobobydowcglgmpsrxui`).

OBJECTIVE
Apply migrations `20261223000028` and `20261223000029` to Demo and then Production,
verify privileges and Vercel deployments on `f80ea03`, and verify `/admin/rates` live.

SCOPE
1. Confirm fresh Production backup run is `success` (`gh run list --workflow=daily-backup.yml --limit 1`).
2. Check remote migration history on BOTH Demo and Production; apply ONLY
   `20261223000028_dual_mode_rates.sql` and `20261223000029_platform_commission_dual_mode.sql`
   (STOP if any other migration is pending).
3. Verify on BOTH Demo and Production (catalog queries only):
   - Both migration versions recorded.
   - New columns (`commission_mode`, `commission_poisha`, `charge_mode`, `charge_poisha`,
     `charges_borne_by` on `method_rates`) exist.
   - All redefined functions are `SECURITY DEFINER`, `search_path = public, pg_temp`,
     and `service_role`-only (`anon=f`, `authenticated=f`).
   - Zero historical entry row deltas (counts & sums identical before/after).
4. Confirm Vercel Prod & Demo deployments are `READY` / `SUCCESS` on `f80ea03`, and
   both `/api/v1/health` endpoints return `200`.
5. Live Demo check (demo-owner session, read-only): open `/admin/rates` and confirm
   no "Platform-Set / Read-Only" copy, no raw basis-points inputs, and dual Amount/Rate
   inputs render cleanly for Commission, VAT, and Method Charge. NO writes on Production.
6. Archive report at `docs/orchestration/reports/CLT-T-196.md`.

REPORT FORMAT: standard TASK REPORT.
=== END BRIEF ===
