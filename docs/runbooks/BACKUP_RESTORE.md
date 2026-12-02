# Backup, Restore and Retention Runbook — Cosmo Ledger Track

Last audited: 2026-12-02 on branch `fix/backup-pipeline`. **One** recovery path
is planned (the off-Supabase encrypted archive) and **none** exists today: this
plan has no managed backups. §8 records the drills.

## 0. Verified production state (2026-12-02)

Read-only, through the Supabase MCP, against the live project
(`tobobydowcglgmpsrxui`, "Kumon Ledger Track", `ap-northeast-1`, Postgres
17.12, 14 MB, 3 centres, 4 profiles, 54 devices, 13 entries).

| Fact | Evidence |
|---|---|
| Managed backups | **None.** `list backups` returns `backups: []` |
| PITR | **Disabled.** `pitr_enabled: false`. `walg_enabled: true` is WAL shipping for Supabase's own infrastructure, not a restore path you can invoke |
| Scheduled backups | **Not on this plan.** the backup-schedule endpoint answers HTTP 402 |
| Restore points | **None.** the restore-versions endpoint answers HTTP 400 |
| Storage buckets | **None exist.** `storage.buckets` is empty; the app creates `receipts` and `statements` on the first upload |
| Off-Supabase archive | **None.** every scheduled run has failed, and no repository secret is set |

Two consequences, both load-bearing:

1. **There is no hot path.** If the project is deleted, corrupted or inaccessible,
   the only way back is §3, and it can only work once a green nightly run exists.
   Do not plan an incident around PITR; it is not available here.
2. **The archive must tolerate empty buckets.** With no receipts and no statements
   uploaded yet, both buckets are absent, and the export records that instead of
   failing (§2.2). That is correct, not a gap: there is nothing to archive.

Issue #4 `Nightly backup failed` is open and has been commented on by each failed
run. It closes when the checklist in
[`BACKUP_SETUP_CHECKLIST.md`](./BACKUP_SETUP_CHECKLIST.md) is done and a run is
green.

## 1. Supabase managed backups: none on this plan

This section used to describe PITR as a second recovery path. **It is not one.**
Verified on 2026-12-02 (§0): no managed backups exist, PITR is off, the scheduled
backup endpoint refuses with 402 and there are no restore points. There are no
PITR steps to follow, because there is no PITR to invoke.

What this means in an incident:

- Do **not** open Dashboard → Database → Backups expecting a restore point. There
  will not be one, and time spent looking for it is time lost.
- Go straight to §3 (cold restore) with the most recent archive.
- If the archive does not exist either — the state today — the data is gone. That
  is `CLT-R-033`, and it is why the release gate in
  `docs/orchestration/RISKS.md` forbids real centre records before a green run
  and a verified restore.

If the plan is upgraded later, re-check and record it here before anyone relies on
it: Dashboard → Project Settings → **Billing** for the plan, then
**Database → Backups** for automatic backups and the PITR window. Supabase's own
backups live in the same account and the same provider as the project, so even
when they exist they are **not** an off-Supabase copy.

## 2. The off-Supabase archive

`scripts/ops/backup-export.ts`, run by `.github/workflows/daily-backup.yml` at
20:00 UTC (02:00 Asia/Dhaka).

| Object | Contents |
|---|---|
| `daily/ledger_snapshot_<ts>.sql.gpg` | `public` schema, dumped with `--clean --if-exists` |
| `daily/auth_snapshot_<ts>.sql.gpg` | `auth` schema: users, identities, MFA factors and the `public.fn_auth_users_*` triggers |
| `daily/manifest.json`, `daily/manifest_<ts>.json` | run record: file keys, SHA-256, sizes, storage buckets and object counts |
| `storage/receipts/…`, `storage/statements/…` | the two app buckets, mirrored from Storage |

### 2.1 Repository secrets (names and purpose only)

The workflow reads exactly these. Nothing else.

| Secret | Purpose |
|---|---|
| `PROD_DIRECT_DATABASE_URL` | Direct Postgres URL, port **5432** (the pooler cannot `pg_dump`), with `?sslmode=require`. Should become `clt_backup_reader` — see §5 |
| `BACKUP_GPG_PASSPHRASE` | AES-256 passphrase for both dumps, fed to gpg on stdin. Store the same value in the password manager; without it the archive is unreadable |
| `BACKUP_STORAGE_BUCKET` | Destination bucket for the archive (AWS S3) |
| `BACKUP_STORAGE_SOURCE` | The **Supabase Storage S3 endpoint**: `https://<project-ref>.storage.supabase.co/storage/v1/s3`. Not a bucket path |
| `BACKUP_STORAGE_ACCESS_KEY_ID` | Supabase **Storage** S3 access key (Dashboard → Storage → S3 access keys). Reads `receipts` and `statements` only |
| `BACKUP_STORAGE_SECRET_ACCESS_KEY` | The matching Storage S3 secret |
| `BACKUP_ACCESS_KEY_ID` | AWS access key for the **destination** bucket (put/`s3:ListBucket` on that bucket only) |
| `BACKUP_SECRET_ACCESS_KEY` | The matching AWS secret |
| `BACKUP_STORAGE_REGION` | Optional. Defaults to `ap-southeast-1` |

