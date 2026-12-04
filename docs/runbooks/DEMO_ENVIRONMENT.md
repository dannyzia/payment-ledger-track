# Demo environment runbook

The public demo is a second Supabase project plus a second Vercel project, built from this
repository. It holds one centre (`DEMO` / `Demo Center`), one owner, the twelve tour entries and
one statement, and it is wiped and rebuilt on the 1st of every month.

Design and rationale: [`docs/DEMO_ENVIRONMENT_PLAN.md`](../DEMO_ENVIRONMENT_PLAN.md).
This file is the operating manual.

- Reset entry point: `scripts/demo/reset.ts` (`pnpm demo:reset`), scheduled by
  `.github/workflows/demo-reset.yml` (03:00 UTC on the 1st).
- Seed entry point: `scripts/demo/seed.ts` (`pnpm demo:seed`), re-used by the reset.
- Wake-up: `.github/workflows/demo-keepalive.yml` (daily 05:00 UTC, one
  `GET /api/v1/health`).

## 1. Settings (names only — never paste values into an issue or a chat)

Repository → **Settings → Secrets and variables → Actions**.

| Kind | Name | What it is |
|---|---|---|
| Secret | `DEMO_DATABASE_URL` | **Session pooler** URI (`...pooler.supabase.com:5432`). The direct host is IPv6-only and GitHub runners are IPv4, so a direct URL fails to connect without explaining why. |
| Secret | `DEMO_SUPABASE_URL` | The demo project's API URL |
| Secret | `DEMO_SERVICE_ROLE_KEY` | Demo `service_role` key |
| Variable | `DEMO_PROJECT_REF` | Demo project ref. Not a credential; used only to prove the URL belongs to the demo project |
| Variable | `DEMO_OWNER_EMAIL` | Demo owner login (public: it is printed on the demo login page) |
| Variable | `DEMO_SITE_URL` | Demo site URL, used by the daily ping and the tour |

`scripts/demo/seed.ts` reads **only** `DEMO_*` names. It never falls back to `DATABASE_URL`, and it
refuses to run when `DEMO_PROJECT_REF` is not part of `DEMO_DATABASE_URL` — that check is what stops
a copied production URL from erasing the real ledger.

The workflow log and the failure issue are public. They may contain step names, counts and a run
link, and never a host, project ref, key or address. `safeError()` in `scripts/demo/seed.ts` scrubs
anything error-shaped before it is printed.

## 2. Run the reset by hand

GitHub → **Actions → demo-reset → Run workflow** → branch `main` → **Run workflow**.

Expected log (counts will differ):

```
== preflight
   demo centre present: 1
== wipe ledger
   statement_lines: 0 … entries: 12 … audit_log: 41
== empty storage
   files removed: 0
== reset auth users
   users removed: 0
== reseed
== platform seat
   seat created for this run: 0
   seat deleted: 0
== centre
== owner
== rates
   rate profile version: 2
== entries
   entries filed: 12
== statement
   statements created: 1
== write reset record
   reset records written: 1
== done
```

A local run needs the same six names in `.env.local`, and `DEMO_DATABASE_URL` must be the pooler
URL. `pnpm demo:reset` is the only command; there is no dry-run mode, because the wipe is the work.

### 2.1 Proving the scripts without a hosted project

The throwaway stack in `e2e/supabase` (API 54341, DB 54342) is the only target the scripts accept
without the project-ref allowlist, and `DEMO_LOCAL_STACK=1` is what enables that. It is a hand-run
escape hatch: it is refused on a CI runner, refused off loopback, and refused on the development
port 54322. Set only the four values below and run the command twice in a row — the second run is
the one that exercises the wipe of real rows.

```
DEMO_LOCAL_STACK=1
DEMO_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54342/postgres
DEMO_SUPABASE_URL=http://127.0.0.1:54341
DEMO_SERVICE_ROLE_KEY=<from `pnpm exec supabase status --workdir e2e -o json`>
```

The run opens with a banner saying the allowlist is off. If that banner is not there, the flag did
not take and the allowlist is still on. A fresh database needs `pnpm exec supabase db reset --workdir
e2e` first; the auth container answers 502 for a few seconds after that reset, so wait for
`/auth/v1/health` to return 200 before running the script.

## 3. What the reset does, in order

1. **Wipe the ledger** — `statement_lines`, `statement_payables`, `settlement_payments`,
   `entry_reconciliation_exceptions`, `month_close_events`, `month_closes`, `settlements`,
   `statements`, `sync_ops`, `entries`, `devices`, `audit_log`, children first.
2. **Empty Storage** — the `receipts` and `statements` buckets, through the Storage API (deleting
   SQL rows would leave the files).
3. **Delete auth users** — every account except the demo owner.
4. **Reseed** — `rpc_create_center` (only if the centre is missing), the owner, 40% commission with
   1.15% bKash, the twelve entries through `rpc_push_sync_op`, one `manual_total` bKash statement.
5. **Write the `demo.reset` audit row** — last, after the wipe. It is the one audit row that
   survives, because it did not exist while the wipe ran.

Kept across a reset: the centre, its payment methods, its four payables, its published rate
profile, its settings and the entry counter.

