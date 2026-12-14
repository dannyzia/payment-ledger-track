# Local Supabase Removal — Final Safety Review

Date: 2026-12-14. Reviewer: coding agent. Scope: local Supabase removal, staging separation,
production safety of local development, credential rotation, tests, backups.

**Production was not reconfigured, and no production business data was written, during this
review.** The only production change is the authorised rotation of the platform super-admin
password and the deletion of its exposed TOTP factor (§5).

Status: **complete.** Local development runs against a separate hosted staging project. The local
CLI is unlinked, so `supabase db push` refuses to run. Production credentials are gone from
`.env.local` and `.env.live-e2e`.

---

## 1. Final architecture

| Purpose | Backend | Stack / deployment | Evidence |
|---|---|---|---|
| Production web app | hosted Supabase `tobobydowcglgmpsrxui` (ap-northeast-1) | Vercel Production `payment-ledger-track` (`prj_A5hmfgP4GaF3uBKZ1LSn3hiRNmqQ`), aliases `klt.digital-papyrus.com` and `payment-ledger-track.vercel.app` | Vercel env `SUPABASE_URL`/`PUBLIC_SUPABASE_URL` decrypt to the production ref; `.env.production`; unchanged |
| Local development (`pnpm dev`) | **hosted staging `cdesmsdogwlvsyhfcabt`** | none | `.env.local`; `/api/v1/auth/session` returned `owner@cosmo-ledger-staging.test` / `STG` |
| Staging web app | **not configured** — Preview inherits the production values (§11.3) | Vercel Preview of `payment-ledger-track` | Vercel env target lists, 2026-12-14 |
| Database tests (`pnpm test`) | `clt_test` on the throwaway stack | `ledger_e2e`, ports 54341/54342 | `tests/db/helpers/test-db.ts` |
| Playwright E2E (`pnpm test:e2e:isolated`) | throwaway stack, rebuilt per run | `ledger_e2e` | `scripts/e2e/isolated-stack.ts` |
| CI unit tests | throwaway stack on the runner | `.github/workflows/ci.yml` | not yet run (§7) |
| Live UI sweep (`playwright.live.config.ts`) | staging, driven against the local dev server | staging credentials only | `.env.live-e2e` |

Removed earlier: the `ledger` development stack (12 containers), its 4 volumes including
`supabase_db_ledger` (2.0 GB), and 7 images — 5.38 GB measured
(images 16.98 → 13.81 GB, volumes 2.66 GB → 461.8 MB).

Retained: the throwaway `ledger_e2e` stack (postgres, storage-api, imgproxy, kong, gotrue,
postgrest) and 3 small volumes. Stopped between runs.

`supabase/config.toml` and `supabase/migrations/` stay: the migrations are the schema of record.

## 2. Staging project

| Field | Value |
|---|---|
| Name | `cosmo-ledger-staging` |
| Project ref | `cdesmsdogwlvsyhfcabt` |
| Region | `ap-northeast-1` (Tokyo, matching production) |
| Plan | **Free** — no paid plan, no add-ons |
| Postgres | 15.20 (production runs 17.12; see §8) |
| Pooler | `aws-1-ap-northeast-1.pooler.supabase.com:5432`, user `postgres.cdesmsdogwlvsyhfcabt` |
| Data | synthetic only |

**Free-tier slot.** A free-plan account holds 2 active projects. Production plus `clt-demo`
filled both, so the owner approved pausing `clt-demo` (`iqvkylawsjsbbhaugvjz`) for as long as
staging exists. Paused projects do not count against the limit. Effect: the public demo site is
offline; restoring it needs a free slot (pause or delete staging first).

**Schema.** All 17 migrations applied with an explicit `--db-url` (no link):

```
pnpm exec supabase db push --db-url "postgresql://postgres.<ref>:<password>@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require"
```

