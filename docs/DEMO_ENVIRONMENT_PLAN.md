# Demo environment plan

**Status: PLAN ONLY. Nothing built, nothing changed, nothing deployed.**
Prepared in plan mode for Zia. Work starts only after he says **go**.

Last updated: 2026-12-04. Every technical claim below was checked against the code in this repository
on that date, or against Supabase's own documentation (links given where used). Anything marked
UNVERIFIED is not a fact yet.

---

## The problem in one paragraph

Production is built so that financial rows and audit rows can never be deleted. That is correct for a
real ledger and it is exactly what makes it unusable as a demo: a visitor pokes at it, files junk
entries, and those entries are permanent. So the demo gets its **own** database, a second Supabase
project on the free plan, which can be thrown away and rebuilt every month without touching a single
row of production. Production is never written to by anything described here except the two optional
cleanup actions in section 5, which you approve separately.

---

## 1. What the demo contains

All of it is created by the **same database routines production uses**, not by hand-written inserts.
That matters: a demo built from shortcuts would show behaviour the real app does not have.

| What | How it is made | Notes |
|---|---|---|
| A `DEMO` centre | `rpc_create_center` | The routine that the Super Admin "create centre" screen calls. |
| 5 payment methods | created by `rpc_create_center` automatically | Cash, bKash, Visa, Mastercard, Bank transfer. |
| The four payables | created by `rpc_create_center` automatically | Government VAT (due 15th), bKash Merchant Charges (due 10th), Visa Card Processing Charges (due 15th), Mastercard Card Processing Charges (due 15th). |
| Rate profile at **40% commission**, **1.15% bKash** | `create_or_update_draft_rate_profile` then `publish_rate_profile` | The routine ships a first profile at 42% commission, and 1.15% (115 basis points) on bKash is already correct in it. So only the commission changes. Published profiles can never be edited, so every reset publishes a **new version** — version 2, then 3, then 4, and so on. That is normal and expected. |
| VAT | manual, 0% | ASSUMPTION. The demo checks no VAT arithmetic; say so if you want a non-zero VAT shown instead. |
| 12 fake entries | `rpc_push_sync_op` — the real sync path | Same 12 as the marketing tour, same names and amounts (section 1.1). Filed under one fixed test device, the way `scripts/seed-recon-month.ts` already does it, so audit rows, entry numbers and settlements are all genuine. |
| 1 statement | `create_statement`, then `reconcile_statement` | `kind = single_payable`, `source = manual_total`, against the **bKash charges** payable for the reset month. The script reads that payable's expected amount straight from the settlements table and files the statement for exactly that amount, so it reconciles at **zero variance** on the 1st. |
| Demo owner login | Supabase Admin API, one call | Created with `app_metadata { role: 'owner', center_id: … }`. The database's own trigger builds the profile row from that metadata; no hand-written profile insert. |
| A platform seat, created for the run and then removed (section 2.4a) | Supabase Admin API | Needed because `rpc_create_center` refuses to run for anyone who is not an active platform super-admin with no centre. It is created with a random password that is never stored or printed, and deleted at the end of the run; if `audit_log`'s foreign key refuses the delete, the seat is kept with a rotated, unheld password. |

### 1.1 The 12 entries (exactly the tour's list)

| # | Customer | Method | Gross (৳) | Reference |
|---|---|---|---|---|
| 1 | Nusrat J. | Cash | 3,000.00 | — |
| 2 | Tanvir H. | bKash | 4,200.00 | BK7A91C2 |
| 3 | Sadia R. | Visa | 6,500.00 | VS20931 |
| 4 | Mehedi A. | Cash | 2,800.00 | — |
| 5 | Farzana K. | bKash | 3,600.00 | BK4C77D1 |
| 6 | Imran S. | Mastercard | 5,400.00 | MC88120 |
| 7 | Rafi T. | bKash | 4,800.00 | BK1D02E9 |
| 8 | Anika M. | Cash | 3,300.00 | — |
| 9 | Shakib N. | Visa | 7,000.00 | VS55012 |
| 10 | Lamia P. | bKash | 2,500.00 | BK9F31A6 |
| 11 | Arif D. | Cash | 3,900.00 | — |
| 12 | Tasnim B. | bKash | 5,200.00 | BK2E64B8 |

