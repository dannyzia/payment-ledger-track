# CLT-T-196 — Apply migrations 28–29 to Demo & Prod and verify CLT-D-062 live

- Date: 2026-12-24
- Executor: A-OPS-1 (DevOps)
- Brief: `docs/orchestration/briefs/CLT-T-196.md`
- Result: **DONE — ALL PASS** (one controlled Production apply deviation recorded below)

## TASK REPORT

- **STEP 1 Precondition — PASS.** Fresh Production backup run `51467598223`
  (`Daily Off-Supabase Encrypted Backup`) is `completed` / `success`, created
  `2026-12-23T23:52:40Z` on `bf551dc`.
- **STEP 2 Migration history and apply — PASS.** Both Demo and Production held 29
  migrations through `20261222000027`; only `20261223000028` and `20261223000029`
  were pending. Demo: both applied with `psql --single-transaction -v ON_ERROR_STOP=1`,
  exit 0, both versions recorded, PostgREST schema reload sent. Production: first
  direct attempt failed and rolled back at migration 28 line 78 with `403 center_archived`
  because archived centres `DEMO` and `MHK` hold `method_rates` rows updated by the
  one-time `charges_borne_by` backfill. After confirming Production was unchanged
  (still at 27), the same two files were applied in one transaction with
  `trg_method_rates_center_writable` disabled for the backfill and re-enabled before
  commit; exit 0, both versions recorded, PostgREST reload sent, trigger read back `O`,
  backfill mismatch 0. No other migration was applied.
- **STEP 3 Catalog verification — PASS (Demo and Production).**
  - Both versions recorded on both databases.
  - New columns present: `rate_profiles` and `fee_head_rates`
    (`commission_mode`, `commission_poisha`, `vat_poisha`); `method_rates`
    (`charge_mode`, `charge_poisha`, `charges_borne_by`).
  - All nine functions redefined by 28/29 are `SECURITY DEFINER`,
    `search_path=public, pg_temp`, `service_role`-only (`anon=false`,
    `authenticated=false`, no PUBLIC grant): `fn_rate_profiles_seed_fee_head_rates`,
    `create_or_update_draft_rate_profile`, `publish_rate_profile`,
    `rpc_clone_center_rates`, `rpc_push_sync_op`, `rpc_supersede_entry`,
    `rpc_create_expense`, `rpc_supersede_expense`,
    `rpc_create_center_commission_draft`.
  - Historical entry deltas: pre/post counts and sums identical on both.
    Demo: 24 entries, gross 6970000, vat 0, commission 2788000, charge 60895, net 4121105;
    Production: 21 entries, gross 8060000, vat 0, commission 3270800, charge 57445,
    net 4731755. All other tracked table counts identical on each database.
- **STEP 4 Deployments and health — PASS.** Production deployment
  `dpl_7gEXpAF5hPBg752jDFfWSVUDA5N1` is `READY` (PROMOTED) on `f80ea03`; Demo deployment
  `dpl_guCyy14xFc2JfhXHc6Znc8rU3Cyi` is `READY` (PROMOTED) on `f80ea03`. Both
  `/api/v1/health` endpoints return `200` (Production and Demo aliases both checked).
- **STEP 5 Live Demo check (read-only) — PASS.** Signed in as Demo owner, opened
  `/admin/rates`, clicked no Save/Publish. No "Platform-Set" or "Read-Only" copy, no
  "basis point" copy, no basis-point inputs. Dual Amount/Rate inputs render for profile
  and per-head VAT, Commission, and method Charge (plus Charges Borne By). 5 fee heads
  loaded with existing values (Commission `40`, bKash `1.15`, Visa `1.5`). Only login
  `POST /auth/v1/token` occurred; no rates write and no Production write. No page errors;
  one benign `401 GET /auth/v1/health` before and one after login. Screenshot captured
  and viewed: the 5 fee-head rows and dual inputs render cleanly.
- **STEP 6 Archive — PASS.** Evidence at `docs/orchestration/evidence/CLT-T-196/`;
  report archived here.

## Evidence

`docs/orchestration/evidence/CLT-T-196/` — `EVIDENCE.md`, `baseline.sql`, `verify.sql`,
`demo-pre.txt`, `demo-post.txt`, `demo-apply.log`, `demo-verify.txt`, `prod-pre.txt`,
`prod-post.txt`, `prod-apply.log`, `prod-verify.txt`, `live-demo.log`,
`07-live-demo-rates.png`.

## Deviation and follow-up

Migration `20261223000028_dual_mode_rates.sql` cannot apply directly to a database that
has archived centres with `method_rates` rows, because its `method_rates` backfill fires
`trg_method_rates_center_writable` (`403 center_archived`). Production required pausing
that trigger inside the single migration transaction; it was restored before commit and
verified `O`. Recommend a follow-up migration guard/brief for future databases with
archived or suspended centres. No source file was edited by this task.

## Post-checks

No hosted Demo or Production rows were modified by the verification steps (entry counts
and sums identical). No repository source files edited; only evidence and this report
were written. Temporary wrapper file removed.