**Seed.** `BOOTSTRAP_ALLOW_REMOTE=1 pnpm db:bootstrap` with `BOOTSTRAP_CENTER_CODE=STG` created
the platform seat, one centre (`STG` – Staging Centre), its published rate profile v1 with five
method rates, five payment methods, payables and settings. All values are synthetic
(`*.test` mailboxes, Dhaka placeholder address). No production row was copied.

**Accounts in staging** (secrets never printed here):

| Role | Mailbox | Notes |
|---|---|---|
| `super_admin` | `seat@cosmo-ledger-staging.test` | TOTP factor enrolled, recovery codes issued |
| `owner` | `owner@cosmo-ledger-staging.test` | centre `STG` |
| `staff` | `cashier@cosmo-ledger-staging.test` | centre `STG` |

Values live only in `~/.config/cosmo-ledger/staging/credentials.env` (mode 600, outside the
repository).

## 3. Local development cannot write to production

| Check | Result |
|---|---|
| `.env.local` Supabase keys | staging only: `PUBLIC_SUPABASE_URL`/`SUPABASE_URL` = staging, anon key = staging, service-role key = staging, `DATABASE_URL` = staging pooler |
| Production service-role key or DB password present in `.env.local` | **no** (rewritten from scratch; production values removed) |
| Production project URL anywhere in `.env.local` | no |
| Service-role key in client bundles | **0 files**; exact-string scan of `apps/web/build` and `apps/web/.svelte-kit/output/client` after a fresh `pnpm build` |
| Database password in client bundles | **0 files**, same scan |
| Privileged client is server-only | yes — `apps/web/src/lib/server/supabase.ts` uses `$env/dynamic/private`; SvelteKit refuses to bundle `$lib/server/*` into the client |
| `.env.local` Git-ignored | yes (`.gitignore`: `.env.*` with `.env.example` exceptions) |
| Secrets committed | no |

The only way local development reaches production now is a deliberate edit of `.env.local`, or
running a command that names the production URL explicitly.

### 3.1 CLI project link

`supabase/.temp/project-ref` (previously the production ref) was deleted by `supabase unlink`.
Verified: `supabase db push --dry-run` now fails with
`Cannot find project ref. Have you run supabase link?` — ordinary local migration commands cannot
target production.

Linking to staging needs a Supabase access token, which this session does not have
(`Access token not provided`). The owner runs, once:

```
supabase login
supabase link --project-ref cdesmsdogwlvsyhfcabt
```

Until then the repository is deliberately unlinked, which is the safe default.

### 3.2 Approved production migration procedure

Production migrations are never run from a linked local checkout. The only approved path:

1. Get written owner approval naming the migration files and the production ref.
2. Take or confirm a backup: Supabase dashboard → Database → Backups, and record the timestamp.
3. Apply with an explicit, one-shot URL — no link, no `.env` reuse:

   ```
   SUPABASE_ACCESS_TOKEN=... pnpm exec supabase db push --dry-run \
     --db-url "postgresql://postgres.<prod-ref>:<password>@<prod-pooler>:5432/postgres"
   ```

   Review the plan, then run the same command without `--dry-run`.
4. Verify with `/api/v1/health` and one read-only query per changed object.
5. Record the run in `docs/orchestration/LEDGER.md`.

The production database password stays in `.env.production` and is never put into `.env.local`,
`.env.live-e2e`, CI secrets used by pull requests, or a chat transcript.

## 4. Secrets audit

| Check | Result |
|---|---|
| `.env.local` | staging credentials only; production removed |
| `.env.live-e2e` | staging credentials only; the production super-admin login, TOTP secret and owner/staff logins were removed |
| `.env.live-e2e` permissions | mode 600 |
| `.env.production` | unchanged, repository folder, plaintext as before (owner-held) |
| Git tracking of `.env*` files | only `.env.example` / `.env.production.example` placeholders |
| Service-role key / DB password in build output | 0 hits |
| Values printed in this report | none (names and hosts only) |