These are the figures in `marketing/tour/capture-tour.spec.ts`. Nothing is ৳5,000.00 on purpose — the
app warns about duplicate amounts within five minutes, and the tour uses that amount for its live entry.

### 1.2 The banner

Every page, a fixed strip reading:

> **Demo: data resets on the 1st of every month**

This does not exist today. It is a code change (section 3), switched on by one setting so production
never shows it.

---

## 2. The monthly reset

### 2.1 What runs it

- A script in the repository: `scripts/demo/reset.ts` (new file, written at "go").
- A GitHub Action: `.github/workflows/demo-reset.yml`, scheduled `0 3 1 * *` — 03:00 UTC, which is
  **09:00 on the 1st in Dhaka** — plus a manual "Run workflow" button.
- It wipes the demo database, rebuilds everything in section 1, and prints a summary you can read in
  the Action's log.

### 2.2 Why the append-only rules do not stop it

This is the part that sounds impossible, so here it is plainly.

The rules that make entries and audit rows permanent are **triggers** — small database routines that
refuse a delete. They are ordinary triggers, not gospel: the role that owns the tables (the same
`postgres` role the reset connects as) can switch a trigger off for one operation, do the delete, and
switch it back on. The repository already ships a routine that does exactly this,
`maintenance_purge_entries`, which deletes an entry by running
`alter table entries disable trigger trg_entries_immutability`, deleting, re-enabling, and then
**checking** that the trigger really is back on (`pg_trigger.tgenabled = 'O'`), aborting if it is not.

The reset does the same thing, one table at a time:

1. `alter table <t> disable trigger USER` (only the ordinary triggers; foreign keys stay enforced),
2. delete the rows,
3. `alter table <t> enable trigger USER`,
4. verify every named immutability trigger reads `O` again, and refuse to continue if any does not.

Nothing is dropped and no trigger is redefined. The reset writes its `demo.reset` audit row **after**
the wipe, not before it: `audit_log` is one of the tables being wiped, so a row written first would be
deleted along with the history it was meant to outlive. Written last, it is the one audit row that
survives, and it records counts only. If the job dies half-way, the transaction rolls back and the
demo is left as it was rather than half-empty.

### 2.3 The wipe, in order

Children before parents, because the only cascade from `centers` is `center_counters` — every other
tenant table points at `centers` without a cascade, so deleting the centre first would simply fail.

The reset wipes the **ledger**, not the tenancy: the centre, its payment methods, its four payables,
its published rate profile, its settings and its entry counter are kept. The demo therefore never
needs re-provisioning, and the printed login works the moment the run finishes.

```
statement_lines → statement_payables → settlement_payments → settlements
→ statements → entry_reconciliation_exceptions → month_close_events → month_closes
→ sync_ops → entries → devices → audit_log
```

Kept: `centers`, `profiles`, `payment_methods`, `method_rates`, `payables`, `rate_profiles`,
`app_settings`, `center_counters`. That list is asserted at run time against `pg_class`, so adding a
tenant table without adding it here aborts the reset instead of leaving stale rows behind.

Then, through Supabase's own APIs rather than SQL:

- **Auth users** — deleted with the Admin API (`auth.users` and its sessions), which is the supported
  way. Deleting the rows in SQL leaves sessions behind and is discouraged by Supabase.
- **Storage** — the `receipts` and `statements` buckets are emptied through the Storage API. Deleting
  `storage.objects` rows in SQL only removes the index entry, not the file.

### 2.4 The rebuild

1. Apply migrations (`supabase db push --db-url <Session pooler URI>`) so the demo can never drift
   behind production's schema. Safe precisely because everything is about to be wiped anyway.