Two credential pairs are required. The Supabase Storage keys cannot write to AWS
and the AWS keys cannot list Supabase Storage; the previous single pair pointed
the sync at an S3 path the keys could not reach.

### 2.2 The Storage step, and why it used to fail

`aws s3 sync` applies `--endpoint-url` to **both** sides of a sync, so one call
cannot copy from Supabase Storage into an AWS bucket. The export now:
1. probes `s3://receipts` and `s3://statements` at the Storage endpoint;
2. downloads each existing bucket into a 0700 temp directory with the Storage keys;
3. uploads that directory to `s3://<BACKUP_STORAGE_BUCKET>/storage/<bucket>` with `--sse AES256`.

The probe has three outcomes, and only one of them is quiet:

| Probe result | Meaning | Export | Run |
|---|---|---|---|
| bucket lists | it exists | objects copied and counted | succeeds |
| `NoSuchBucket` | it was never created: no uploads yet | recorded `bucket_absent: true`, 0 objects, with a warning | **succeeds** |
| anything else (`AccessDenied`, 401, 404 without a bucket name, connection refused, wrong endpoint) | unreadable, or deleted under you | no record written | **fails** with `storage_bucket_unreachable: <bucket> at <endpoint>` |

A bare 404 is deliberately *not* read as absent: a wrong endpoint path, a proxy
and a missing bucket all answer 404, and treating those as absent would archive
nothing while reporting success.

`backup-verify.ts` accepts a bucket recorded absent, and rejects the case that
matters: a bucket that held objects in the previous archive and is absent now.
The export stashes the manifest it replaces beside the current one
(`clt-backup-previous-manifest.json`) so the verifier can compare the two runs.

There is no `catch` around any of it: a failure exits non-zero with a named error
and the workflow goes red. The only `finally` deletes the temp directory.

### 2.3 Local drill mode

Set `BACKUP_LOCAL_DIR` to write the whole archive to a directory instead of S3,
and `BACKUP_STORAGE_LOCAL_DIR` to a directory laid out as `<dir>/<bucket>/<object>`
as the stand-in for the Storage endpoint:

```bash
DIRECT_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres?sslmode=disable" \
BACKUP_GPG_PASSPHRASE=... BACKUP_LOCAL_DIR=/tmp/clt-archive \
BACKUP_STORAGE_LOCAL_DIR=/tmp/clt-storage-mirror \
npx tsx scripts/ops/backup-export.ts
```

Local Postgres has no TLS, so `sslmode=disable` is required; production keeps
`sslmode=require` and the script refuses to silently downgrade it.

## 3. Cold restore

Restore order matters: the `auth` dump creates triggers that call
`public.fn_auth_users_*`, and the `public` dump creates policies that call
`auth.uid()`. Neither can go first on its own.

1. Provision a new PostgreSQL 15+ database (Supabase project, or a local one).
2. Decrypt both dumps. Decrypt the **ledger** file first; if it fails, stop:
   ```bash
   for f in ledger_snapshot auth_snapshot; do
     gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 -d \
       -o "/tmp/${f}.sql" "daily/${f}_<timestamp>.sql.gpg"
   done
   ```
3. Create the `auth` schema and the two functions the public policies need:
   ```sql
   CREATE SCHEMA IF NOT EXISTS auth;
   CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
   CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
   ```
4. Restore **public**:
   ```bash
   psql "$NEW_DATABASE_URL" -q -f /tmp/ledger_snapshot.sql
   ```
   Do **not** pass `-v ON_ERROR_STOP=1`. The dump is `--clean`, so it begins with
   `DROP POLICY … ON public.<table>` and `ALTER TABLE IF EXISTS`; in a fresh
   database those objects do not exist and the run would abort on the first
   harmless error. Expect a handful of `does not exist` lines in the preamble.
5. Restore **auth**, which replaces the stub functions with the real ones and
   re-creates the profile triggers:
   ```bash
   psql "$NEW_DATABASE_URL" -q -f /tmp/auth_snapshot.sql
   ```
   Images of this dump also create `auth` and its functions, so expect
   `schema "auth" already exists` and two `function … already exists` errors.
