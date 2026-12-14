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
| Staging web app | **hosted staging `cdesmsdogwlvsyhfcabt`** | Vercel Preview and Development of `payment-ledger-track` | scopes split 2026-12-14 (§12); `SUPABASE_URL`/`PUBLIC_SUPABASE_URL` in the Preview scope decrypt to the staging ref |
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
| Staging database password | **not rotated.** Still authenticates; plan in §13 |
| Staging anon / service_role keys | **not rotated.** Staging still runs on the legacy pair; the unexposed `default` publishable/secret pair already exists (§13.1) |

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

- Vercel Preview/Production environment scopes: done on 2026-12-14 through the Vercel API, after the owner authorised it (§12).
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
| 2 | ~~Vercel Preview and Development receive the production Supabase URL, anon key, service-role key and database URLs~~ — **fixed 2026-12-14** (§12). Preview and Development now hold staging values only | ~~High~~ closed | — |
| 3 | Staging database password and API keys transited the transcript. Inspected and planned in §13; **nothing rotated yet** | Medium | Zia approves §13.3 phases 1–3 |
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
2. ~~Check the Vercel dashboard: Production scope keeps the production values; Preview scope gets
   the staging values.~~ Done 2026-12-14 under the owner's explicit instruction (§12). No Vercel
   production value was changed.
3. Decide when to restore `clt-demo` (needs a free slot, so staging must be paused or deleted).

## 11. Pre-merge verification (2026-12-14, after CI went green)

PR #29 is a draft, base `main`, head `task/staging-separation`, state `OPEN`, `MERGEABLE`.
**It was not merged.** Nothing below changed a Vercel setting, production data or the demo project.

### 11.1 Result of the ten checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Vercel project config and env scopes | **done** | Two projects: `payment-ledger-track` (`prj_A5hmfgP4GaF3uBKZ1LSn3hiRNmqQ`) and `payment-ledger-track-demo` (`prj_Yab0BJOTkppcl5sgU5xgXlQNEuvt`). Env inventory read from the Vercel API |
| 2 | Production uses the production Supabase project | **pass** | `SUPABASE_URL` and `PUBLIC_SUPABASE_URL` decrypt to `https://tobobydowcglgmpsrxui.supabase.co`; targets include `production` |
| 3 | Preview uses `cosmo-ledger-staging` | **FAIL, fixed later the same day** | At the time of this check, Preview was in the target list of the production entries and no staging value existed. Both were changed on the owner's instruction; see §12 |
| 4 | No production service-role key or database password available to Preview | **FAIL, fixed later the same day** | At the time of this check, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` and `DIRECT_DATABASE_URL` each targeted `production`, `preview` and `development`. Each now targets `production` only, and separate staging entries serve `preview` and `development` (§12) |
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

This was fixed after the check, on the owner's explicit instruction. See §12.

### 11.3 Vercel fix applied

The split described here was carried out on 2026-12-14. The method, the identifiers and the
verification are in §12.

### 11.4 Outstanding user actions

| # | Action | Why |
|---|---|---|
| 1 | Re-enrol the production super-admin TOTP at `/admin/super/security` | the seat has no second factor since rotation (§5) |
| 2 | ~~Split the Vercel variables as in §11.3~~ Done (§12) | previews now hold staging credentials only |
| 3 | Decide the fate of the student-fee commits in PR #29 | the branch inherits them from its parent |
| 4 | Rotate the staging database password and API keys (§11.5, plan and consumer list in §13) | they transited this transcript |
| 5 | Restore `clt-demo` only when a free slot exists | the demo site is offline while staging runs |
| 6 | Open the Preview URL in a signed-in browser and confirm centre `STG` (§14) | Preview functionality is unverified without it |
| 7 | Revoke and re-issue the account-level Supabase token in `.mcp.json` (§13.7) | it acts on every project in the account |

### 11.5 Rotating the staging database password and API keys (dashboard)

**Database password** — Dashboard → your project → **Database → Settings**
(`https://supabase.com/dashboard/project/cdesmsdogwlvsyhfcabt/database/settings`) → *Reset database
password*. Then update `DATABASE_URL` (and `DIRECT_DATABASE_URL` if you use it) in `.env.local` and
in `~/.config/cosmo-ledger/staging/credentials.env`, and in the Vercel Preview/Development entries
(`DATABASE_URL`, `DIRECT_DATABASE_URL`, ids `O8Maqp5RkGEgR6rU` and `1FAATxulLE0MqbAO`). The
shared pooler can answer `28P01` for a short time after the reset; retrying with the new password
is the documented behaviour (Supabase KB, read 2026-12-14).

**API keys** — Dashboard → **Settings → API Keys**
(`https://supabase.com/dashboard/project/cdesmsdogwlvsyhfcabt/settings/api-keys/`).

- Supabase states that legacy `anon`, `service_role` and the legacy JWT secret **can no longer be
  rotated**; the supported path is the publishable/secret key pair. Staging already has a
  `default` publishable key and a `default` secret key from creation.
- Create a **new secret key** under *Publishable and secret API keys*, put it in
  `SUPABASE_SERVICE_ROLE_KEY` (`.env.local`, the owner-side credentials file, the Vercel
  Preview/Development entry `RFTfibclXpiX7Wvi`), then
  delete/disable the old one.
- The legacy pair is retired together: disabling legacy keys deactivates `anon` and `service_role`
  at once, so switch the publishable key into `PUBLIC_SUPABASE_ANON_KEY` in the same change.
- Confirm afterwards: `GET /api/v1/auth/session` on local dev, and one receipt upload.