2. Create the platform seat **for this run only** (section 2.4a), then `rpc_create_center` for code
   `DEMO` — only if the centre is missing.
3. Set 40% commission on gross and 1.15% bKash, 0% cash, 1.50% Visa and Mastercard, effective that
   day. A published profile is immutable and `rpc_create_center` writes version 1 at 42% dated the
   day the centre was created, so on the **first** seed that single row dated today is corrected in
   place with the same disable/verify pattern the purge uses. Every later reset publishes a new
   version dated the 1st, which has no conflict. The routine refuses a past date
   (`422 effective_date_in_past`), which is why the reset runs on the 1st.
4. Ensure the demo owner exists with the printed password; its profile is built by the database
   trigger, and a re-created auth user gets it back.
5. File the 12 entries through the sync routine.
6. File one `manual_total` bKash statement for the month's bKash charge total. Nothing is uploaded:
   uploads are blocked in the demo, and a manual total reconciles to zero variance.
7. Print step names and counts only — the log is public (section 3.4).

### 2.4a The platform seat during a run (the item-2 decision)

`rpc_create_center` authorises on one thing: an **active** `profiles` row with `role = 'super_admin'`
and `center_id IS NULL`. The second factor is not part of that check — `requireAssurance(caller,
'aal2')` lives in the HTTP route (`apps/web/src/routes/api/v1/admin/super/centers/+server.ts`), not in
the database. A script that calls the routine directly therefore needs a seat row and nothing else.

Chosen option: **create the seat for the run, delete it at the end.** It is the only option that
leaves no usable platform login in a project whose service key is in GitHub secrets and whose owner
password is printed in public.

Sequence: create `demo-runner@cosmoledger.demo` through the Admin API with 32 random bytes as the
password (never printed, never stored, never written to a secret), let the trigger build its profile,
call the routine, then delete the auth user.

`audit_log.actor` references `profiles` **without** a cascade, so the delete can be refused once the
routine has written its audit row. That is the approved fallback: keep the seat, rotate its password
to a fresh random value nobody holds, and leave it. It has no working login, no stored password and
no second factor, so it cannot be used to enter the project.

### 2.5 Guards on the script (so it can never hit production)

The script refuses to run unless **all** of these hold:

- `DEMO_DATABASE_URL` contains the value of `DEMO_PROJECT_REF`, an allowlist of exactly one project —
  a copied production connection string fails here, before anything connects;
- that URL is the **Session pooler** host (`pooler.supabase.com`), because the direct host is IPv6-only
  and a runner that resolves it writes nowhere and looks like a credential fault;
- the database holds **exactly one** centre and its code is `DEMO` — or no centre at all, which is the
  first seed. The wipe's `delete from` statements carry no centre predicate, so a second centre means
  this is a real ledger: abort.

`assertDemoDatabase()` in `scripts/demo/seed.ts` is that third check, and both entry points call it
before their first write. If any check fails, it prints which one failed and exits without touching
anything.

### 2.5a The local-only override

`DEMO_LOCAL_STACK=1` is the one way to run either script without a hosted project: it targets the
throwaway stack in `e2e/supabase` instead. It skips only the project-ref allowlist, and it pins
everything else so that skipping it cannot reach anything that matters:

- refused outright when `GITHUB_ACTIONS` or `CI` is set, so a workflow cannot turn it on — the two
  workflows never set it either;
- the host must be `127.0.0.1`, `localhost` or `::1`;
- the port must be `54342`, the isolated stack's; port `54322` (the development database) is refused
  by name, and so is any other port;
- it prints a bordered banner saying the allowlist is off before it connects, so a log shows which
  mode produced it.

The runbook (section 2.1) carries the four values a local run needs. `tests/scripts/demo-guards.test.ts`
holds all of this to account: the production ref, the IPv6-only direct host, two centres, a single
non-DEMO centre, and each refusal of the override.

### 2.6 Keeping the project awake (checked against Supabase's docs, not assumed)

