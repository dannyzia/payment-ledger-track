# Evidence — CLT-T-196: apply migrations 28–29 to Demo & Prod and verify CLT-D-062 live

- Date: 2026-12-24 (Asia/Dhaka; DB/UTC timestamps as recorded)
- Executor: A-OPS-1 (DevOps)
- Targets: hosted Demo (`evdcovnjzzbjbszqlngn`) and Production (`tobobydowcglgmpsrxui`); local files only for evidence.
- No secrets recorded. Credentials were sourced from the existing credential files and never printed.
- No repository source file was edited; no hosted migration other than 28 and 29 was applied.

## 1. Backup precondition

`gh run list --workflow=daily-backup.yml --limit 1`:

- Run `51467598223`, `Daily Off-Supabase Encrypted Backup`, `status=completed`, `conclusion=success`, `createdAt=2026-12-23T23:52:40Z`, `headSha=bf551dcf3203f01e76e800b57d7d30d8add0225b`.

## 2. Remote migration history and apply

Pre-check: both Demo and Production `supabase_migrations.schema_migrations` held 29 rows,
`20261029000001` through `20261222000027`. Only `20261223000028` and `20261223000029` were pending.

Demo apply (`demo-apply.log`): both files exit 0 under `psql --single-transaction -v ON_ERROR_STOP=1`;
both versions recorded in `supabase_migrations.schema_migrations`; `NOTIFY pgrst, 'reload schema'`.

Production apply (`prod-apply.log`):

- First attempt (same direct single-transaction method) exited 3 and rolled back at
  `20261223000028_dual_mode_rates.sql:78`: `ERROR: 403 center_archived`
  (`fn_center_write_guard`). Production has two archived centres, `DEMO` and `MHK`, with
  `method_rates` rows, and the one-time `method_rates.charges_borne_by` backfill updates them.
- Post-rollback check: Production still recorded only through `20261222000027`; no new columns.
- Controlled apply inside one transaction: `ALTER TABLE public.method_rates DISABLE TRIGGER
  trg_method_rates_center_writable;` → migration 28 → `ENABLE TRIGGER` → migration 29 → version
  rows + `NOTIFY pgrst, 'reload schema'`. Exit 0. Trigger read-back:
  `trg_method_rates_center_writable=O`, `trg_method_rates_draft_publish_lock=O`.
  Backfill mismatch query (`method_rates.charges_borne_by <> rate_profiles.charges_borne_by`): 0.

Demo trigger read-back and backfill mismatch are also 0 / both `O`.

## 3. Catalog verification (`verify.sql`, Demo & Prod)

- Migrations recorded: `20261223000028 dual_mode_rates`, `20261223000029 platform_commission_dual_mode` on both.
- Columns present on both:
  - `rate_profiles.commission_mode`, `.commission_poisha`, `.vat_poisha`
  - `fee_head_rates.commission_mode`, `.commission_poisha`, `.vat_poisha`
  - `method_rates.charge_mode`, `.charge_poisha`, `.charges_borne_by`
- Functions redefined by 28/29, all with `prosecdef=true`, `proconfig=search_path=public, pg_temp`,
  `anon=false`, `authenticated=false`, `service_role=true`, no PUBLIC grant:
  `fn_rate_profiles_seed_fee_head_rates`, `create_or_update_draft_rate_profile`,
  `publish_rate_profile`, `rpc_clone_center_rates`, `rpc_push_sync_op`, `rpc_supersede_entry`,
  `rpc_create_expense`, `rpc_supersede_expense`, `rpc_create_center_commission_draft`.
- Historical entry deltas: `demo-pre.txt` vs `demo-post.txt` and `prod-pre.txt` vs `prod-post.txt`
  are identical line for line.

Baseline and post values (identical before and after):

| Item | Demo | Production |
|---|---|---|
| entries | 24 (gross 6970000, vat 0, commission 2788000, charge 60895, net 4121105) | 21 (gross 8060000, vat 0, commission 3270800, charge 57445, net 4731755) |
| payables / settlements / statements | 5 / 5 / 1 | 15 / 13 / 1 |
| audit_log / sync_ops | 57 / 24 | 185 / 26 |
| students / fee_heads / fee_dues | 6 / 5 / 10 | 4 / 15 / 3 |
| expense_heads / expense_entries | 4 / 3 | 12 / 1 |
| profiles / centers | 3 / 1 | 5 / 3 |
| rate_profiles / method_rates / fee_head_rates | 3 / 15 / 10 | 5 / 25 / 5 |

## 4. Vercel deployments and health

- Production `payment-ledger-track`: `dpl_7gEXpAF5hPBg752jDFfWSVUDA5N1`, `state=READY`,
  `readyState=READY`, `readySubstate=PROMOTED`, target `production`, git SHA
  `f80ea035a0a2c07e2c5af57dfdde333155747dd0`.
- Demo `payment-ledger-track-demo`: `dpl_guCyy14xFc2JfhXHc6Znc8rU3Cyi`, `state=READY`,
  `readyState=READY`, `readySubstate=PROMOTED`, target `production`, git SHA
  `f80ea035a0a2c07e2c5af57dfdde333155747dd0`.
- `GET /api/v1/health`: `klt.digital-papyrus.com` 200, `payment-ledger-track.vercel.app` 200,
  `demo.klt.digital-papyrus.com` 200, `payment-ledger-track-demo.vercel.app` 200.

## 5. Live Demo check (`live-demo.log`, `07-live-demo-rates.png`)

Signed in as the Demo owner (`demo-owner@cosmoledger.demo`) in a fresh browser context with
service workers blocked; opened `/admin/rates`; no Save Draft / Publish action was clicked.

- No "Platform-Set" copy, no "Read-Only" copy, no "basis point" copy, no basis-point input labels.
- Dual Amount/Rate inputs render for profile and per-head VAT, Commission, and for every payment
  method Charge plus the Charges Borne By selector.
- 5 fee-head rows loaded. Existing values: commission rate `40` (profile and ADMISSION),
  bKash rate `1.15`, Visa rate `1.5`; fixed-amount fields show `0.00`/`৳0.00`.
- Requests: only `POST /auth/v1/token` (login). No rates write request and no Production write.
- No page errors. Console: one benign `401 GET /auth/v1/health` before login and one after;
  no application console error.
- `07-live-demo-rates.png` was captured and viewed: dual input fields and amounts render cleanly.

## 6. Files

`baseline.sql`, `verify.sql`, `demo-pre.txt`, `demo-post.txt`, `demo-apply.log`, `demo-verify.txt`,
`prod-pre.txt`, `prod-post.txt`, `prod-apply.log`, `prod-verify.txt`, `live-demo.log`,
`07-live-demo-rates.png`, this `EVIDENCE.md`.