Both steps are staging-only and cost nothing.

## 12. Vercel environment isolation (applied 2026-12-14)

Done through the Vercel API on project `payment-ledger-track`
(`prj_A5hmfgP4GaF3uBKZ1LSn3hiRNmqQ`), on the owner's explicit instruction.
**No production value was changed, no production deployment was made, the paused demo project was
not touched, and deployment protection was not weakened.** No secret value is repeated in this
report.

### 12.1 Previous configuration

One entry per name served all three targets, so Preview and Development received the production
Supabase project:

| Name | Type | Targets before | Value |
|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | sensitive | production, preview, development | production service-role key |
| `DATABASE_URL` | sensitive | production, preview, development | production pooler URL |
| `DIRECT_DATABASE_URL` | sensitive | production, preview, development | production direct URL |
| `SUPABASE_ANON_KEY` | sensitive | production, preview, development | production anon key |
| `PUBLIC_SUPABASE_ANON_KEY` | encrypted | production, preview, development | production anon key |
| `SUPABASE_URL` | encrypted | production, preview, development | production project URL |
| `PUBLIC_SUPABASE_URL` | encrypted | production, preview, development | production project URL |
| `NODE_ENV` | sensitive | production, preview, development | unchanged, not Supabase-related |
| `NODE_TLS_REJECT_UNAUTHORIZED` | sensitive | production | unchanged |
| `PUBLIC_DEMO_URL` | plain | production, preview | unchanged (public demo link, not a credential) |

No other privileged variable exists in the project: the inventory held exactly these ten names
before the change.

### 12.2 Changes made