Exposure history and handling:

1. **Production super-admin password and TOTP secret** appeared in earlier tool output in this
   session. Both rotated: new 28-character password set through the GoTrue admin API
   (`HTTP 200`), the TOTP factor deleted, and the new password written to
   `~/.config/cosmo-ledger/production/credentials.env` (mode 600). Verified: a password-grant
   sign-in with the new password returns `HTTP 200`.
2. **Staging database password** appeared once in tool output while creating the project.
   `ALTER ROLE postgres PASSWORD` is refused on hosted Supabase
   (`permission denied to alter role` — only superusers may alter privileged roles), so the value
   must be reset in the dashboard (Project settings → Database → Reset database password) if the
   transcript is shared. Staging holds only synthetic data.
3. **Staging anon and service-role keys** appeared in the project-creation output. They are
   rotatable from Project settings → API keys.
4. `RELEASE_KEYSTORE_PASSWORD` / `RELEASE_KEY_PASSWORD` remain in `.env.local` in plaintext — a
   pre-existing condition, unrelated to the database split.

## 5. Credential rotation status

| Credential | Status |
|---|---|
| Production super-admin password | **rotated** (new value in owner-only file) |
| Production super-admin TOTP | **deleted**; the seat must re-enrol at `/admin/super/security` on next sign-in |
| Production centre owner / staff logins | untouched (they were not used by E2E) |
| Staging seat password + TOTP | created for staging, stored owner-side |
| Staging owner / staff passwords | created for staging, stored owner-side |
| Production service-role key, anon key, DB password | untouched |

**Action needed by the owner:** the production super admin now signs in with the new password and
is asked to set up a new authenticator factor. Until that is done, sign-in does not require a
second factor — that is expected after deleting the factor.

