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

### 6.1 Telling prospects where the demo is (`PUBLIC_DEMO_URL`)

One build-time variable, `PUBLIC_DEMO_URL`, adds the **Try the live demo** button to the production
login page. It is read through `import.meta.env` (`resolveDemoUrl` in `apps/web/src/lib/demo.ts`), so it
is baked into the bundle like `PUBLIC_SUPABASE_URL` and `PUBLIC_DEMO_MODE` — setting it does nothing
until the project is redeployed.

| Where | Value |
|---|---|
| Vercel project `payment-ledger-track` (production), **Production** and **Preview** | `https://payment-ledger-track-demo.vercel.app` — the same URL as `DEMO_SITE_URL` |
| Vercel project `payment-ledger-track-demo` | **never set it.** The demo never links to itself |

What it does:

- **Shown** only when the value is a valid absolute `https` address *and* `PUBLIC_DEMO_MODE` is not
  `true`. The button sits above the sign-in form, in the first screen of a phone-width viewport, and
  opens the address in a new tab.
- **Absent** when the value is unset, empty, not a URL, not `https`, or on the demo deployment with any
  value at all. With it unset the production login page is unchanged — `apps/web/tests/api/demo-link.test.ts`
  proves both halves.
- In the APK the same page is bundled, so the address is baked in the same way `PUBLIC_API_BASE` is
  (§2 of `AGENTS.md`) and read by the Android build's `pnpm --filter @clt/web build`. Inside the app the
  button opens the phone's own browser rather than a WebView: Capacitor's Android bridge sends a
  top-level navigation to a foreign origin to `Intent.ACTION_VIEW`. An APK built before the variable was
  set shows no button at all — the value is in the bundle, not fetched.

The button's hint says what it opens: **"Opens in your browser. Web-only: not part of the Android
app. No sign-up."** The wording lives in the message catalog (`messages.login.tryDemoHint`,
`apps/web/src/lib/i18n/messages.ts`), which is English-only today; there is no Bengali set for the
login screen, so none was added for this line.

### 6.2 Why the demo is web-only (decision, 2026-12-06)

**Decided by Zia: the demo lives in the browser and is not part of the Android app.** This is a
product decision, not a gap left to fill later.

The reason is the data boundary. The APK talks to the **production** server and keeps real ledger
records on the phone; there is one app, one local Dexie ledger, one sync outbox and one signed-in
account per device. A demo mode inside that app would put sample records and real records in the same
local store and the same sync queue, and a mixed queue can push a demo row into a real centre — the
exact mix the immutability, per-centre numbering and reconciliation rules exist to prevent. A second
build with its own bundle would still share the device's storage and the user's installed app.

So the demo stays what it already is: a separate deployment with a separate database, reached by
opening `PUBLIC_DEMO_URL` in the phone's browser. That is why:

- the production login page says the demo is web-only, next to the button that opens it;
- the demo deployment shows neither the demo link nor the APK download block (§6.1) — the printed demo
  login would fail inside an APK that calls production, so the app is not offered there at all.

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

## 10. First-time setup, click by click

This is the whole build of the demo, in the order it has to happen. Every step is clicks in a
browser; nothing here needs a terminal, an `rclone` config, or a local `.env` file.

**The migrations are not your job.** `demo-reset` runs them itself: the step
**Apply migrations to the demo project** executes `pnpm exec supabase db push --db-url
"$DEMO_DATABASE_URL"` on the empty project, then the step **Reset and reseed the demo** builds the
DEMO centre on top of the schema it just created. All 15 files in `supabase/migrations` are applied
in order, so a brand-new project needs **no SQL Editor step, no pasted schema and no manual
migration**. The workflow can only do that once it has its settings, which is steps 4 and 5 below —
that is the whole dependency.

### 10.1 The demo Supabase project

1. Go to <https://supabase.com/dashboard> → **New project** → pick your organisation → name it
   `clt-demo` → **Generate a password** and save it in the password manager (step 2 needs it once)
   → region **Southeast Asia (Singapore)** → **Create new project**. Wait for *Project is ready*.