### Why the append-only rules do not block it

`trg_entries_immutability` and its siblings are ordinary `BEFORE DELETE` triggers owned by
`postgres`. The reset disables `trigger USER` on each table, deletes, re-enables, then reads
`pg_trigger.tgenabled` back for every table and aborts if any is not `O` — the same shape as
`maintenance_purge_entries`. Foreign keys stay enforced throughout.

If the job dies mid-wipe the transaction rolls back and the demo stays as it was; it is never left
half-empty.

## 4. When it fails

The workflow opens (or comments on) an issue labelled `demo-reset`. The body carries the run link
and the failed step name only:

```
The monthly demo reset did not finish, so the demo still shows last month.

**Failed step:** `Reset and reseed the demo`

That step prints step names and counts only. No connection string, host,
project ref, key or address is in this issue or in the job log.

**Run:** https://github.com/<owner>/<repo>/actions/runs/<id>

Fix or check by hand: see `docs/runbooks/DEMO_ENVIRONMENT.md` (section 4).
```

Read the job log and find the `== step` line it stopped at:

| Stopped at | Usual cause | Fix |
|---|---|---|
| `preflight` / before any step | Missing or mistyped setting, or the URL is not a pooler URL | Re-copy the Session pooler URI into `DEMO_DATABASE_URL` |
| `wipe ledger` | A trigger could not be disabled, or a new tenant table was added without adding it to `WIPE_TABLES` | Add the table in `scripts/demo/reset.ts`; the list length is asserted against `pg_class` |
| `reset auth users` | Admin API refused a delete | Check the demo project is not paused in the Supabase dashboard |
| `rates` | A rate profile already published with today's `effective_from` | Expected only on the very first seed; it is corrected in place there. Otherwise publish by hand in Admin → Rates |
| `entries` | The push routine rejected a payload (`entry n was rejected`) | The rate snapshot and the entry disagree; check the profile version in the log |
| `statement` | The bKash payable is missing or already covered by an open statement | Reset again; if it repeats, the centre was half-provisioned and needs recreating |

Re-run the workflow after fixing. It is idempotent: entries are matched on `DEMO-nn`, the statement
on its month.

## 5. Checking the result

1. Open `DEMO_SITE_URL` → the login page shows the demo panel with the printed email and password,
   and the reset notice.
2. Sign in → every app page carries the banner `Demo: data resets on the 1st of every month`.
3. Dashboard: twelve entries in the current month.
4. Reconcile: one open bKash statement with zero variance.
5. Admin → Users: the owner only.

## 6. Guards (one flag)

`PUBLIC_DEMO_MODE=true` is set **only** on the demo deployment. Unset, the flag is false and every
guard is a no-op — the tests `apps/web/tests/api/demo-mode-unset.test.ts` and
`apps/web/tests/api/demo-mode-guards.test.ts` prove both halves.

The value must be the **literal word `true`**. `readDemoMode` trims and lowercases it and accepts nothing
else, so `1`, `0`, `yes`, `on`, an empty value or a trailing typo all mean *production*: the site would
run with invitations able to email a visitor's address and uploads accepted. After the first deploy, the
click check in the next section is what proves the flag actually landed.

| Action | Route | Demo answer |
|---|---|---|
| Invite staff/admin | `POST /api/v1/admin/users/invite` | `403 demo_mode` |
| Provision a centre (invites its owner) | `POST /api/v1/admin/super/centers` | `403 demo_mode` |
| Change a centre's owner | `PATCH /api/v1/admin/super/centers/[id]` (only when `ownerEmail`/`ownerPassword` is present) | `403 demo_mode` |
| Receipt upload | `POST /api/v1/settlements/receipts/upload` | `403 demo_mode` |
| Statement upload | `POST /api/v1/reconcile/statements/upload` | `403 demo_mode` |
| Close a month | `POST /api/v1/months/close` | `403 demo_mode` |

Hiding a button is not enforcement: the route refuses, and the flag is server-side.

## 7. The platform seat

`rpc_create_center` only accepts an active `super_admin` profile with a NULL centre. The reset
creates `demo-runner@cosmoledger.demo` for the run with a random password nobody holds, calls the
routine, then deletes the account. `audit_log.actor` references `profiles` without a cascade, so if
the delete is refused the seat is kept and its password is rotated again to a new unheld random
value — it is never stored, printed or reused. The seat is never granted a working login.

## 8. Tour capture

The marketing kit points at the demo site through one variable, `TOUR_DEMO_SITE_URL`. The demo
credentials are read from the demo login page, never from the repository. After a reset the DEMO
centre already exists, so the tour needs no Super Admin step.

## 9. Known limits

- The reset keeps the centre and its published profile. A `manual_total` statement means the demo
  has no uploaded file to show; the upload routes refuse anyway.
- A free Supabase project pauses after 7 days of low activity; the monthly reset alone cannot keep
  it awake, which is why the daily ping exists. A paused project must be restored in the dashboard
  (Projects → the demo project → **Restore**), then the reset re-run by hand.
- GitHub disables scheduled workflows on a repository with no activity for 60 days. If the demo
  stops refreshing, check **Actions** for the "disabled" banner and press **Enable workflow**.