Supabase's documentation says a Free-plan project is paused when it shows low activity over a seven-day
period — "pauses Free Plan projects that show low activity over a 7-day period" — and the pricing page
states "Free projects are paused after 1 week of inactivity". Two warning emails are sent: one about a
week before, one when it happens. A paused project keeps its data and can be resumed from the dashboard
for up to a year.

Sources, read 2026-12-04:
- https://supabase.com/docs/guides/platform/free-project-pausing
- https://supabase.com/pricing

**Consequence:** a monthly reset cannot keep the project awake — the gap between resets is 30 days and
the pause threshold is about 7. So the plan adds a second, tiny workflow `.github/workflows/demo-keepalive.yml`
that runs **once a day** and requests the demo site's `/api/v1/health`. That route exists today, needs no
login, and performs one real database read (of `app_settings`) through the server, which is the kind of
"real request through the app" Supabase's docs count as activity.

Two honest limits, stated rather than hidden:

- Supabase does not publish the exact activity threshold, so a daily ping is "very likely enough", not
  a guarantee.
- GitHub disables scheduled workflows in a repository with no activity for 60 days. This repository is
  active, but if it ever goes quiet for two months, both scheduled jobs stop silently — the failure
  notification in 2.7 is what catches that.

### 2.7 When the reset fails

The workflow opens (or comments on) a GitHub issue titled "Demo reset failed", quoting the last lines of
the log and the run URL. This is the pattern the existing backup workflow already uses, so you get the
same kind of signal you already understand. The demo simply keeps last month's data until it is fixed —
it never breaks production, and it never half-wipes itself.

---

## 3. Demo guards — what to block, and what needs code

**Finding that decides this section:** there is no centre-scoped role that is not allowed to invite
people. `user.invite_staff` belongs to the Admin role, `user.invite_admin` to the Owner role
(`apps/web/src/lib/capabilities.ts`). So making the demo login a "lesser" role cannot stop invitations.
Only a flag can. The same is true for the other guards: the demo deployment and production run the same
code, so the block has to be a setting the code reads.

Recommended setting: one build-time variable, `PUBLIC_DEMO_MODE=true`, set on the **demo** Vercel project
only. Every guard below reads it. One small shared helper rather than five scattered checks.

**Only the literal string `true` counts.** The value is trimmed and lowercased, then compared with
`true` (`apps/web/src/lib/demo.ts`, `readDemoMode`); unset, empty, `0`, `1`, `yes` and `false` all read as
production. That is deliberate — a typo must fail towards the shipped behaviour — but it means
`PUBLIC_DEMO_MODE=1` is a demo deployment with **every guard off**. Set `true`, spelled out.

| Guard | Blocked? | Why | Files that change |
|---|---|---|---|
| **Invitations that send email** | **Yes — must** | Today any Admin or Owner can send a real email to any address through Supabase Auth using your domain. On a public demo that is an open mail relay with your name on it. | `apps/web/src/routes/api/v1/admin/users/invite/+server.ts`, plus the owner-invite paths in `apps/web/src/routes/api/v1/admin/super/centers/+server.ts` and `.../centers/[id]/+server.ts` → return `403 demo_read_only` |
| **File uploads** (settlement receipts, reconciliation statements) | **Yes — must** | 1 GB of free storage is a place to park arbitrary files under your project; the statement formats are still UNVERIFIED against real statements anyway, so a demo upload proves nothing. | `apps/web/src/routes/api/v1/settlements/receipts/upload/+server.ts`, `apps/web/src/routes/api/v1/reconcile/statements/upload/+server.ts` → `403 demo_read_only`, and hide the two upload controls |
| **Month closing** | **Yes — recommended** | Closing a month is permanent-ish and a visitor who closes the current month makes every later demo entry for that month fail. The demo would look broken for the rest of the month. | `apps/web/src/routes/api/v1/months/close/+server.ts` → `403 demo_read_only`, and hide the button on `/months/close` |
| **Banner on every page** | Show | You asked for it. | `apps/web/src/routes/(app)/+layout.svelte` + one string in `apps/web/src/lib/i18n/messages.ts` |
| **Demo login printed on the login page** | Show | You asked for it. | `apps/web/src/routes/(auth)/login/+page.svelte` + one string in the message catalog |

