# Evidence — CLT-T-184: merge PR #53 and re-run the seat commission click-through

- Date: 2026-12-23 (Asia/Dhaka; local stack timestamps are UTC)
- Executor: A-OPS-1 (DevOps)
- Everything below ran against the **local** stack only: API `http://127.0.0.1:54321`,
  DB `postgresql://postgres:postgres@127.0.0.1:54322/postgres`, dev server
  `http://127.0.0.1:5180` (5173 is held by an unrelated app), served from a clean
  `git worktree` at `/tmp/clt_t184_main` checked out at `6f139c1`.
- No write touched hosted Demo or Prod. No source file was edited.

## 1. Merge

| Item | Value |
|---|---|
| PR | #53, head `8e3ab908b58863c23895445bea5da43641df8954` (CI green on that head) |
| Merge | squash, branch `task/CLT-T-183` deleted |
| New main | `6f139c10048569d9b39161e61b412fd3cf8dfd85` |
| CI on main | `CI` run `51218282008` — completed success, 4m57s |
| Prod deploy | `Vercel – payment-ledger-track` SUCCESS — https://vercel.com/digital-papyrus/payment-ledger-track/C7BzioX22XaNoC4d9tr44E7qtsch |
| Demo deploy | `Vercel – payment-ledger-track-demo` SUCCESS — https://vercel.com/digital-papyrus/payment-ledger-track-demo/FzXVoPzXoECWTt6FSFFavq7oVXmH |

## 2. Local stack

- `pnpm db:reset` exit 0 (all 27 migrations, including `20261222000027_platform_commission_draft.sql`).
- `pnpm db:bootstrap` → `Bootstrap completed successfully. Centres: MHK, RMP`
  (`BOOTSTRAP_CENTER_CODE` empty for that run only, as in CLT-T-182).
- MHK owner recreated locally (GoTrue admin user + `profiles` row, role `owner`, active);
  the fixture path ships no owner accounts.
- Dev server health 200.

## 3. Seat click-through (real TOTP, no bypass)

`run.log` holds the console, request and response trace of the whole flow.

| Step | Result |
|---|---|
| Seat sign-in | redirect to `/admin/super/security` (aal2 required) |
| TOTP enrolment | factor enrolled in the UI, verified with a locally computed RFC 6238 code, recovery codes issued (`01`–`03`) |
| Baseline | MHK published v1, 42.00% (4200 bp), base `gross`, effective 2026-01-01 (`04`) |
| Save draft | `POST /api/v1/admin/super/rates` → **200**, body `commissionBp: 4300`, ADMISSION `4450`, other four heads `4200`; card then reads `Open draft: Version 2` (`05`) |
| Publish | `POST /api/v1/admin/super/rates/publish` → **200**; card reads `Version 2 · 43.00% · Effective from 2026-12-23` (`06`) |
| Inputs at 1280 px / 393 px | text input, `inputmode=numeric`, measured `160x44`, radius 8px, same design system as the rest of the screen (`07`, `08`) |

The CLT-T-182 blocker (`value.trim is not a function`) did not reappear: the page sent
its POST on the first click and logged no `PAGEERROR`.

## 4. Centre owner view (fresh browser context)

- Owner sign-in OK; `Admin → Rates` shows `Version 2 (Effective: 2026-12-23)`,
  `Commission 43% (Gross Total)` marked platform-set and read-only (`09`).
- Base and VAT amounts carried over unchanged from v1 (both zero in the fixture — see `db-state.txt`).
- Navigation offers no link to the seat screen (0 matches for `a[href="/admin/super/rates"]`).
- Direct `/admin/super/rates` renders the refusal card `Commission is set by the Platform
  Super-Admin.` with no controls and no centre selector (`10`). The URL is not rewritten;
  the route refuses in place.

## 5. Database audit

`db-state.txt` holds the raw query output. Summary:

- MHK rate profiles: v1 published 4200 bp (2026-01-01); v2 published 4300 bp (2026-12-23).
- `fee_head_rates` on v2: ADMISSION 4450 bp; TUITION_1, TUITION_2, HALF_1, HALF_2 4200 bp;
  amount and VAT unchanged from v1.
- `audit_log`: exactly **one** `rate_profile.platform_commission` row —
  actor `cfcfe2ce-…` (the platform seat profile), centre `50b35b75-…` (MHK),
  target `rate_profiles/f770d5db-99f6-4533-84bb-7575cd9f18b1` (the draft),
  before `commission_bp 4200 / gross`, after `commission_bp 4300 / gross / effective 2026-12-23`.
  The publish row `rate_profile.publish` is the second and last rate row.

## Files

| File | What it is |
|---|---|
| `run.log` | console errors, API requests (with POST bodies) and responses of the whole flow |
| `clickthrough.log` | the driver's own summary lines (same content as `run.log`) |
| `db-state.txt` | rate profiles, per-head rates, audit rows, count query output |
| `01`–`04` | seat security enrolment and the published baseline |
| `05`, `06` | draft saved, then published |
| `07`, `08` | changed inputs at 1280 px and 393 px |
| `09`, `10` | owner rates screen and the owner's refusal on the seat URL |