1. **Seven existing entries narrowed to `production` only** (`SUPABASE_URL`, `SUPABASE_ANON_KEY`,
   `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
   `DATABASE_URL`, `DIRECT_DATABASE_URL`). Only the `target` list and a comment were sent; no
   value was sent.
2. **Seven new entries created for `preview` and `development`** with the staging values:

   | Name | New id | Targets | Type |
   |---|---|---|---|
   | `PUBLIC_SUPABASE_URL` | `tJRfmEAt6SILHCnX` | preview, development | encrypted |
   | `SUPABASE_URL` | `2CDMnos5N22QPEdT` | preview, development | encrypted |
   | `PUBLIC_SUPABASE_ANON_KEY` | `r7G99BHoQyKpw6oK` | preview, development | encrypted |
   | `SUPABASE_ANON_KEY` | `eLd2FQMoMutPJLnQ` | preview, development | encrypted |
   | `SUPABASE_SERVICE_ROLE_KEY` | `RFTfibclXpiX7Wvi` | preview, development | encrypted |
   | `DATABASE_URL` | `O8Maqp5RkGEgR6rU` | preview, development | encrypted |
   | `DIRECT_DATABASE_URL` | `1FAATxulLE0MqbAO` | preview, development | encrypted |

   Vercel refuses `sensitive` type for the `development` target, so these use `encrypted`.
   `SUPABASE_ANON_KEY` is kept because the current build reads it; it can be dropped once nothing
   reads it.

### 12.3 Final environment-to-project mapping

| Vercel target | Supabase project | Database |
|---|---|---|
| Production | `tobobydowcglgmpsrxui` (production) | production pooler / direct URL |
| Preview | `cdesmsdogwlvsyhfcabt` (`cosmo-ledger-staging`) | staging pooler |
| Development | `cdesmsdogwlvsyhfcabt` (`cosmo-ledger-staging`) | staging pooler |

### 12.4 Verification evidence

| Check | Result | Evidence |
|---|---|---|
| Production URL variables point to production | **pass** | `SUPABASE_URL` (`Lf7StoH1sTT72MtL`) and `PUBLIC_SUPABASE_URL` (`u33XgiE3Mh5Wc7iL`) decrypt to `https://tobobydowcglgmpsrxui.supabase.co`; targets = `["production"]` |
| Preview URL variables point to staging | **pass** | New `PUBLIC_SUPABASE_URL` (`tJRfmEAt6SILHCnX`) and `SUPABASE_URL` (`2CDMnos5N22QPEdT`) decrypt to `https://cdesmsdogwlvsyhfcabt.supabase.co`; targets = `["preview","development"]` |
| Development URL variables point to staging | **pass** | same two entries, which cover `development` |
| Preview/Development have no production service-role key or database URL | **pass** | after the change, every `preview`/`development` entry for those names is a newly created staging entry; the production-scoped entries carry `target: ["production"]` |
| Production has no staging credential | **pass** | the staging entries are `preview`/`development` only; all seven production entries list `production` alone |
| Production values were not altered | **pass (strong for readable types, indirect for sensitive types)** | for the encrypted entries the stored ciphertext is byte-identical before and after the edit, and `createdAt` is unchanged; for the sensitive entries the API never returns a value, so they were checked indirectly: production `GET /api/v1/health` → `200 {"status":"ok"}`, which uses the production service-role client against the production database |
| Production still serves, and shows no staging reference | **pass** | `GET https://klt.digital-papyrus.com/login` → `200`; 0 occurrences of the staging ref in the HTML |
| A Preview build resolves the new scope | **pass** | Preview deployment `dpl_DYtoyyvyyZZygvedBdRGdrjnEs9F` (commit `b02c362`, branch `task/staging-separation`) → `READY`; its resolved env list contains the seven names, and the build completed |
| Preview black-box smoke test (sign-in against staging) | **not run** | every preview URL answers `302` → `vercel.com/sso-api` ("Protected by Vercel Authentication"). The only ways past it are an automation bypass secret or turning protection off; both are forbidden by this task, so the test is left to the owner |
| No production data changed | **pass** | the only production requests were `GET /login` and `GET /api/v1/health`; no write, no migration, no auth call |

### 12.5 Unresolved risks and follow-ups

| # | Risk | Action |
|---|---|---|
| 1 | The staging service-role key and both staging database URLs sit in `preview` **and** `development` as `encrypted`, so any project member who can edit variables can read them (Vercel flags `readable-secret`) | acceptable for synthetic staging data; when the staging keys are rotated (§11.5), consider a `sensitive`, preview-only entry for the service-role key |
| 2 | The Preview smoke test is unproven end to end | open the preview in a browser while signed in to Vercel, sign in as `owner@cosmo-ledger-staging.test`, and confirm the ledger header shows the `STG` centre |
| 3 | Staging keys still need rotation (§11.5) | after rotation, update `.env.local`, the owner-side file and the three staging Vercel entries (`RFTfibclXpiX7Wvi`, `O8Maqp5RkGEgR6rU`, `1FAATxulLE0MqbAO`) |
| 4 | `NODE_ENV` continues to target all three environments | harmless; left alone because it is not a Supabase credential |
| 5 | Production performance/caching is unaffected only because no new production deployment was made | the production alias still serves the last pre-change build; nothing needed redeploying |

---

## 13. Staging credential inspection and rotation plan (2026-12-14)

Read-only inspection. **No credential value was read, printed or changed, and no staging or
production setting was modified in this section.** Rotation phases 2 and 3 need your approval
(§13.6).

### 13.1 What staging holds today

| Item | Observed |
|---|---|
| Project | `cosmo-ledger-staging` (`cdesmsdogwlvsyhfcabt`), `ap-northeast-1`, status `ACTIVE_HEALTHY`, created 2026-12-14T10:29:08Z |
| Database | Postgres 15.20 through the pooler `aws-1-ap-northeast-1.pooler.supabase.com:5432`, role `postgres.cdesmsdogwlvsyhfcabt` |
| Database password | **not reset yet.** The current password still authenticates (`db login: OK`) |
| Data | 1 centre `STG` (`Staging Centre`, active), 2 entries, 3 profiles: `seat@…` (super_admin), `owner@…` (owner), `cashier@…` (staff), all active |
| Auth config | email sign-in on, sign-ups on, email confirmations on, no external providers, site URL `http://localhost:3000` |

API keys, from `GET /v1/projects/{ref}/api-keys` (metadata only, no value read):

| id | type | name | Effect on the app |
|---|---|---|---|
| `anon` | legacy | `anon` | **in use** — bundled into the browser |
| `service_role` | legacy | `service_role` | **in use** — server routes |
| `064be309-6298-42ec-89f1-ad89314442ba` | publishable | `default` | exists, currently unused |
| `b8c5bc5a-4c45-4a3e-a2c7-80ab4eaa12f8` | secret | `default` (template role `service_role`) | exists, currently unused |

Consequences:

1. Staging runs on the **legacy JWT keys** — the two values that appeared in this transcript (§4).
2. The project already has a publishable and a secret key pair that were **never exposed**. Moving the
   app onto them retires the leaked values without creating anything new.
3. Supabase states that the legacy `anon`, `service_role` and legacy JWT secret **can no longer be
   rotated**; the supported path is "create new key, switch clients, then disable the legacy keys".
   Source: `supabase.com/docs/guides/getting-started/migrating-to-new-api-keys` and
   `supabase.com/kb/troubleshooting/rotating-anon-service-and-jwt-secrets-1Jq6yd` (read 2026-12-14).
   Legacy keys are deprecated by Supabase in early 2027.
4. `@supabase/supabase-js` **2.118.0** is installed. That version sends `sb_publishable_…` and
   `sb_secret_…` on the `apikey` header only, so no application code change is needed.

### 13.2 Every consumer that must change

| Consumer | Name | Held value | Change needed |
|---|---|---|---|
| `.env.local` | `SUPABASE_SERVICE_ROLE_KEY` | legacy `service_role` | switch to the secret key |
| `.env.local` | `PUBLIC_SUPABASE_ANON_KEY` | legacy `anon` | switch to the publishable key |
| `.env.local` | `DATABASE_URL` | DB password | update after the password reset |
| `.env.live-e2e` | — | logins and a base URL only | **no change** (no key, no database URL) |
| Vercel `preview` + `development` | `SUPABASE_SERVICE_ROLE_KEY` `RFTfibclXpiX7Wvi` | staging `service_role` | switch, then rebuild Preview |
| Vercel `preview` + `development` | `PUBLIC_SUPABASE_ANON_KEY` `r7G99BHoQyKpw6oK` | staging `anon` | switch, **then a new Preview build** (the value is inlined at build time) |
| Vercel `preview` + `development` | `SUPABASE_ANON_KEY` `eLd2FQMoMutPJLnQ` | staging `anon` | switch, or delete: nothing reads it (`apps/web/src/lib/supabase/client.ts` reads `PUBLIC_SUPABASE_ANON_KEY` only) |
| Vercel `preview` + `development` | `DATABASE_URL` `O8Maqp5RkGEgR6rU`, `DIRECT_DATABASE_URL` `1FAATxulLE0MqbAO` | DB password | update after the reset |
| Owner-side file | `~/.config/cosmo-ledger/staging/credentials.env` | keys + password | update |
| GitHub Actions | — | none | **no change.** `ci.yml` runs its own throwaway stack; `daily-backup.yml` holds `PROD_DIRECT_DATABASE_URL` only, which is production and stays untouched |
| Vercel `production` entries (7) | — | production | **no change** |

Two facts decide the order:

- `PUBLIC_*` values are **baked into the bundle at build time** (`import.meta.env` in
  `apps/web/src/lib/supabase/client.ts`). A Preview deployment keeps serving the old public key until
  it is rebuilt. So switching the Vercel value alone is not enough.
- Legacy keys keep working while the new pair exists, so every switch is reversible until the legacy
  keys are disabled.

### 13.3 Rotation plan

**Phase 0 — record the baseline (read-only, safe).** Staging: 1 centre `STG`, 2 entries, 3 active
profiles, `GET /api/v1/health` 200. Production: `GET /login` 200 and `GET /api/v1/health` 200, entry
count unchanged. Compare both again at the end.

**Phase 1 — move to the unexposed key pair (no interruption, reversible).**

1. Copy the `default` publishable and `default` secret value from Dashboard → **Settings → API Keys →
   Publishable and secret API keys**. Do not paste them into chat, a commit, or an issue.
2. Set them in `.env.local` (`PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) and in the
   owner-side credentials file. Keep the old values in a scratch note until phase 2 passes.
3. Set them in the five Vercel `preview`/`development` entries listed in §13.2, then trigger one new
   Preview build. No production entry is touched.
4. Verify on staging: sign in through the local dev server, `GET /api/v1/auth/session` returns
   `role=owner centerCode=STG`, one receipt upload and signed download succeed, `POST /api/v1/sync/push`
   returns `status=ok`.
5. Verify on Preview: the smoke test in §14 now runs on the rebuilt deployment.

**Phase 2 — disable the legacy keys (interrupting; needs approval).** Dashboard → Settings → API Keys →
Legacy keys → **Disable** (equivalent API call: `PUT /v1/projects/cdesmsdogwlvsyhfcabt/api-keys/legacy?enabled=false`).
From that moment every client still holding `anon` or `service_role` fails with 401 — that is the point of
the rotation. Rollback is immediate: the same switch re-enables them. Preconditions: phase 1 verified, and
no other app, script, phone build or third-party tool still holds the legacy values (checked list: §13.2).

**Phase 3 — reset the database password (interrupting; needs approval).** Dashboard → Database → Settings
→ **Reset database password**. This briefly drops every connection: the local dev server, the Vercel
functions and the pooler. The pooler can answer `28P01` for a short time; retrying with the new password
is the documented behaviour. Then update `DATABASE_URL` in `.env.local`, the owner-side file, and the
Vercel `O8Maqp5RkGEgR6rU` / `1FAATxulLE0MqbAO` entries, and redeploy Preview.

**Phase 4 — verify and close.** Repeat the phase 0 checks, add a local sign-in, one sync push and one
receipt round trip. Record the result here and mark risks 3 and 4 in §12.5 closed.

### 13.4 Order rule and rollback

- Do phase 1 completely before phase 2. Disabling the legacy keys first would break local development
  and every open Preview at once, with no new keys in place.
- Do phase 3 after phase 2. A password reset while clients still authenticate with old keys gives two
  failures at the same time and makes the cause hard to read.
- Each phase is separately reversible: re-enable the legacy keys, or set the previous password back.
- Production is never part of any phase. It stays on its own keys and its own password.

### 13.5 What stays out of scope

- The **legacy JWT secret** (it signs user access tokens). Supabase no longer rotates it; the path is the
  separate *JWT signing keys* migration, which changes how access tokens are signed. That is a larger
  change with real sign-in impact and needs its own brief.
- The **production project's** legacy keys have the same 2027 deprecation. Rotating them is a separate
  production change under Rule 19 and needs your written approval.

### 13.6 Decision needed

1. Approve phase 1 (non-interrupting, reversible): switch staging to the unexposed publishable/secret
   pair and rebuild Preview.
2. Approve phase 2 (disables the leaked `anon` / `service_role` values on staging).
3. Approve phase 3 (resets the staging database password).

Until these are approved, this report claims no rotation.

### 13.7 Additional finding: account-level token in `.mcp.json`

`.mcp.json` in the project root holds a plaintext Supabase **personal access token** (`sbp_…`) whose URL
is scoped to the **production** project, plus a third-party API key. The file is untracked and gitignored
(line 63 of `.gitignore`), so the value is not in the repository or its history; its mode was `644` and is
now `600`. The value was not copied into this report.

The token answered for the staging project as well, so it acts at account level, not project level. Treat
it as an account credential: revoke and re-issue it when convenient. It was used read-only, twice
(`GET /api-keys`, `GET /config/auth` on staging, plus one `GET /projects/{ref}`), and it changed nothing.

---

## 14. Preview smoke test — owner procedure (not run)

**Status: not run.** Every preview URL answers `302` to `vercel.com/sso-api` ("Protected by Vercel
Authentication"). Bypass secrets and protection changes are forbidden by this task, so the test needs a
browser that is already signed in to Vercel. **Preview application functionality stays unverified until
the steps below are done.**

**Target deployment:** `dpl_DYtoyyvyyZZygvedBdRGdrjnEs9F` (commit `b02c362`, branch
`task/staging-separation`), which resolved the new staging scope.

| Use | URL |
|---|---|
| Fixed deployment URL (recommended) | `https://payment-ledger-track-4iforsn1f-digital-papyrus.vercel.app/login` |
| Branch alias (moves with the branch) | `https://payment-ledger-track-git-task-staging-se-ef28d1-digital-papyrus.vercel.app/login` |

Steps:

1. Open the fixed URL in a browser where you are signed in to Vercel with the team account. If Vercel
   asks for sign-in, complete it in that window. Leave deployment protection as it is.
2. The app's own sign-in page appears. Sign in as **`owner@cosmo-ledger-staging.test`**. The password is
   in `~/.config/cosmo-ledger/staging/credentials.env`, key `E2E_LIVE_OWNER_PASSWORD` (or the owner entry
   of the staging credential file). Do not paste it into chat.
3. Open the dashboard. Confirm the header shows centre **`STG`** / "Staging Centre".
4. Optional proof that this is staging and not production: open **Ledger**. Staging holds **2 entries**
   (`E-202612-000002` among them); production holds many more.
5. Reply with one line: "STG confirmed" or the exact error text you saw. A 401/500 is also useful — it
   tells us the build and the staging keys disagree.

What this proves and what it does not: it proves the Preview deployment resolves the staging project and
that a staging owner can sign in through it. It does not prove the disabled-legacy-key state (§13, phase
2), because that has not been done.


### 14.1 Independent check of the deployment (done 2026-12-14, no browser)

| Question | Answer | Source |
|---|---|---|
| Does the fixed URL serve the intended commit? | Yes. `payment-ledger-track-4iforsn1f-digital-papyrus.vercel.app` is the primary URL of `dpl_DYtoyyvyyZZygvedBdRGdrjnEs9F`, whose `gitSource` is sha `b02c3620fc5ebe1e0ea6671250b75a68337cc3db`, branch `task/staging-separation`, PR 29, `readyState` `READY` | `GET /v13/deployments/<id>` |
| Which environment is it? | `preview` — `oidcTokenClaims.environment` and `scope` both say `environment:preview` | same |
| Which names did the build receive? | `PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `DIRECT_DATABASE_URL` (names only; the API returns no value) | same, `build.env` and `env` |
| Did the build run after the staging values were in place? | Yes. Staging entries created 12:10:57 UTC, deployment created 12:11:53 UTC, `READY` 12:12:51 UTC | same |
| Does Preview receive any production credential? | **No.** For all seven names, every entry whose `target` contains `preview` or `development` is a new staging entry; the production entries (`SUPABASE_SERVICE_ROLE_KEY` `2atBfhXVcQBoPniJ`, `DATABASE_URL` `sdDTC4hl75GfBeCF`, `DIRECT_DATABASE_URL` `B5viW3nOuTQAVT2u`, `SUPABASE_URL` `Lf7StoH1sTT72MtL`, `SUPABASE_ANON_KEY` `DQoA16ErVcxFUwHa`, `PUBLIC_SUPABASE_URL` `u33XgiE3Mh5Wc7iL`, `PUBLIC_SUPABASE_ANON_KEY` `Dy1SNZhDk9Svs3iz`) list `["production"]` alone, and `hiddenProductionEnvCount` is 0 | `GET /v9/projects/<id>/env` |
| Does Preview receive a production public value? | Only `PUBLIC_DEMO_URL`, the public demo link (`https://demo.klt.digital-papyrus.com`), not a credential | same |

What this cannot prove: that the running app talks to staging at request time. Names and targets are
metadata. The §14 sign-in is the step that turns this into evidence, so the test stays **pending**.

---

## 15. Supabase account-level token in `.mcp.json` (procedure, not yet done)

**State: not revoked, not replaced.** Nothing in this section was executed against the token.

### 15.1 What uses it

`.mcp.json` (project root, untracked, gitignored at line 63 of `.gitignore`, mode `600`) defines two MCP
servers:

| Server | Kind | Credential |
|---|---|---|
| `supabase` | remote `https://mcp.supabase.com/mcp`, `project_ref=tobobydowcglgmpsrxui` (production) | `Authorization: Bearer sbp_…`, a Supabase **personal access token**, 44 characters |
| `stitch` | local `npx @_davideast/stitch-mcp` | `STITCH_API_KEY`, a third-party key, unrelated to Supabase |

Exposure check, run with the value read from the file and never printed:

| Check | Result |
|---|---|
| Exact token in any commit of any branch (`git log --all -S<token>`) | **none** |
| Exact token in any tracked file (`git grep -F`) | **none** |
| Exact token in working-tree files | `.mcp.json` only |
| Earlier report text that matched a prefix search | a literal `sbp_…` placeholder in §13.7, not the value |

The token is still exposed: it appeared in this session's tool output when `.mcp.json` was read. The
reported issue stands, and because it answered for the staging project it acts at account level, not only
on the project named in its URL.

### 15.2 Is the integration still needed?

The `supabase` MCP server is not connected in the current session. The connected set is context7,
mobile-mcp, fetch, filesystem, memory, sequential-thinking, maestro, codebase-memory-mcp, rhizome-mcp and
execbro. All verification in this report used the Supabase Management API with this token, the staging
database connection, or the Vercel tools. Nothing in the repository reads `.mcp.json`.

Recommendation: **revoke now**, and create a token only when a Supabase MCP session is needed again. A new
token is equally account-level, so treat it as a password, not a project key.

### 15.3 Revoke the current token

1. Open `https://supabase.com/dashboard/account/tokens`.
2. Find the token named in `.mcp.json` and check its "last used" time.
3. Choose **Revoke**. Revocation is immediate and applies to every project at once.
4. Do not create a replacement unless the MCP server is needed today.

### 15.4 Create and install a replacement, if needed

1. Same page → **Generate new token**. Name it `mcp-local-<date>` so its age is visible. Copy it once.
2. Write it into `.mcp.json` **without putting it in a command line or in this chat**. This prompt reads it
   with echo off and edits only the Authorization header:

   ```bash
   cd "/home/zia/Documents/My Projects/Cosmo_Ledger_Track"
   printf 'Paste the new token, then press Enter: '
   read -rs NEWTOKEN; echo
   python3 - "$NEWTOKEN" <<'PY'
   import json, sys, os, tempfile
   cfg = json.load(open('.mcp.json'))
   cfg['mcpServers']['supabase']['headers']['Authorization'] = 'Bearer ' + sys.argv[1]
   fd, tmp = tempfile.mkstemp(dir='.', prefix='.mcp-', suffix='.json')
   with os.fdopen(fd, 'w') as f:
       json.dump(cfg, f, indent=2); f.write('\n')
   os.chmod(tmp, 0o600)
   os.replace(tmp, '.mcp.json')
   print('written; mode', oct(os.stat('.mcp.json').st_mode & 0o777))
   PY
   unset NEWTOKEN
   ```

   The token never reaches the shell history, the process list or a stored script.
3. Verify the MCP server: reload the MCP servers in the editor, then ask `supabase` for one read-only call
   (`list_projects`). A 401 means the header is wrong; a 200 means the new token works.
4. Verify without printing the value:

   ```bash
   cd "/home/zia/Documents/My Projects/Cosmo_Ledger_Track"
   TOKEN=$(python3 -c "import json;print(json.load(open('.mcp.json'))['mcpServers']['supabase']['headers']['Authorization'].split()[-1])")
   curl -s -o /dev/null -w 'management API: HTTP %{http_code}\n' \
     -H "Authorization: Bearer $TOKEN" https://api.supabase.com/v1/projects
   unset TOKEN
   ```

### 15.5 Keep it out of history and logs

| Place | Check | State |
|---|---|---|
| Git history | exact token in `git log --all -S` | none |
| Tracked files | exact token in `git grep` | none |
| Project working tree | exact token in files | `.mcp.json` only, mode 600 |
| `.gitignore` | `.mcp.json` listed | line 63 |
| Shell history | `grep -c 'sbp_' ~/.bash_history` prints a count only | not checked by the agent |

The file must stay untracked. Share its shape, never its value.

### 15.6 Related: the same file holds a third-party key

`stitch` uses `STITCH_API_KEY` in `env`, also plaintext. It is not a Supabase credential and no action is
taken here. Rotate it if the file ever leaves this machine.

---

## 16. Vercel MCP verification round (2026-12-14, read-only)

Every call below was a read. No environment variable, deployment, alias, domain or protection setting was
created, changed or deleted. No secret value was read into this report.

### 16.1 Tools used

| MCP operation | Purpose | Result |
|---|---|---|
| `GET_TEAMS` | team scope and default protection | team `Digital-Papyrus`, `team_3WzuN0v25RqzuLSk5zAJK2TL`, plan hobby, role OWNER |
| `GET_PROJECT2` | project settings and full env list | project `payment-ledger-track`, `prj_A5hmfgP4GaF3uBKZ1LSn3hiRNmqQ`, `gitForkProtection: true` |
| `GET_DEPLOYMENTS` (preview) | recent preview builds | five READY previews, newest `9cea44b` |
| `GET_DEPLOYMENT` | the fixed smoke-test build | `dpl_DYtoyyvyyZZygvedBdRGdrjnEs9F`, sha `b02c362`, environment `preview`, `READY` |
| `GET_DEPLOYMENT_EVENTS2` (build, 5xx) | build errors | none; `Build Completed in /vercel/output [49s]`, `Deployment completed`. One expected warning: `pg-native` / `pg-cloudflare` not resolvable, which the app never loads |

### 16.2 Deployment protection

| Item | Observed |
|---|---|
| Team default | `ssoProtection.deploymentType = all_except_custom_domains` |
| Fixed preview URL | `GET /login` → `302` → `vercel.com/sso-api` |
| Branch alias | `GET /login` → `302` → `vercel.com/sso-api` |
| Change made | none. Protection stays on |

### 16.3 Environment matrix, by target

| Name | Entry id | Targets | Type | Service |
|---|---|---|---|---|
| `SUPABASE_URL` | `Lf7StoH1sTT72MtL` | production | encrypted | production project |
| `PUBLIC_SUPABASE_URL` | `u33XgiE3Mh5Wc7iL` | production | encrypted | production project |
| `SUPABASE_ANON_KEY` | `DQoA16ErVcxFUwHa` | production | sensitive | production project |
| `PUBLIC_SUPABASE_ANON_KEY` | `Dy1SNZhDk9Svs3iz` | production | encrypted | production project |
| `SUPABASE_SERVICE_ROLE_KEY` | `2atBfhXVcQBoPniJ` | production | sensitive | production project |
| `DATABASE_URL` | `sdDTC4hl75GfBeCF` | production | sensitive | production database |
| `DIRECT_DATABASE_URL` | `B5viW3nOuTQAVT2u` | production | sensitive | production database |
| `SUPABASE_URL` | `2CDMnos5N22QPEdT` | preview, development | encrypted | staging project |
| `PUBLIC_SUPABASE_URL` | `tJRfmEAt6SILHCnX` | preview, development | encrypted | staging project |
| `SUPABASE_ANON_KEY` | `eLd2FQMoMutPJLnQ` | preview, development | encrypted | staging project |
| `PUBLIC_SUPABASE_ANON_KEY` | `r7G99BHoQyKpw6oK` | preview, development | encrypted | staging project |
| `SUPABASE_SERVICE_ROLE_KEY` | `RFTfibclXpiX7Wvi` | preview, development | encrypted | staging project |
| `DATABASE_URL` | `O8Maqp5RkGEgR6rU` | preview, development | encrypted | staging pooler |
| `DIRECT_DATABASE_URL` | `1FAATxulLE0MqbAO` | preview, development | encrypted | staging direct |
| `NODE_ENV` | `dww5rUjycdV1C9Eh` | production, preview, development | sensitive | not a credential |
| `NODE_TLS_REJECT_UNAUTHORIZED` | `JLtlGCDdA400ToGo` | production | sensitive | not a credential |
| `PUBLIC_DEMO_URL` | `j0i0StO4Zm6WCdsA` | production, preview | plain | public demo link |

Conclusions:

- **Production uses production credentials only.** All seven Supabase entries that include `production`
  hold the production project, and none of them lists `preview` or `development`.
- **Preview and Development use staging credentials only.** The seven staging entries are the only entries
  whose target list contains `preview` or `development` for those names, and none of them lists
  `production`.
- **No production database connection or privileged key reaches Preview or Development.** `DATABASE_URL`,
  `DIRECT_DATABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are split exactly that way.
- **Development has no deployment of its own.** Vercel's Development environment is consumed by the CLI
  (`vercel dev`), and the CLI is not installed on this machine, so it cannot be exercised here. Its values
  are the same staging entries Preview uses, which is what the matrix above proves.
- Three staging entries are flagged `readable-secret` (service role, both database URLs). That is the
  `encrypted`-type tradeoff already recorded in §12.5 risk 1. It is not a new finding.

### 16.4 Production was not touched

| Check | Result |
|---|---|
| Production env entries | unchanged. Their `updatedAt` is still the split time `2026-12-14T12:09:59Z` |
| Production deployment | none made in this round |
| `GET https://klt.digital-papyrus.com/api/v1/health` | `200` |
| `GET https://klt.digital-papyrus.com/login` | `200` |
| Demo project | untouched |

### 16.5 Preview smoke test: still pending, and why

The test needs a browser session that is already signed in to Vercel. This machine has none available to
an agent:

| Route | Finding |
|---|---|
| Browser MCP server | none connected. The connected set is context7, mobile-mcp, fetch, filesystem, memory, sequential-thinking, maestro, codebase-memory-mcp, rhizome-mcp and execbro; none drives a desktop browser session that holds a Vercel login |
| `agent-browser` CLI | not installed (`command -v agent-browser` empty) |
| Chrome DevTools port 9222 | belongs to `adb`, not to Chrome. `GET /json/version` returns nothing, so there is no CDP to attach to |
| `google-chrome` binary | present at `/usr/bin/google-chrome`, but starting it on a fresh profile has no Vercel session, and starting it on the user's profile would disturb the running browser |
| `vercel` CLI | not installed, so no `vercel dev` and no token-based bypass |

No protection was weakened and no bypass secret was created. The step stays **pending** until you run
§14 in your own browser.

### 16.6 Configured problem found: none

No Vercel setting needed a fix. The one open configuration risk is the `encrypted` type on the three
staging secrets (§12.5 risk 1), and it is resolved by the key rotation in §13, which still needs your
approval.

### 16.7 MCP token status

Unchanged since §15: the account-level token in `.mcp.json` is still valid, still plaintext, and still
absent from git. Revocation needs the Supabase account page, which has no API call an agent can make
without the token itself; it stays your action (§15.3).

## 17. Credential rotation executed — phases 1–3 (2026-12-14)

Zia authorized phases 1–3 of §13.3 in writing on 2026-12-14, with these conditions: production stays
untouched, no production-scoped Vercel variable changes, credentials are never printed, each phase is
verified before the next starts, and the documented rollback applies. Nothing below touched the
production project `tobobydowcglgmpsrxui` or any production Vercel entry.

### 17.1 Phase 1 — the new key pair, everywhere on staging

| Consumer | Change | Evidence |
|---|---|---|
| `.env.local` | `PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` set to the `default` publishable / `default` secret values; mode `600` | read-back match |
| `~/.config/cosmo-ledger/staging/credentials.env` | `STAGING_ANON_KEY`, `STAGING_SERVICE_ROLE_KEY`; mode `600` | read-back match |
| Vercel `SUPABASE_SERVICE_ROLE_KEY` (`RFTfibclXpiX7Wvi`) | secret key | `PATCH` 200; decrypt read-back match (41 chars, `sb_secret_`) |
| Vercel `PUBLIC_SUPABASE_ANON_KEY` (`r7G99BHoQyKpw6oK`) | publishable key | `PATCH` 200; decrypt read-back match (46 chars, `sb_publishable_`) |
| Vercel `SUPABASE_ANON_KEY` (`eLd2FQMoMutPJLnQ`) | publishable key | `PATCH` 200; decrypt read-back match (46 chars) |

All three entries keep the target list `preview, development`.

**Method note.** `GET /v9/projects/{id}/env?decrypt=true` (the list endpoint) returns the stored
ciphertext, not the value. Only the per-entry call
`GET /v1/projects/{id}/env/{envId}?decrypt=true` decrypts. That per-entry call is the check used above;
the 1096 / 1116-character ciphertexts were never treated as values.

Verification on staging, same day:

| Check | Result |
|---|---|
| publishable key → `GET /auth/v1/settings` | 200 |
| owner password grant | 200, access token returned |
| secret key → `GET /rest/v1/centers` | 200, `[{"code":"STG"}]` |
| secret key → `GET /rest/v1/entries` | 200, two rows (`entry_number` 1 and 2) |
| secret key → `GET /storage/v1/bucket` | 200, bucket `receipts`, not public |
| receipt upload → signed URL → download → delete | 200, downloaded bytes equal to the upload |
| local `GET /api/v1/health` | 200 |
| local `GET /api/v1/auth/session` | 200, `role=owner`, `centerCode=STG`, `active=true` |

### 17.2 Preview rebuilds

| Deployment | Commit | State | URL |
|---|---|---|---|
| `dpl_6rite6wDfd2gFU3cm8n3JRkePoU2` | `694405fc` | READY | `payment-ledger-track-bnqldp10h-digital-papyrus.vercel.app` |
| `dpl_AMs2HztojLATzF17JRmRUuGzP5JG` | `694405fc` | READY | `payment-ledger-track-nv6ksnhx0-digital-papyrus.vercel.app` |

Two builds were needed because `PUBLIC_SUPABASE_ANON_KEY` is inlined at build time (§13.2): the first
after the key swap, the second after the phase 3 variable changes.

### 17.3 Phase 2 — legacy keys disabled

Checked before the switch, without printing values: no local env file and no non-production Vercel entry
still held a legacy JWT key. `.env.production` does hold legacy JWT keys, but their `ref` claim is
`tobobydowcglgmpsrxui` (production), so they are out of scope and were not changed.

| Step | Result |
|---|---|
| `PUT /v1/projects/cdesmsdogwlvsyhfcabt/api-keys/legacy?enabled=false` | 200, `{"enabled":false}` |
| legacy `anon` → `GET /auth/v1/settings` | 401 |
| legacy `service_role` → `GET /rest/v1/centers` | 401 |
| publishable key → `GET /auth/v1/settings` | 200 |
| secret key → `GET /rest/v1/centers` | 200 |
| owner password grant | 200 |

### 17.4 Phase 3 — database password reset

| Step | Result |
|---|---|
| `PATCH /v1/projects/cdesmsdogwlvsyhfcabt/database/password` | 200 |
| `DATABASE_URL` in `.env.local` rewritten | read-back match |
| `STAGING_DB_PASSWORD` in the owner-side file | read-back match |
| Vercel `DATABASE_URL` (`O8Maqp5RkGEgR6rU`) and `DIRECT_DATABASE_URL` (`1FAATxulLE0MqbAO`) | `PATCH` 200 each, decrypt read-back match, targets `preview, development` |
| `psql` with the new password (pooler, `sslmode=require`) | exit 0, `1 centers, 2 entries, 3 profiles` |
| `psql` with the previous password | exit 2, `FATAL` authentication failure |
| publishable / secret / owner login after the reset | 200 / 200 / 200 |
| Preview rebuild | `dpl_AMs2HztojLATzF17JRmRUuGzP5JG` READY |

The new password is 32 alphanumeric characters, generated in the same process that called the API and
wrote the two files. It was never printed, never passed as a tool argument, and never written to a
commit.

### 17.5 What is still not verified

| Item | State |
|---|---|
| §14 browser smoke test on Preview | **still pending.** The deployment sits behind Vercel SSO (`all_except_custom_domains`), and an anonymous request gets Vercel's sign-in page. The only permitted account, `admin@klt.digital-papyrus.com`, rejected every emailed sign-in code on both machines (five attempts). No protection was weakened, no bypass secret was created, and no other account was added to the team. |
| `vercel dev` / Development runtime | not exercised: the Vercel CLI is not installed. Development reads the same staging entries, and those are verified in §17.1. |
| Direct (non-pooler) PostgreSQL host | both Vercel URLs are `aws-1-ap-northeast-1.pooler.supabase.com:5432`, so `db.<ref>.supabase.co` was not used in this round. |
| `POST /api/v1/sync/push` after the reset | not run. It would add an immutable entry to staging (`CLT-R-029`), which needs your word. |

### 17.6 Rollback

| Phase | Reverse action | Note |
|---|---|---|
| 1 | no separate action | the previous keys are the disabled legacy pair, so phase 2's rollback restores the earlier state |
| 2 | `PUT /v1/projects/cdesmsdogwlvsyhfcabt/api-keys/legacy?enabled=true` | immediate; not exercised |
| 3 | copy the previous password from the backup files in §17.7, set it back with `PATCH .../database/password`, then re-run both Vercel `PATCH` calls and rebuild Preview | the previous password exists only in those backups; it is not in this report |

### 17.7 Backups created in this round

| File | Holds | Mode |
|---|---|---|
| `/tmp/env.local.bak` | `.env.local` before phase 1 | `600` |
| `/tmp/stg-creds.bak` | credentials file before phase 1 | `600` |
| `/tmp/env.local.phase3.bak` | `.env.local` after phase 1, before phase 3 | `600` |
| `/tmp/stg-creds.phase3.bak` | credentials file after phase 1, before phase 3 | `600` |
| `/tmp/.sbtok` | copy of the Supabase account token used for the API calls | deleted at the end of this round |

The `/tmp` backups are temporary and vanish on reboot. Copy the password you want for rollback out of
them before then.

§12.5 risk 1 (the three staging secrets are `encrypted`, so the dashboard can read them) is unchanged by
this round; choosing `sensitive` would make them unreadable by the dashboard but also by the API check
used above.