## 6. Test verification

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` | exit 0; `svelte-check` 0 errors, 0 warnings |
| Full suite | `pnpm test` | 31 files passed, 1 skipped; **343 passed, 10 skipped** |
| One DB file, reused database | `pnpm exec vitest run tests/db/schema.test.ts` | 23/23 passed |
| Playwright E2E | `pnpm test:e2e:isolated` | **26 passed, 3 skipped, 0 failed**, 2.6 min; stack stopped itself |
| Build | `pnpm build` | exit 0; no privileged value in the output |
| Staging sign-in | owner password grant via GoTrue | `HTTP 200` |
| Staging session | `GET /api/v1/auth/session` | `role=owner`, `centerCode=STG`, `active=true` |
| Staging read | `GET /api/v1/sync/pull` | `HTTP 200`, 5 methods, 1 rate profile, settings from staging |
| Staging seat 2FA | live sweep phase 1 against the staging-backed dev server | seat signed in with TOTP and reached the fleet dashboard |
| Staging CRUD (API) | `POST /api/v1/sync/push` `create_entry` | `status=ok`; pulled back net `69600`, commission `50400`, `active` |
| Staging CRUD (browser) | owner signs in, saves BDT 5,000 via `/entries/new`, reads `/ledger` | entry `E-202612-000002` listed; totals gross ৳6,200, net ৳3,538.50; ledger showed "Synced" |
| Staging upload / download | `receipts/upload` → `signed-url` → fetch | upload `HTTP 200`, signed URL `HTTP 200`, download `HTTP 200`, **byte-identical** (70 B PNG) |
| Offline and sync | covered by the E2E suite (`offline_sync`, outbox classification) | passed within the 26 |
| Production writes | — | none attempted; no destructive test ran against production |

`pnpm test` requires `pnpm db:start` first (the stack is stopped after an isolated E2E run).

### 6.1 Defects found and fixed during this round

| Defect | Fix |
|---|---|
| `scripts/bootstrap.ts` failed on a hosted target with `self-signed certificate in certificate chain` (the driver treats `sslmode=require` as `verify-full`) | new `bootstrapPoolConfig()` strips `sslmode` and sets `ssl: { rejectUnauthorized: false }`, matching `apps/web/src/lib/server/db.ts`; hosted bootstrap now succeeds |
| `pnpm test:e2e:isolated` inherited the developer's `BOOTSTRAP_CENTER_*` from `.env.local`, provisioned only `STG`, then failed with `E2E_FIXTURE_CENTER_CODE=RMP matched no center` | the runner now clears those names and sets `BOOTSTRAP_CENTER_CODE=''`, so the throwaway stack always gets its own MHK/RMP fixtures |
| `.env.local` values containing spaces or parentheses (`Staging Centre`, `Dhaka (synthetic)`) broke `source .env.local` and therefore any script that shells in | values are now quoted |
| `tests/db/schema.test.ts` unscoped owner demote raised `422 exactly_one_owner_required` on a reused `clt_test` | demote is scoped with `AND center_id = '<fixture centre>'` |
| `tests/db/seat_push_supersede.test.ts` asserted fixed `audit_log` counts; the table is append-only | counts are now deltas with `ORDER BY id DESC` (`at`/`id`, not `created_at`) |

### 6.2 Not verified

- Vercel Preview/Production environment scopes: no Vercel CLI and no token (§8).
- The full live sweep: it asserts production fixtures (`MHK`, `RMP` centres) and cannot pass on a
  one-centre staging project. Phase 1 (seat 2FA + fleet dashboard) did run and passed.

## 7. CI

Committed on branch `task/staging-separation` and pushed; draft PR #29 (`main` ← `task/staging-separation`)
was opened only to trigger the workflow, because it runs on `main` pushes and pull requests and
never on a bare branch push. **Nothing was merged.**

Run 49274793187 — **success** (4m26s). From its log:

| Check | Evidence |
|---|---|
| Pinned CLI | `supabase/setup-cli@v1` with `version: 1.207.0` |
| Its own stack | `Run supabase start --workdir e2e` → `Starting database...` |
| Unit + DB suite | `Test Files 31 passed | 1 skipped (32)`; `Tests 343 passed | 10 skipped (353)` |
| Stack stop | `Stopped supabase local development setup.` |
| Lint | warnings only (`console.warn/error/info` style rules) |

Nothing in the workflow depends on a developer's `.env.local`.

## 8. Outstanding issues

| # | Issue | Severity | Owner |
|---|---|---|---|
| 1 | Production super admin must re-enrol TOTP before the seat is protected again | **High** | Zia |
| 2 | **Vercel Preview and Development receive the production Supabase URL, anon key, service-role key and database URLs**, because each variable is one entry targeting `production`, `preview` and `development` together (§11.3). Any preview build can act on the production database | **High** | Zia: split the entries per environment |
| 3 | Staging database password and API keys transited the transcript; reset them in the dashboard if it is shared | Medium | Zia |
| 4 | CLI not linked to staging (needs `supabase login`) | Low | Zia (§3.1) |
| 5 | Staging runs Postgres 15.20, production 17.12; migrations are version-agnostic but this is not identical | Low | note only |
| 6 | Demo project `clt-demo` paused — the demo site is offline while staging exists | Low | Zia decides when to restore |
| 7 | `.impeccable/` scratch files still break `pnpm lint` locally (4 errors, no project source) | Low | add to `.gitignore` if approved |
| 8 | `tests/db` reuses fixed ids, so audit rows accumulate between runs | Low | rebuild `clt_test` occasionally |
| 9 | The "development database unchanged" guard in `isolated-stack.ts` is skipped with a printed note while `DATABASE_URL` is remote | Low | by design |

## 9. Backup verification (unchanged)

| File | Size | gzip | Restored | Content |
|---|---|---|---|---|
| `~/clt-local-backups/ledger-local-2026-12-14.sql.gz` | 166,395 B | OK | OK | 16 entries, 3 centres, 5 profiles, 4 rate profiles, 8 storage objects |
| `~/clt-local-backups/ledger_e2e-2026-12-14.sql.gz` | 121,632 B | OK | OK | 12 entries, 1 centre, 2 profiles |

The three unique MHK probe entries (2026-11-16, gross 100,000 poisha each: voided audit probe,
superseded seat probe, corrected active probe) were **not** imported into production or staging.

## 10. Approval requests

1. Re-enrol the production super admin's TOTP factor at `/admin/super/security`.
2. Check the Vercel dashboard: Production scope keeps the production values; Preview scope gets
   the staging values. No Vercel Production variable was changed by this work.
3. Decide when to restore `clt-demo` (needs a free slot, so staging must be paused or deleted).

## 11. Pre-merge verification (2026-12-14, after CI went green)

PR #29 is a draft, base `main`, head `task/staging-separation`, state `OPEN`, `MERGEABLE`.
**It was not merged.** Nothing below changed a Vercel setting, production data or the demo project.

### 11.1 Result of the ten checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Vercel project config and env scopes | **done** | Two projects: `payment-ledger-track` (`prj_A5hmfgP4GaF3uBKZ1LSn3hiRNmqQ`) and `payment-ledger-track-demo` (`prj_Yab0BJOTkppcl5sgU5xgXlQNEuvt`). Env inventory read from the Vercel API |
| 2 | Production uses the production Supabase project | **pass** | `SUPABASE_URL` and `PUBLIC_SUPABASE_URL` decrypt to `https://tobobydowcglgmpsrxui.supabase.co`; targets include `production` |
| 3 | Preview uses `cosmo-ledger-staging` | **FAIL** | Preview is in the target list of the same entries, so Preview also gets `tobobydowcglgmpsrxui`. No staging value exists in the project |
| 4 | No production service-role key or database password available to Preview | **FAIL** | `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` and `DIRECT_DATABASE_URL` each target `production`, `preview` and `development`. One entry serves all three, so Preview receives the production value |
| 5 | Local development uses staging only | **pass** | `.env.local`: production ref 0 occurrences, staging ref 3; local service-role key and anon key are byte-equal to the staging keys and not equal to the production ones; `DATABASE_URL` host is the staging pooler `aws-1-ap-northeast-1.pooler.supabase.com` |
| 6 | No production credentials in local files, tracked files, build output or logs | **pass** | production ref in `.env.live-e2e` 0, in `.env.local` 0; tracked files carry no values (only `.env.example` and `.env.production.example`; the refs in docs are public identifiers, not secrets); `test-results`, `apps/web/test-results`, `playwright-report-live`: 0 files with the production ref or service key; build output: 0 files with the production service key or database password. The production **URL** appears in the built bundle, which is public by design |
| 7 | Production administrator can enrol a new TOTP factor | **partly verified** | The seat exists (`super_admins=1`) with `totp_factors=0`; the enrol surface `apps/web/src/routes/(app)/admin/super/security/+page.svelte` exists and the production site is READY. Actual enrolment was **not** attempted, as instructed, so "enrolment succeeds" stays unproven until you do it |
| 8 | Rotation instructions for staging | **provided** | §11.5 |
| 9 | Demo project paused and not deleted | **pass** | `clt-demo` (`iqvkylawsjsbbhaugvjz`) status `INACTIVE`; it still exists with its database. Its Vercel project `payment-ledger-track-demo` still targets it, so its deployment now fails at the database |
| 10 | Git status and PR contents | **pass, with a scope note** | No credentials, backups or generated artifacts in the branch: the PR contains source, migrations, docs and `.env` examples only. Untracked secrets (`.env.local`, `.env.live-e2e`, `.env.production`) and artifacts (`test-results/`, `playwright-report-live/`, `apps/web/.impeccable/`, `.codex/`) stay out. **Scope note:** the branch was cut from `task/CLT-T-105-students-fee-receipts`, so PR #29 also shows that branch's commits (student fees, app-version notice). Merge it only after you are ready for those too |