All five rows are **code changes**. None of them can be done from a dashboard, and none of them touch
production behaviour as long as `PUBLIC_DEMO_MODE` is unset there — which is the whole point of using a
build-time variable rather than a database setting.

Two things deliberately **not** blocked, so the demo still shows the real product:

- recording settlement payments and approving overpayments (they are reversible, they wipe monthly, and
  they are the parts of the app worth showing);
- creating entries — that is the demo.

One residual risk that no flag removes: a visitor can change the demo password from inside the app. The
monthly reset puts it back, and until then the printed credentials stop working. Acceptable for a demo;
worth knowing.

---

### 3.4 What the public logs may contain

This repository is public, so a workflow log and its failure issue are public too. Both are limited
to **step names, counts and a run link**. No connection string, host, project ref, key or address of
a real person may appear. `safeError()` in `scripts/demo/seed.ts` scrubs anything error-shaped (a URL,
an address, a long hex id) before it is printed, and the workflow never echoes a setting.

The failure issue body, exactly:

```
The monthly demo reset did not finish, so the demo still shows last month.

**Failed step:** `Reset and reseed the demo`

That step prints step names and counts only. No connection string, host,
project ref, key or address is in this issue or in the job log.

**Run:** https://github.com/<owner>/<repo>/actions/runs/<id>

Fix or check by hand: see `docs/runbooks/DEMO_ENVIRONMENT.md` (section 4).
```

One issue is opened and then **commented on** by later failures, and closed by the next successful
run, so a broken month does not leave a pile of duplicates.

### 3.5 The tour kit now follows the demo site

`marketing/tour/capture-tour.spec.ts` and `marketing/tour/README.md` target the demo site through one
variable, `TOUR_DEMO_SITE_URL`; `TOUR_BASE_URL` stays only as the local fallback. The README no longer
carries `demoadmin@example.com` / `demopass` — the demo credentials are read from the demo site's own
login page, where they are printed for visitors anyway.

The DEMO-centre assertion now runs on the demo site as well as on production, so a kit pointed at a
demo project that holds anything other than the demo centre throws right after sign-in, before it
files an entry it cannot delete.

### 3.6 What the Nightly E2E and the tour kit sign in as

Recorded before anything in production is archived, because that is the one change that could break a
kit:

| | Nightly E2E | Tour capture kit |
|---|---|---|
| Account | the bootstrapped platform super-admin, `owner.nightly@cosmoledger.local`, password generated per run with `openssl rand -hex 24` and discarded | `TOUR_EMAIL` / `TOUR_PASSWORD`, both required, no default |
| Centre | none — the platform seat is centreless; the stack's centres are the `MHK` and `RMP` fixtures | the `DEMO` centre, asserted through the sidebar badge or `/api/v1/auth/session` |
| Target | the throwaway stack in `e2e/supabase/` (API 54341, DB 54342), app on `localhost:5198` | `TOUR_DEMO_SITE_URL` |
| Production | never: the runner refuses the dev ports and fails if the dev database's entry count changes | refused unless `TOUR_ALLOW_PRODUCTION=demo-center-only`, and then only for the DEMO centre |

So archiving production's DEMO centre affects **only** the tour kit, which is why the kit is
retargeted first (section 3.5). The Nightly E2E never signs into production.

---

## 4. Credentials

- **Login:** one demo owner account, e.g. `demo-owner@cosmoledger.demo` — the exact address is set when
  the project is created.
- **Password:** a fixed, public password, the same every month, printed on the demo site's login page
  under the sign-in form.
- **Why fixed:** the printed text is in the app; if the password rotated, the text would go stale on the
  1st of every month and the demo would look broken at exactly the wrong moment. It is public either
  way, so a fixed value costs nothing.