6. Re-apply the privilege model dropped by `--no-privileges`:
   ```sql
   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
   REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
   GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
   ```
7. Run the verification in §4. A restore that does not pass §4 is not a restore.
8. Storage: upload `storage/<bucket>/…` back into the project's `receipts` and
   `statements` buckets with the Storage S3 keys:
   ```bash
   for bucket in receipts statements; do
     aws s3 sync "s3://<BACKUP_STORAGE_BUCKET>/storage/${bucket}/" "s3://${bucket}" \
       --endpoint-url "https://<project-ref>.storage.supabase.co/storage/v1/s3" \
       --region ap-southeast-1
   done
   ```
   Then open one receipt and one statement in the app (`GET
   /api/v1/settlements/receipts/signed-url`). A 200 with a signed URL that
   downloads is the proof; listing a bucket is not.
9. Point the app at the restored project (§1 step 4) before it serves traffic.

## 4. Post-restore verification

```sql
-- 20 tables, all present, counts compared with the pre-incident snapshot
SELECT table_name FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1;

-- RLS must be on for all 20 and the policies back
SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity;   -- expect 20
SELECT count(*) FROM pg_policies WHERE schemaname = 'public';            -- expect 18

-- auth: users, identities and MFA factors
SELECT (SELECT count(*) FROM auth.users),
       (SELECT count(*) FROM auth.identities),
       (SELECT count(*) FROM auth.mfa_factors);

-- append-only history survived the restore (must raise, not update)
UPDATE public.audit_log SET action = action
 WHERE id = (SELECT id FROM public.audit_log LIMIT 1);  -- ERROR: 403 audit_log_is_append_only
```

## 5. Read-only database role for the dump

The dump currently runs as `postgres`, the cluster superuser. One leaked CI
secret would then mean `DROP TABLE` and a full read of every tenant. Replace it.

SQL: [`docs/runbooks/backup_reader_role.sql`](./backup_reader_role.sql) — run it
**once**, on the project you are backing up, with the database owner password.
It is deliberately not in `supabase/migrations`: it creates a login and a
credential, which migrations must not own.

1. Generate a 32+ character password in your password manager.
2. Run it, passing the password as a psql variable so it never enters the SQL text
   or your shell history file:
   ```bash
   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 \
     -v backup_password='<generated>' \
     -f docs/runbooks/backup_reader_role.sql
   ```
3. Prove it reads: `psql "$DIRECT_DATABASE_URL" -U clt_backup_reader -c 'select count(*) from public.entries;'`
   and the same against `auth.users`.
4. Prove it cannot write: `psql "$DIRECT_DATABASE_URL" -U clt_backup_reader -c 'create table public.nope(id int);'`
   must fail with `cannot execute CREATE TABLE in a read-only transaction`.
5. Set the repository secret `PROD_DIRECT_DATABASE_URL` to
   `postgresql://clt_backup_reader:<password>@db.<ref>.supabase.co:5432/postgres?sslmode=require`
   and re-run the workflow manually.

The role gets `pg_read_all_data` and `default_transaction_read_only = on`, with
`NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`. The script
asserts those attributes and raises `403 role_not_read_only` if one is missing.

## 6. Seven-year retention on the backup bucket

The destination is **AWS S3** (the workflow calls `aws s3 cp --sse AES256` with no
custom endpoint, region `ap-southeast-1`). Confirm the bucket's account before
applying: this has not been executed from here and the bucket is **not
configured** — `manifest` uploads currently have no expiry rule at all.

`Days: 2557` is 7 years including leap days.

Console: S3 → the bucket → **Management** → **Lifecycle rules** → *Create lifecycle rule*
1. Name: `keep-7-years`.
2. Scope: *Apply to all objects in the bucket*. Tick the acknowledgement.
3. Lifecycle rule actions: **Expire current versions of objects** → **2557** days
   after object creation. If versioning is on, also **Permanently delete
   noncurrent versions** → 30 days after they become noncurrent (keeps aborted
   uploads from accumulating).
4. (Recommended, separate rule) **Transition current versions** to
   `Glacier Instant Retrieval` after 90 days, `Deep Archive` after 365 days. A
   restore drill needs the object within hours, so do not go below Instant
   Retrieval without checking retrieval time.
5. Save, then verify it is actually there.