### 11.2 Consequences of checks 3 and 4

Every preview deployment of `payment-ledger-track` — including the one built from this branch —
runs with the production Supabase URL and production service-role key. Two mitigations exist
today: the project keeps Vercel SSO protection on for all non-custom domains, and no preview URL
is public. Neither is a substitute for separation.

Not fixed here: splitting the entries means editing variables that also serve production, and the
instruction was not to change Vercel Production settings.

### 11.3 Exact Vercel fix (no production value is changed)

In `payment-ledger-track` → Settings → Environment Variables:

1. For each name below, add a **Preview-only** variable with the staging value, then edit the
   existing entry to remove `preview` (and `development` if you do not want local Vercel builds on
   production either). The production value itself stays as it is.

   | Name | Preview value source |
   |---|---|
   | `SUPABASE_URL`, `PUBLIC_SUPABASE_URL` | `https://cdesmsdogwlvsyhfcabt.supabase.co` |
   | `PUBLIC_SUPABASE_ANON_KEY` | staging anon key (`~/…/staging/credentials.env`) |
   | `SUPABASE_ANON_KEY` | same staging anon key (if it is still needed) |
   | `SUPABASE_SERVICE_ROLE_KEY` | staging service-role key |
   | `DATABASE_URL`, `DIRECT_DATABASE_URL` | staging pooler URL |