- **What it is not:** it is not a secret, it is not used anywhere else, and it must never be the same as
  any production password. The platform super-admin account in the demo project has a **different**
  password that is never printed anywhere.
- On the demo deployment only, the login page shows a small panel:

  > **Demo login** — email `demo-owner@cosmoledger.demo`, password `DemoLedger2026`

---

## 5. Production afterwards

### 5.1 Can a centre with data be archived, and is it hidden?

**Archived: yes.** Archiving is only a status change on the `centers` row
(`PATCH /api/v1/admin/super/centers/[id]` with `status: 'archived'`). Nothing is deleted, so every entry
and every audit row stays exactly where it is — which is the only outcome compatible with an append-only
ledger. It requires the Super Admin's second factor, by design.

What archiving actually does:

- every sign-in, sync and API call for that centre is refused with `403 center_archived`;
- a write-guard trigger refuses all writes to its fifteen tenant tables, whatever path they come from;
- its people keep their accounts but cannot use them until the centre is reactivated.

**Hidden: no, not by itself.** Checked in `apps/web/src/routes/api/v1/admin/super/dashboard/+server.ts`:
the status summary counts centres by status (so an archived centre appears as `archived: 1`), and the
per-centre activity table has **no status filter** — it lists every centre with its entry counts. The
cross-centre search likewise still returns an archived centre's entries. So an archived DEMO, MHK or RMP
centre will still be visible in the fleet dashboard, wearing the label `archived`.

Hiding it needs a small code change: filter `status <> 'archived'` out of the activity table (with a
"show archived" toggle), and optionally the same in the centre switcher. That is an **option**, not part
of this plan, and it changes the platform screen — your call.

### 5.2 The DEMO centre in production

It exists today with 13 entries (the 12 tour entries plus the 5,000.00 live one) and one reconciled
statement. Those rows cannot be deleted through the app, and the tour entries are reconciled to a
statement, so `maintenance_purge_entries` would refuse them anyway. Options, in increasing effort:

| Option | What happens | Effort | Honest downside |
|---|---|---|---|
| **A. Leave it, archive it** (recommended) | Status becomes `archived`. Nobody can sign in or write to it. Data stays as history. | 3 clicks | It still shows in the fleet activity table, labelled archived. |
| **B. Archive, then filter archived centres out of the fleet table** | Same as A, plus the dashboard stops showing it. | Code change, then 3 clicks | Needs a code change and a deploy; the centre still exists in the database. |
| **C. Try to purge the entries, then archive** | The purge routine deletes named entries that are not reconciled and not in a closed month. Roughly the 5,000.00 tour entry might qualify; the rest are reconciled. | High | Likely to fail on most rows, and it is irreversible. Also `pnpm db:purge-entry` in this repo still calls that routine with its old 3-argument signature, so it would error before doing anything — it needs fixing first. Not recommended. |

### 5.3 The leftover test accounts (MHK owner, unconfirmed staff invite)

- **MHK / RMP** are the development fixtures that `scripts/bootstrap.ts` provisions when
  `BOOTSTRAP_CENTER_CODE` is unset. In production they are test data, not tenants.
- **The MHK owner** is a real, confirmed login with an Owner role. It is a working door into your
  database, so it should either be removed or the centre archived.
- **The unconfirmed staff invite** cannot sign in — an invited user with no password set and no
  confirmed email is not an account anyone can use. It is a tidiness problem, not a security hole.

Options:

| Option | MHK / RMP centres | The accounts |
|---|---|---|
| **A. Archive the centres, deactivate the users** (recommended) | `archived` from the Super Admin centres screen. Sign-in and writes stop. | Super Admin → Users → set inactive; any live sessions are revoked. Nothing is deleted; the audit trail survives. |
| **B. Archive the centres, delete the users in Supabase** | Same as A. | Supabase → Authentication → Users → delete the MHK owner and the pending invite. Cleaner list, but the audit rows naming them stay, so the history now points at deleted users. |
| **C. Keep MHK as a sandbox** | Leave it `active`. | Then it must be protected like production: real passwords, no shared logins. Only sensible if you actually intend to keep using it. |