2. **Settings → API**: copy **Project URL**, **anon public**, and **service_role** (keep the last
   one out of any chat, issue or note).
3. **Settings → Database → Connection string → URI**: switch the picker to **Session pooler** and
   copy the URI (`...pooler.supabase.com:5432`). **Not** the direct connection: the direct host is
   IPv6-only, GitHub's runners and Vercel are not, and the reset would fail to connect without
   saying why. Put the password from step 1 into the URI's `[YOUR-PASSWORD]` slot.
4. Note the **project ref**: it is the `<ref>` in
   `https://supabase.com/dashboard/project/<ref>`.
5. **Authentication → Sign In / Providers → Email** → turn **Allow new users to sign up** **off** →
   **Save**. The demo has one account, created by the reset; nobody signs themselves up.

### 10.2 The six GitHub settings

Repository → **Settings → Secrets and variables → Actions**. Names are case-sensitive and must be
spelled exactly as below; these are the only ones the two workflows read.

**Secrets** tab → **New repository secret**, three times:

| Secret | Value |
|---|---|
| `DEMO_DATABASE_URL` | the **Session pooler** URI from 10.1 step 3 |
| `DEMO_SUPABASE_URL` | **Project URL** from 10.1 step 2 |
| `DEMO_SERVICE_ROLE_KEY` | the **service_role** key from 10.1 step 2 |

**Variables** tab → **New repository variable**, for `DEMO_PROJECT_REF` and `DEMO_OWNER_EMAIL` now,
and `DEMO_SITE_URL` at 10.4 (its value does not exist until the site is deployed):

| Variable | Value |
|---|---|
| `DEMO_PROJECT_REF` | the `<ref>` from 10.1 step 4. Not a credential: it exists so `seed.ts` can refuse a database URL that belongs to another project |
| `DEMO_OWNER_EMAIL` | **`demo-owner@cosmoledger.demo`**, spelled exactly. The login page prints this address as a fixed constant (`DEMO_LOGIN_EMAIL` in `apps/web/src/lib/demo.ts`), so any other value here creates an owner the panel does not name and you cannot sign in with what is on screen |
| `DEMO_SITE_URL` | the deployed URL from 10.3 — **set it at 10.4** |

There is no owner-password secret and no super-admin secret. The reset creates the platform seat for
the length of one run with a random password nobody holds (§7), and the owner password is the fixed
`DemoLedger2026` printed on the login page. `DEMO_OWNER_PASSWORD` exists in `seed.ts` as an override,
but the workflow does not pass it, so on the hosted demo it must stay unsaid.

### 10.3 The demo Vercel project

1. <https://vercel.com/new> → **Import** `dannyzia/payment-ledger-track` → **Root Directory:**
   leave it at the repository root (the same as the production project) → framework **SvelteKit**
   (auto-detected) → name it `payment-ledger-track-demo`.
2. Before pressing Deploy, open **Environment Variables** and add these six, each ticked for
   **Production** and **Preview**:

| Vercel variable | Value |
|---|---|
| `PUBLIC_SUPABASE_URL` | the demo **Project URL** |
| `PUBLIC_SUPABASE_ANON_KEY` | the demo **anon public** key |
| `SUPABASE_URL` | the same demo **Project URL** (the server reads this first) |
| `SUPABASE_SERVICE_ROLE_KEY` | the demo **service_role** key |
| `DATABASE_URL` | the **Session pooler** URI, the same value as `DEMO_DATABASE_URL` |
| `PUBLIC_DEMO_MODE` | **`true`** — the literal word, nothing else |

3. **Deploy**, and wait for the build to finish.

This project is the demo and only the demo: do **not** add `PUBLIC_DEMO_URL` here (§6.1). That variable
belongs to the production project.