2. Leave `NODE_TLS_REJECT_UNAUTHORIZED` and `PUBLIC_DEMO_URL` alone.
3. Redeploy one preview and confirm the app signs in against staging (the login page shows the
   staging project, and `/api/v1/auth/session` answers).

The demo project `payment-ledger-track-demo` is separate and keeps pointing at `clt-demo`.

### 11.4 Outstanding user actions

| # | Action | Why |
|---|---|---|
| 1 | Re-enrol the production super-admin TOTP at `/admin/super/security` | the seat has no second factor since rotation (§5) |
| 2 | Split the Vercel variables as in §11.3 | previews currently hold production credentials |
| 3 | Decide the fate of the student-fee commits in PR #29 | the branch inherits them from its parent |
| 4 | Rotate the staging database password and API keys (§11.5) | they transited this transcript |
| 5 | Restore `clt-demo` only when a free slot exists | the demo site is offline while staging runs |

### 11.5 Rotating the staging database password and API keys (dashboard)

**Database password** — Dashboard → your project → **Database → Settings**
(`https://supabase.com/dashboard/project/cdesmsdogwlvsyhfcabt/database/settings`) → *Reset database
password*. Then update `DATABASE_URL` (and `DIRECT_DATABASE_URL` if you use it) in `.env.local` and
in `~/.config/cosmo-ledger/staging/credentials.env`, and in Vercel Preview once §11.3 is done. The
shared pooler can answer `28P01` for a short time after the reset; retrying with the new password
is the documented behaviour (Supabase KB, read 2026-12-14).

**API keys** — Dashboard → **Settings → API Keys**
(`https://supabase.com/dashboard/project/cdesmsdogwlvsyhfcabt/settings/api-keys/`).

- Supabase states that legacy `anon`, `service_role` and the legacy JWT secret **can no longer be
  rotated**; the supported path is the publishable/secret key pair. Staging already has a
  `default` publishable key and a `default` secret key from creation.
- Create a **new secret key** under *Publishable and secret API keys*, put it in
  `SUPABASE_SERVICE_ROLE_KEY` (`.env.local`, the owner-side credentials file, Vercel Preview), then
  delete/disable the old one.
- The legacy pair is retired together: disabling legacy keys deactivates `anon` and `service_role`
  at once, so switch the publishable key into `PUBLIC_SUPABASE_ANON_KEY` in the same change.
- Confirm afterwards: `GET /api/v1/auth/session` on local dev, and one receipt upload.

Both steps are staging-only and cost nothing.