CLI (same rule, written to a file and applied):
```bash
cat > lifecycle.json <<'JSON'
{
  "Rules": [
    {
      "ID": "keep-7-years",
      "Status": "Enabled",
      "Filter": { "Prefix": "" },
      "Expiration": { "Days": 2557 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 30 }
    }
  ]
}
JSON
aws s3api put-bucket-lifecycle-configuration \
  --bucket "$BACKUP_STORAGE_BUCKET" --lifecycle-configuration file://lifecycle.json
aws s3api get-bucket-lifecycle-configuration --bucket "$BACKUP_STORAGE_BUCKET"
```
Then confirm object-lock/versioning only if you need immutability against a
compromised key: `aws s3api get-bucket-versioning`. Object Lock cannot be added
to an existing bucket, so record that decision rather than assuming it.

## 7. Scheduled drills

`scripts/ops/restore-drill.ts` runs the same procedure against the destination
bucket into the scratch database `clt_restore_drill` (it refuses Studio 54323).
It reads `daily/manifest.json` and restores both the ledger and auth dumps, then
asserts: 18 expected tables present, zero write grants for `anon`/`authenticated`,
`audit_log` still append-only, and non-zero `auth.users` / `auth.identities`. It
writes `docs/orchestration/reports/RESTORE_DRILL_<timestamp>.json`. Run quarterly.

## 8. Drill record — 2026-12-01 (local only)

Environment: local Supabase (`127.0.0.1:54322`), branch `fix/backup-pipeline`.
Archive taken with the export script in local mode against the dev database
(3 centres, 16 entries, 5 auth users) and with two objects seeded into
`receipts` and `statements`. Restored into a **fresh** database
`clt_restore_drill` on the same local cluster.

| Check | Result |
|---|---|
| Archive | 2 encrypted dumps (66 KB ledger, 31 KB auth), 2 storage objects, manifest written |
| Table present | 20/20 |
| Row counts vs source, all 20 tables | **20/20 exact** (entries 16/16, audit_log 33/33, sync_ops 18/18, devices 69/69, profiles 5/5, statements 4/4) |
| RLS enabled / policies | 20 tables, 18 policies |
| `audit_log` append-only | `UPDATE` and `DELETE` both rejected with `403 audit_log_is_append_only` |
| auth restored | 5 users, 5 identities, 1 MFA factor; `encrypted_password` hash byte-identical to the source; `crypt(<known password>, encrypted_password)` returns true **in the restored database** |
| auth triggers | both `fn_auth_users_*` triggers present on `auth.users` |
| Storage | both archived PDFs uploaded back into their buckets and fetched through a signed URL: HTTP 200, 16 bytes, `%PDF` |

**How auth was handled, and its limit.** The restore puts the real `auth` schema
back, so account rows, password hashes and MFA factors survive. Password
verification was proved with `pgcrypto.crypt()` inside the restored database —
the same check GoTrue performs. GoTrue itself was **not** re-pointed at the
restored database in this drill (it is a container bound to `postgres`), so an
end-to-end sign-in against the restored copy was not executed. In a real
disaster the restored project has its own GoTrue, and the check above is what
makes sign-in work.

**Not covered by this drill:** the production S3 endpoint path (no `aws` CLI on
this machine and no bucket), so only the endpoint parsing, bucket probe and
two-phase argument construction are exercised by unit tests; PITR (no access;
§1 records that this plan has none).

### 8.1 Empty-bucket drill — 2026-12-02 (local only)

The production project has no buckets at all (§0), so the export has to pass on a
night when there is nothing to archive. Local mode against `127.0.0.1:54322`,
four runs in sequence, archive in `/tmp/clt-drill-buckets`:

| Run | Setup | Result |
|---|---|---|
| A | `receipts/r1.pdf`, `statements/s1.pdf` in the mirror | export 0: 2 objects; verify 0: `backup fresh: ok (2 storage objects, 24 bytes, 0 absent bucket(s))` |
| B | both mirror buckets deleted (mirrors absent buckets) | export 0: manifest records both `bucket_absent: true`, 0 objects, warning; verify **1**: `backup_incomplete: storage bucket receipts is recorded absent, but the previous archive (…) contained 1 objects from it` |
| C | both still absent | export 0; verify 0: `backup fresh: ok (0 storage objects, 0 bytes, 2 absent bucket(s))` with a warning per bucket |
| D | fresh archive, no previous manifest, no buckets | export 0; verify 0 with both buckets warned absent |

Run B is the guard: the same command that accepts an empty project refuses to
accept a bucket that quietly lost its objects. Verified in the same drill, not
argued: `tests/ops/backup-verify.test.ts` and `tests/ops/backup-export.test.ts`
cover the four cases without AWS.

The drill found one real defect, now fixed: with every bucket absent there is no
`storage/` directory in the temp archive, and the local-mode copy step threw
`ENOENT`, failing a run that should have passed. The copy is now skipped when
there is nothing to copy (§2.2 step 3).