`PUBLIC_DEMO_MODE` is read at **build** time, not at request time, so it has to be present before the
build that serves the demo. Set it afterwards and the deploy you already have keeps serving with every
guard off until you press **Redeploy**. Its value must be the literal word `true` (§6): `1`, `on`,
`yes`, `True` with a capital or an empty string all read as *production*.

### 10.4 Point the wiring at the deployed site

1. Copy the demo URL from Vercel (**Domains**), e.g. `https://payment-ledger-track-demo.vercel.app`.
2. GitHub → **Settings → Secrets and variables → Actions → Variables** → **New repository variable**
   → name `DEMO_SITE_URL` → paste that URL. The daily keep-alive pings
   `<DEMO_SITE_URL>/api/v1/health`; without this variable it exits 1 on purpose rather than pinging
   nothing.
3. Supabase → **Authentication → URL Configuration** → **Site URL** = the demo URL, and add
   `https://<demo-url>/callback` to **Redirect URLs** → **Save**.

### 10.5 Run the reset, then the ping

1. GitHub → **Actions** → **demo-reset** → **Run workflow** → branch `main` → **Run workflow**.
2. Open the run. Two steps must be green: **Apply migrations to the demo project** (this is the one
   that builds the schema on the empty project) and **Reset and reseed the demo**. The second prints
   step names and counts only — `demo centre present: 1`, `students present: 6`,
   `fee entries filed: 12`, `statements created: 1`, `reset records written: 1`, then `== done`.
3. If it goes red, the job opens (or comments on) an issue labelled `demo-reset` with the failed step
   name. §4 has the table of causes.
4. GitHub → **Actions** → **demo-keepalive** → **Run workflow** → **Run workflow**; the log should say
   `health status: 200`.

### 10.6 The three checks on the live site

Do these in a normal browser window (not signed in), in this order. All three must behave as written;
if any one does not, the deployment is not a demo and `PUBLIC_DEMO_MODE` did not land.

1. **The banner shows.** Open the demo URL. The login page shows the demo panel with
   `demo-owner@cosmoledger.demo`, the password, and the line
   `Demo: data resets on the 1st of every month`. Sign in and confirm the same amber band sits across
   the top of every app page. If the panel is missing, `PUBLIC_DEMO_MODE` was not `true` at build time
   — fix the value and **Redeploy**; the flag is a constant in the build, so a refresh will not do it.
2. **An invite is refused.** As the demo owner: **Admin → Users → Invite Team Member** → fill
   **Full Name** and **Email Address** (any address, e.g. `nobody@example.com`) → leave the role →
   **Send Invitation**. The modal must come back with
   *"The demo cannot send invitations. Sign in with the demo account printed on this page instead."*
   and **no** invitation email may arrive. This is the check that matters most: an accepted invite
   emails a stranger's address from the project's own mail, which is the one thing the reset cannot
   undo.
3. **A month close is refused.** This screen belongs to the owner, and the demo owner is an owner, so
   sign in as the demo account and use the dashboard button **Month Close Controls** (same page as
   **Close Months** on the unclosed-months banner; the current month is preselected). On the current
   month, Gate 1 stays blocked: the seeded demo has due Visa/Mastercard payables without statements
   (only bKash has a seeded statement), so **Close Month Permanently** stays disabled on the current
   month. To verify the server-side `403 demo_mode` refusal in the interface, switch the month picker
   to an empty open month (e.g. the previous month). There all three gates show **Passed**, so
   **Close Month Permanently** is enabled. Click it. The page must show
   *"The demo does not close months. The month stays open so the tour always finds it."* and the month
   must stay **Open for Entries**. Alternatively, confirm that `POST /api/v1/months/close` for the
   current month returns HTTP `403` `demo_mode`. If the button stays greyed out with **Cannot Close
   Month** on the empty open month, the gates are what stopped it, not the demo flag — that is not
   this check passing; re-run the reset and try again.

A refusal that arrives as a message on screen is the proof: these routes answer HTTP `403 demo_mode`
server-side (§6), so hiding the button in the interface would not be what produced it.