Recommended: **A** for the centres, and for the invite specifically **B** (delete it — it was never a
real account).

---

## 6. Cost, risks, what could go wrong

### 6.1 Cost

Everything here fits inside free plans, with one condition to check first.

| Service | Free-plan allowance that matters | This plan uses |
|---|---|---|
| Supabase | **2 active free projects** per organisation (paused projects do not count) | Production + demo = exactly 2. **If the organisation already has 2 active projects, the demo project cannot be created** until one is paused. Check before starting. |
| Supabase | 500 MB database, 1 GB storage, 5 GB egress | A demo of 12 entries and a few hundred KB of files. Negligible. |
| Vercel | Hobby plan, one project per repo is not a limit | A second project from the same repo. |
| GitHub Actions | 2,000 minutes/month on private repos | Two jobs: ~3 minutes a month, plus a ~10-second ping a day. Negligible. |

UNVERIFIED: Vercel's Hobby plan is for non-commercial use. Running a **demo** on it is ordinary, but
whether your production site belongs there at all is a licensing question I am not qualified to answer.
Check Vercel's current plan terms, or ask them.

### 6.2 Risks

| Risk | Likelihood | What it costs | Mitigation in this plan |
|---|---|---|---|
| The demo project gets paused, and a visitor sees a "project paused" error | Medium | A broken demo link at the worst moment | Daily keep-alive ping; failure issue; resume is 2 clicks and keeps all data |
| The monthly job fails silently | Medium | Last month's data, wrong dates | GitHub issue opened on failure, quoting the log; manual "Run workflow" button |
| GitHub disables the schedules after 60 days of repo inactivity | Low here | Both jobs stop | Same failure issue is the only signal; note it in the runbook |
| The reset accidentally points at production | Low, catastrophic | Would delete production data | Four independent guards (2.5), including "no other centre may exist" |
| A visitor changes the demo password or closes the month mid-month | Medium | Demo looks broken until the 1st | Month close blocked; password restored monthly; banner explains the reset |
| Schema drift: demo is older than production's migrations | Medium | Demo shows an older app than production | Reset applies migrations first |
| Someone uses the demo to send email or park files | Low once guarded | Reputation, quota | Invites and uploads blocked by flag |
| A new migration renames a routine the reset calls | Low | Reset fails loudly | The script lives in this repo and is versioned with the migrations; the failure issue names the routine |

### 6.3 What this plan does **not** do

- It does not deploy anything, and it does not create either project.
- It does not change production code. The guard flag defaults to off.
- It does not delete a single production row.
- It does not promise the demo is always up. It is a free-tier demo with a monthly rebuild, and the
  banner says so.

---

## 7. The exact things only you can do (click paths)

Nothing below can be done by me.

1. **Create the demo Supabase project**
   - supabase.com/dashboard → **New project** → organisation: yours → name: `clt-demo` → database
     password: generate and save it → region: **Southeast Asia (Singapore)** → Create.
   - Save that database password; you need it in step 5.

2. **Copy the demo project's keys**
   - Project → **Settings → API** → copy **Project URL**, **anon public**, **service_role** (the
     service_role key is shown once; keep it out of chat).
   - Project → **Settings → Database → Connection string → URI** → copy the **Session pooler** one
     (`...pooler.supabase.com:5432`). **Not** the direct connection: the direct host is IPv6-only and
     GitHub's runners are IPv4, so the reset would fail to connect with no useful error. The Session
     pooler is IPv4 and supports the session-level commands the reset uses (`alter table … disable
     trigger`, transactions).
   - Project → note the **project ref** from the URL (`https://supabase.com/dashboard/project/<ref>`).

3. **Create an access token for migrations**
   - supabase.com/dashboard/account/tokens → **Generate new token** → name `clt-demo-ci` → copy it.

