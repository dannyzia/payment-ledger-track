# Evidence — CLT-T-195: squash-merge PR #57 and local dual-mode rates click-through

- Date: 2026-12-24 (Asia/Dhaka; local stack timestamps are UTC)
- Executor: A-OPS-1 (DevOps)
- Everything below ran against the **local** stack only: API `http://127.0.0.1:54321`,
  DB `postgresql://postgres:postgres@127.0.0.1:54322/postgres`, dev server
  `http://127.0.0.1:5181` (5173 was held by an unrelated app), served from a clean
  `git worktree` at `/tmp/clt-195-wt` checked out at `f80ea03`.
- No write touched hosted Demo or Prod. No source file was edited.

## 1. Merge

| Item | Value |
|---|---|
| PR | #57, head `e10f3143e9b73227040a48bb452a366687bf2a2c`, CI green on that head |
| Merge | squash, branch `task/CLT-T-193-dual-mode-web` deleted |
| New main | `f80ea035a0a2c07e2c5af57dfdde333155747dd0` — `feat(web): dual-mode rate API, sync, and UI (CLT-T-193)` |
| CI on main | run `51502521669` — completed **success** on `f80ea03` |
| Local main | fast-forwarded `bf551dc..f80ea03` |

## 2. Local stack

- `pnpm db:reset` exit 0 (all 29 migrations, including `20261223000028_dual_mode_rates.sql`
  and `20261223000029_platform_commission_dual_mode.sql`).
- `pnpm db:bootstrap` → `Bootstrap completed successfully. Centres: MHK, RMP`
  (`BOOTSTRAP_CENTER_CODE` empty, shell env overrides to `127.0.0.1` only).
- MHK owner recreated locally (`owner.mhk@cosmoledger.local`, role `owner`, active,
  center MHK) through the GoTrue admin API; the fixture path ships no owner accounts.
- Local fixture preparation (local DB only, not a source change): MHK `centers.franchise_code`
  set to `MHKX1` (the dev fixture ships NULL, and `admin_manage_student` refuses with
  `409 center_id_not_set` until it is set), then one student created via
  `POST /api/v1/students` (201, roll `MHKX1261224001`) so the entry form's fee mode has a
  student to select.
- Dev server health `GET /api/v1/health` → 200.

## 3. Click-through as MHK owner (`/admin/rates` → `/entries/new`)

`run.log` holds the console, request and response trace and all 30 assertions (30 passed,
0 failed). `clickthrough.log` holds the same summary.

| Step | Result |
|---|---|
| No "Platform-Set / Read-Only" copy | absent from `/admin/rates` body text |
| No raw basis-points copy or inputs | no "basis point" text; every input label is an amount or percentage |
| Baseline v1 | commission shown as percent `42`, not `4200` |
| ADMISSION VAT: enter `%` 5 then fixed BDT `100` | entering the amount cleared the `%` field (`""`) |
| ADMISSION Commission: enter BDT `50` then `%` 40 | entering the percent cleared the amount field (`""`) |
| ADMISSION base `1000` | row computed Gross `৳1,100.00`, commission `৳440.00` |
| bKash charge: fixed BDT `20` | cleared the rate `%` (was `1.15`); bearer switched to `customer` |
| Save Draft | `POST /api/v1/admin/rates/draft` → **200** |
| Publish | `POST /api/v1/admin/rates/publish` → **200**, card `Version 2 (Effective: 2026-12-24)` |
| Reload | v2 persisted: base `৳1,000.00`, VAT amount `৳100.00` with `%` empty, commission `40` with amount `0.00`, bKash `৳20.00` with `%` empty, bearer `Customer borne` |
| `/entries/new` (Fee payment, CLT195 Test Student, Admission Fee, bKash) | Gross collected auto-filled `1100.00` (Base + VAT); breakdown: Gross `৳1,100.00`, VAT (manual) `-৳100.00`, Commission (40.00%) `-৳440.00`, bKash (fixed ৳20.00) `৳20.00` (Customer-paid — not deducted), Net After Deductions `৳560.00` |

Notes:
- Commission is 40% of gross because the published profile's `commission_base` is `gross`
  (unchanged from v1): `mulBp(110000, 4000) = 44000` poisha. Net = `110000 - 10000 - 44000 = 56000`.
- No `PAGEERROR` or console error appeared during the flow.

## 4. Database audit

`db-state.txt` holds the raw query output.

- MHK rate profiles: v1 published `2026-01-01`; v2 published `2026-12-24`, commission
  `4200 bp`, base `gross`.
- `fee_head_rates` on v2: ADMISSION `amount_poisha 100000`, `vat_mode manual`,
  `vat_poisha 10000`, `commission_mode percent`, `commission_bp 4000`; the other four heads
  stay `manual 0 / 4200 bp`.
- `method_rates` on v2: bKash `charge_mode fixed`, `charge_poisha 2000`,
  `charges_borne_by customer`; the other four methods stay percent as in v1.
- `audit_log`: two rate rows — `rate_profile.create` (status draft, version 2) and
  `rate_profile.publish` (status published, version 2, effective 2026-12-24) on the same
  profile id.

## Files

| File | What it is |
|---|---|
| `run.log` | console errors, API request/response trace (POST bodies) and all 30 assertions |
| `clickthrough.log` | assertion summary plus the trace |
| `db-state.txt` | rate profiles, per-head rates, method rates, audit rows, counts |
| `dev-server.log` | tail of the local dev server log from the last requests |
| `01-rates-loaded.png` | `/admin/rates` baseline (v1, dual-mode inputs, no platform copy) |
| `02-rates-edited.png` | ADMISSION VAT fixed `100`, commission `40%`, bKash fixed `20` customer-borne |
| `03-draft-saved.png` | after Save Draft (draft v2) |
| `04-published.png` | after Publish (Version 2) |
| `05-rates-reloaded.png` | after reload (persisted modes) |
| `06-entry.png` | `/entries/new` with Gross = Base + VAT and the live breakdown |