4. **Turn sign-up off and set the demo's address** (do this after step 6 gives you the URL; the sign-up
   switch can be done now)
   - Project → **Authentication → Sign In / Providers → Email** → turn **Allow new users to sign up**
     **off**.
   - Later: **Authentication → URL Configuration** → Site URL = the demo Vercel URL; add
     `https://<demo>.vercel.app/callback` to the redirect allowlist.

5. **Add the GitHub secrets and variables** (repo → Settings → Secrets and variables → Actions)
   - *Secrets:* `DEMO_DATABASE_URL` (the Session pooler URI), `DEMO_SUPABASE_URL`,
     `DEMO_SERVICE_ROLE_KEY`.
   - *Variables:* `DEMO_PROJECT_REF` (not a credential — it is used only to prove the URL belongs to
     the demo project), `DEMO_OWNER_EMAIL` (printed on the demo login page by design), `DEMO_SITE_URL`.
   - There is **no** super-admin secret and no separate owner password secret: the platform seat is
     created by the run with a random password nobody holds, and the owner password is the fixed
     printed one (`DemoLedger2026`) unless you override it with `DEMO_OWNER_PASSWORD`.

6. **Create the second Vercel project from this repo**
   - vercel.com → **Add New → Project** → import `dannyzia/payment-ledger-track` → **Root Directory:
     repository root** (same as the existing project) → framework SvelteKit (auto-detected) → name
     `payment-ledger-track-demo` → Deploy.
   - Then **Settings → Environment Variables** (Production *and* Preview), six values:
     `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
     `DATABASE_URL` (the pooler string), `PUBLIC_DEMO_MODE` = `true`.
   - Redeploy so the new variables take effect.

7. **Run the reset once by hand, before trusting the schedule**
   - GitHub → **Actions → Demo monthly reset → Run workflow** (keep the defaults) → open the run → read
     the summary: centre `DEMO`, profile version, 12 entries, statement variance 0.
   - Then open the demo URL, sign in with the printed credentials, and look at the ledger, the dashboard
     and the reconciliation screen. If anything looks wrong, stop here — the schedule is not yet live.

8. **Enable the two schedules and confirm the ping**
   - GitHub → **Actions → Demo keep-alive → Run workflow** → confirm a green run.
   - Both workflows are already scheduled in their files; if GitHub shows them as disabled, press
     **Enable workflow**.

9. **Later, separately, in production** — do not do this in the same sitting
   - Production → Super Admin → **Franchise Centers** → the DEMO centre → set status **archived**.
   - Same screen → MHK (and RMP if it exists) → **archived**.
   - Super Admin → **Users** → the MHK owner → deactivate.
   - supabase.com → production project → **Authentication → Users** → the unconfirmed staff invite →
     **Delete user**.
   - Decide separately whether you want archived centres hidden from the fleet table (that is a code
     change, option B in 5.2).

---

## Appendix: what "go" would add to the repository

Listed so nothing is a surprise. All of it is new files or flag-guarded edits; production behaviour is
unchanged unless `PUBLIC_DEMO_MODE` is set.

| File | New? | Purpose |
|---|---|---|
| `docs/DEMO_ENVIRONMENT_PLAN.md` | new (this file) | The plan |
| `scripts/demo/reset.ts` | new | Wipe + rebuild, with the four guards from 2.5 |
| `scripts/demo/seed.ts` | new | The 12 entries, the rate profile, the statement (imported by `reset.ts` so the same seed can be run alone) |
| `.github/workflows/demo-reset.yml` | new | Monthly schedule, manual trigger, failure issue |
| `.github/workflows/demo-keepalive.yml` | new | Daily `/api/v1/health` ping |
| `apps/web/src/lib/demo.ts` | new | One `isDemo()` reader for `PUBLIC_DEMO_MODE` |
| five route files + app shell + login page | edited | The five guards and two displays in section 3 |
| `docs/runbooks/DEMO_ENVIRONMENT.md` | new | What to do when the reset fails or the project is paused |
