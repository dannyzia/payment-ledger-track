# Backup, Restore and Retention Runbook — dp Ledger Track

Last audited: 2026-12-04 on `task/CLT-T-094`. **One** recovery path
exists once the pipeline is green: the off-Supabase encrypted archive, copied by
rclone to Google Drive and pulled to the NAS. This plan has no managed backups.
§8 records the drills.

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
| Storage buckets | **`receipts` and `statements` exist and are empty.** The app created them; there are no objects yet |
| Off-Supabase archive | **None *at the time of this audit*.** Every scheduled run had failed and no repository secret was set. This row is now historical: the archive has been green since 2026-12-02T15:50 — see §8.3 and §8.4 |

Two consequences, both load-bearing:

1. **There is no hot path.** If the project is deleted, corrupted or inaccessible,
   the only way back is §3, and it can only work once a green nightly run exists.
   Do not plan an incident around PITR; it is not available here.
2. **An empty bucket is not a missing one.** Both buckets now exist with zero
   objects, so the archive records `objects: 0` and tar an empty tree. `bucket_absent`
   is reserved for a bucket that does not exist at all (§2.3).

Issue #4 `Nightly backup failed` was opened by the first failing run and commented
on by each one after it. It is **closed** (2026-12-04, `CLT-T-094`) because the
checklist in [`BACKUP_SETUP_CHECKLIST.md`](./BACKUP_SETUP_CHECKLIST.md) is done
and both the manual run `47054582215` and the scheduled run `47194835126` were
green (§8.4).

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
20:00 UTC (02:00 Asia/Dhaka), then `backup-verify.ts`, then `backup-prune.ts`.

### 2.1 Layout, and where it goes

Every destination receives the same three encrypted files and the manifest.

| Object | Contents |
|---|---|
| `daily/ledger_snapshot_<ts>.sql.gpg` | `public` schema, dumped with `--clean --if-exists` |
| `daily/auth_snapshot_<ts>.sql.gpg` | `auth` schema: users, identities, MFA factors and the `public.fn_auth_users_*` triggers |
| `daily/storage_bundle_<ts>.tar.gz.gpg` | **one** GPG file containing `storage/receipts/…` and `storage/statements/…` |
| `daily/manifest.json`, `daily/manifest_<ts>.json` | run record: destinations, file keys, SHA-256, sizes, storage buckets and object counts |

There is no plaintext storage tree on any remote. The receipts and statements
buckets hold customer PDFs, so the export tars the staged mirror and encrypts it
with the same passphrase as the dumps before anything is uploaded (§2.4).

Destinations are rclone remote paths from `BACKUP_REMOTES`, a comma-separated
list such as `gdrive:clt-backups,nas:clt-backups`. The rclone configuration comes
from one secret, `RCLONE_CONFIG_B64`, which the script writes to a `0600` file for
the length of the run and deletes in `finally`. It is never logged and never
printed.

### 2.2 Repository secrets (names and purpose only)

The workflow reads exactly these. Nothing else. There is no AWS destination
credential any more: `BACKUP_STORAGE_BUCKET`, `BACKUP_ACCESS_KEY_ID` and
`BACKUP_SECRET_ACCESS_KEY` are gone.

| Secret | Purpose |
|---|---|
| `PROD_DIRECT_DATABASE_URL` | Postgres URL, port **5432**. Direct (`db.<ref>.supabase.co`) or **Session pooler** (`aws-0-<region>.pooler.supabase.com`, user `<db-user>.<project-ref>`), with `?sslmode=require`. Should become `clt_backup_reader` — see §5. Port 6543 is refused: the Transaction pooler cannot `pg_dump` |
| `BACKUP_GPG_PASSPHRASE` | AES-256 passphrase for the two dumps **and** the storage bundle, fed to gpg on stdin. Store the same value in the password manager; without it the archive is unreadable |
| `BACKUP_REMOTES` | Comma-separated rclone remote paths. The job fails if **any** listed remote fails |
| `RCLONE_CONFIG_B64` | base64 of `rclone.conf`. Carries the Drive token and the NAS password: never paste it anywhere else |
| `BACKUP_STORAGE_SOURCE` | The **Supabase Storage S3 endpoint**: `https://<project-ref>.storage.supabase.co/storage/v1/s3`. Not a bucket path. Source only |
| `BACKUP_STORAGE_ACCESS_KEY_ID` | Supabase **Storage** S3 access key (Dashboard → Storage → S3 access keys). Reads `receipts` and `statements` only |
| `BACKUP_STORAGE_SECRET_ACCESS_KEY` | The matching Storage S3 secret |
| `BACKUP_STORAGE_REGION` | Optional. Defaults to `ap-southeast-1` |

Two repository **variables** control retention (§2.5): `BACKUP_PRUNE` (`off`
disables pruning) and `BACKUP_PRUNE_EXCLUDE` (remotes that must never be pruned).
In production **both are unset**: pruning runs, and there is nothing to exclude,
because `BACKUP_REMOTES` names only `gdrive:clt-backups` and the NAS is not an
rclone remote (§2.5, §6).

The database host is checked before `pg_dump`: GitHub's runners are IPv4-only, so
an IPv6-only direct host stops the run with
`database_host_ipv6_only: <host> resolves to IPv6 only … Use the Session pooler
string instead`. That is the intended remedy, not a broken secret.

### 2.3 The Storage source, and why it used to fail

`aws s3 sync` applies `--endpoint-url` to **both** sides of a sync, so one call
cannot copy from Supabase Storage into another service. The export:

1. probes `s3://receipts` and `s3://statements` at the Storage endpoint;
2. downloads each bucket into a 0700 temp directory with the Storage keys;
3. tars that directory and encrypts it as `storage_bundle_<ts>.tar.gz.gpg`.

The probe has three outcomes, and only one of them is quiet:

| Probe result | Meaning | Export | Run |
|---|---|---|---|
| bucket lists | it exists (even with zero objects) | objects copied and counted | succeeds |
| `NoSuchBucket` | it was never created: no uploads yet | recorded `bucket_absent: true`, 0 objects, with a warning | **succeeds** |
| anything else (`AccessDenied`, 401, 404 without a bucket name, connection refused, wrong endpoint) | unreadable, or deleted under you | no record written | **fails** with `storage_bucket_unreachable: <bucket> at <endpoint>` |

A bare 404 is deliberately *not* read as absent: a wrong endpoint path, a proxy
and a missing bucket all answer 404, and treating those as absent would archive
nothing while reporting success.

`backup-verify.ts` accepts a bucket recorded absent, and rejects the case that
matters: a bucket that held objects in the previous archive and is absent now.
The export stashes the manifest it replaces beside the current one
(`clt-backup-previous-manifest.json`) so the verifier can compare the two runs.

### 2.4 Publishing to every destination

1. The encrypted files and `manifest_<ts>.json` are staged in `daily/`.
2. `rclone copy` sends that directory to `<remote>/daily` on **each** remote.
3. `manifest.json` is copied last, so a destination that received today's dumps
   but not the pointer still reports the previous complete run instead of naming
   files that are not there.
4. Every remote is attempted even if an earlier one fails. The run then exits
   non-zero with `backup_remote_failed: <remote>: <reason>`; the workflow's failure
   issue quotes that line, so the issue names the destination.

`backup-verify.ts` then checks **each** remote independently: manifest present,
completed under 36 hours ago, both snapshots and the Storage bundle named in the
manifest, every named artifact present on that remote with a non-zero size, and
both required buckets recorded. One bad remote fails the run even when the others
are healthy — a second copy that has silently stopped receiving is exactly the
failure a single-destination check cannot see.

There is no `catch` around any of it: a failure exits non-zero with a named error
and the workflow goes red. The only `finally` deletes the temp directory and the
rclone config.

### 2.5 Retention (separate step, and switchable)

`scripts/ops/backup-prune.ts` runs after a successful upload. It keeps, per
remote:

- the **newest 30 nightly sets**;
- plus the **first set of each of the last 84 calendar months** (seven years).

Everything else is deleted. A "set" is the four files sharing one timestamp;
`manifest.json` is never deleted, because it is not part of a set.

Three guards, so pruning can never eat the last good copy:

1. It is a **separate workflow step**, so a failed export never reaches it.
2. `pruneRemote()` refuses a remote whose newest set is over 24 hours old, which
   also covers a manual run after a failed night.
3. `BACKUP_PRUNE=off` makes it a no-op, and `BACKUP_PRUNE_EXCLUDE` lists remotes
   to leave alone. **Leave `BACKUP_PRUNE_EXCLUDE` unset here.** The NAS is not an
   rclone remote and is not in `BACKUP_REMOTES`; CI never writes it, so the prune
   step cannot reach it. Naming `nas:clt-backups` would exclude a remote that does
   not exist and still leave the real pruning behaviour unchanged.

### 2.6 Local drill mode

Set `BACKUP_STORAGE_LOCAL_DIR` to a directory laid out as
`<dir>/<bucket>/<object>` as the stand-in for the Storage endpoint. The upload is
**not** skipped: point `BACKUP_REMOTES` at local rclone remotes so the same
publish code runs. A drill `rclone.conf`:

```ini
[drive]
type = local

[nas]
type = local
```

```bash
export BACKUP_REMOTES="drive:/tmp/clt-dr-drive/backups,nas:/tmp/clt-dr-nas/backups"
export RCLONE_CONFIG_B64=$(base64 -w0 /tmp/clt-dr-rclone.conf)
export BACKUP_STORAGE_LOCAL_DIR=/tmp/clt-dr-mirror
export BACKUP_MANIFEST_PATH=/tmp/clt-dr-manifest/manifest-local.json
export BACKUP_GPG_PASSPHRASE=<drill passphrase>
export DIRECT_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres?sslmode=disable"
npx tsx scripts/ops/backup-export.ts
npx tsx scripts/ops/backup-verify.ts
npx tsx scripts/ops/backup-prune.ts
```

Local Postgres has no TLS, so `sslmode=disable` is required; production keeps
`sslmode=require` and the script refuses to silently downgrade it.

## 3. Cold restore

Restore order matters: the `auth` dump creates triggers that call
`public.fn_auth_users_*`, and the `public` dump creates policies that call
`auth.uid()`. Neither can go first on its own.

1. Provision a new **PostgreSQL 17** database (Supabase project, or a local one).
   Not "15 or newer": the dumps are taken by a `pg_dump` 17 client against a
   17.12 server, and an older cluster rejects them on restore. The drill uses the
   `postgres:17` image for the same reason.
2. Fetch the archive from one destination. Drive is the copy CI writes; the NAS
   holds the same files, so either works:
   ```bash
   mkdir -p /tmp/clt-restore && cd /tmp/clt-restore
   rclone copy gdrive:clt-backups/daily ./daily
   cat daily/manifest.json        # read the timestamp and the file list
   ```
   `manifest.json` names the exact set that completed. Do not pick a file by
   `ls | tail`: `manifest_<ts>.json` sorts last and is not a dump.
3. Decrypt the two dumps. Decrypt the **ledger** file first; if it fails, stop:
   ```bash
   for f in ledger_snapshot auth_snapshot; do
     gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 -d \
       -o "/tmp/clt-restore/${f}.sql" "daily/${f}_<timestamp>.sql.gpg"
   done
   ```
4. Create the `auth` schema and the two functions the public policies need:
   ```sql
   CREATE SCHEMA IF NOT EXISTS auth;
   CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
   CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
   ```
5. Restore **public**:
   ```bash
   psql "$NEW_DATABASE_URL" -q -f /tmp/clt-restore/ledger_snapshot.sql
   ```
   Do **not** pass `-v ON_ERROR_STOP=1`. The dump is `--clean`, so it begins with
   `DROP POLICY … ON public.<table>` and `ALTER TABLE IF EXISTS`; in a fresh
   database those objects do not exist and the run would abort on the first
   harmless error. Expect a handful of `does not exist` lines in the preamble.
6. Restore **auth**, which replaces the stub functions with the real ones and
   re-creates the profile triggers:
   ```bash
   psql "$NEW_DATABASE_URL" -q -f /tmp/clt-restore/auth_snapshot.sql
   ```
   Images of this dump also create `auth` and its functions, so expect
   `relation … already exists` lines when restoring over a database that already
   has an auth schema. They are harmless; the row-count checks in §4 are the gate.
7. Re-apply the privilege model dropped by `--no-privileges`:
   ```sql
   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
   REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
   GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
   ```
8. Run the verification in §4. A restore that does not pass §4 is not a restore.
9. Storage: decrypt the bundle and put the objects back.
   ```bash
   cd /tmp/clt-restore
   gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 -d \
     -o storage_bundle.tar.gz "daily/storage_bundle_<timestamp>.tar.gz.gpg"
   tar -xzf storage_bundle.tar.gz          # creates ./storage/{receipts,statements}
   for bucket in receipts statements; do
     aws s3 sync "storage/${bucket}/" "s3://${bucket}" \
       --endpoint-url "https://<project-ref>.storage.supabase.co/storage/v1/s3" \
       --region ap-southeast-1
   done
   ```
   A bucket that is empty in the archive produces an empty or absent directory;
   that is correct, not a failed restore. An encryption failure here means the
   passphrase is wrong — stop, do not retry with another one.
   Then open one receipt and one statement in the app (`GET
   /api/v1/settlements/receipts/signed-url`). A 200 with a signed URL that
   downloads is the proof; listing a bucket is not.
10. Point the app at the restored project (§1 step 4) before it serves traffic.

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

The dump runs as `clt_backup_reader`, not `postgres`, **since 2026-12-02**. Until
that date it ran as `postgres`, the cluster superuser, where one leaked CI secret
would have meant `DROP TABLE` and a full read of every tenant. The read-only login
and the proof that it cannot write are below.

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
5. Set the repository secret `PROD_DIRECT_DATABASE_URL`. Either form works, port
   **5432**:
   - direct — `postgresql://clt_backup_reader:<password>@db.<ref>.supabase.co:5432/postgres?sslmode=require`
   - Session pooler — `postgresql://clt_backup_reader.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`

   Use the pooler form when the direct host is IPv6-only: the workflow's
   `database_host_ipv6_only` error says so explicitly.
6. Re-run the workflow manually.

The role gets `pg_read_all_data`, `default_transaction_read_only = on`, and
`BYPASSRLS`, with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`. The script
asserts those attributes: `403 role_not_read_only` if one of the elevated ones is
missing, and `403 role_cannot_dump` if `BYPASSRLS` is absent.

`BYPASSRLS` is not optional. Every tenant table has RLS enabled and forced, and
the policies read `auth.uid()`, so a plain `pg_read_all_data` member sees **zero
rows** — and `pg_dump` sets `row_security = off`, which fails outright with
`query would be affected by row-level security policy for table "entries"`.
Verified against production on 2026-12-02. The role is still read-only:
`default_transaction_read_only = on` refuses CREATE/INSERT/UPDATE/DELETE.

One more version note: `pg_dump` must be at least the server's major version.
Production is PostgreSQL 17, so a 16 client aborts with `server version
mismatch`; the workflow installs `postgresql-client-17` from PGDG for that
reason.

Note the Session pooler username format: `<db-user>.<project-ref>`, with a literal
dot. `clt_backup_reader` alone is the direct-connection form and the pooler will
reject it; the pipeline refuses a pooler URL whose user has no dot.

## 6. Seven-year retention, and the NAS copy

The archive now owns its own retention instead of an S3 lifecycle rule
(`backup-prune.ts`, §2.5): 30 nightly sets plus the first set of each of the last
84 months. 84 months is seven years; keeping the first of the month means a
month that backed up every night still leaves one dated copy for the audit trail
after its other nights age out.

The destinations, and who may delete what:

| Destination | Written by | Pruned by | Notes |
|---|---|---|---|
| `gdrive:clt-backups` | the GitHub job | the prune step | primary copy |
| the Synology NAS | Cloud Sync, pulling **from** Drive | **nobody** | not in `BACKUP_REMOTES`, so CI never writes or prunes it; Cloud Sync is one-way and keeps files deleted at the source |

**Synology Cloud Sync** (setup click-path in
[`BACKUP_SETUP_CHECKLIST.md`](./BACKUP_SETUP_CHECKLIST.md) §6b): Google Drive →
NAS, direction **Download remote changes only**, and the "remove at destination
when removed at source" option **off**. That last setting is what preserves the
NAS copy when retention prunes Drive.

**Btrfs snapshots** on the NAS share (checklist §6c) add local version history:
Snapshot Replication → Snapshots → the share → a daily schedule with a retention
count, plus one manual snapshot before the first sync. Snapshots live on the NAS
itself, so they protect against a bad sync or local deletion, not against losing
the NAS. They do not replace Drive, and Drive does not replace them.

There is no object lock and no immutability in either destination. A compromised
Drive token could delete the archive there; the NAS copy and its snapshots are the
answer to that, which is why they must never be pruned by CI.

## 7. Scheduled drills

`scripts/ops/restore-drill.ts` runs the same procedure from the first remote in
`BACKUP_REMOTES` into the scratch database `clt_restore_drill` (it refuses Studio
54323). It reads `daily/manifest.json`, restores the ledger and auth dumps,
decrypts and extracts the storage bundle, then asserts: all **20** public tables
present, zero write grants for `anon`/`authenticated`, `audit_log` still
append-only, non-zero `auth.users` / `auth.identities`, and a bundle that opens.
It writes `docs/orchestration/reports/RESTORE_DRILL_<timestamp>.json`. Run
quarterly.

```bash
export BACKUP_REMOTES="gdrive:clt-backups"
export RCLONE_CONFIG_B64=$(base64 -w0 ~/.config/rclone/rclone.conf)
export BACKUP_GPG_PASSPHRASE=...
export DRILL_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/clt_restore_drill?sslmode=disable"
npx tsx scripts/ops/restore-drill.ts
```

### 7.1 Proving the Storage restore, file by file

`scripts/ops/restore-from-remote.sh` is the interactive counterpart: it pulls the
set named by `daily/manifest.json`, asks for the passphrase with a silent prompt,
restores both dumps into a throwaway `postgres:17` container, and decrypts and
extracts the Storage bundle. A bare object count is not proof — an archive can
hold the right number of files with the wrong contents — so the script now prints
one line per extracted object:

```
    <sha256>  <bytes>  storage/receipts/<center-id>/<month>/<file>
    storage: 2 object(s), 1042 bytes
```

The lines are sorted, so the same two commands produce a diff-able pair:

```bash
# 1. the originals, from wherever the files were kept after upload
cd /path/to/originals && sha256sum -b <file> ... | sed 's|  \*|  |'
# 2. the restored copies
BACKUP_REMOTE='gdrive:clt-backups' KEEP_STORAGE=1 \
  KEEP_STORAGE_DIR=/tmp/clt-restored-storage \
  bash scripts/ops/restore-from-remote.sh
```

`KEEP_STORAGE=1` copies the extracted tree to `KEEP_STORAGE_DIR` (default: a fresh
`mktemp -d` directory, announced as `kept: <path>`) instead of deleting it with
the rest of the temp work directory. Without it the work directory is removed on
exit as before, and `KEEP_DRILL=1` still keeps only the Postgres container.

A byte-identical SHA-256 for every restored object is what makes §3 step 9 a
verified restore rather than an upload that appeared to work. A mismatch means
the bundle on that remote is wrong or the file changed after it was archived —
stop and use the other destination.

## 8. Drill record — 2026-12-01 (local only, AWS-era archive)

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

### 8.1 Empty-bucket drill — 2026-12-02 (local only)

The production project then had no buckets at all, so the export had to pass on a
night when there was nothing to archive. Local mode against `127.0.0.1:54322`,
four runs in sequence, archive in `/tmp/clt-drill-buckets`:

| Run | Setup | Result |
|---|---|---|
| A | `receipts/r1.pdf`, `statements/s1.pdf` in the mirror | export 0: 2 objects; verify 0: `backup fresh: ok (2 storage objects, 24 bytes, 0 absent bucket(s))` |
| B | both mirror buckets deleted (mirrors absent buckets) | export 0: manifest records both `bucket_absent: true`, 0 objects, warning; verify **1**: `backup_incomplete: storage bucket receipts is recorded absent, but the previous archive (…) contained 1 objects from it` |
| C | both still absent | export 0; verify 0: `backup fresh: ok (0 storage objects, 0 bytes, 2 absent bucket(s))` with a warning per bucket |
| D | fresh archive, no previous manifest, no buckets | export 0; verify 0 with both buckets warned absent |

Run B is the guard: the same command that accepts an empty project refuses to
accept a bucket that quietly lost its objects.

### 8.2 Two-destination rclone drill — 2026-12-02 (local only)

rclone v1.76.0 with two `type = local` remotes as stand-ins for Google Drive and
the NAS, plus a third `broken` remote pointing at `/proc/clt-nope` to prove the
failure path. Local Supabase `127.0.0.1:54322`, mirror holding `receipts/r1.pdf`
and `statements/s1.pdf`.

| Run | Setup | Result |
|---|---|---|
| A | export to `drive:` + `nas:` | exit 0: `Archive complete: 3 encrypted files (ledger, auth, storage bundle), 2 buckets (0 absent), 2 storage objects, published to 2 remote(s)`; 110,329 bytes across the three files |
| B | verify both | exit 0: `backup remote drive:… ok (3 encrypted artifacts, 110329 bytes, 0.0h old, 0 absent bucket(s))` and the same line for `nas:`; `backup fresh: ok on 2 remote(s)` |
| C | verify with `broken:` added | exit **1**: `backup remote broken:/proc/clt-nope: FAILED (backup_manifest_missing: rclone copyto exited with status 3)` then `backup_remote_failed: broken:/proc/clt-nope: …`. Drive was still reported healthy |
| D | export with `broken:` added | exit **1**: `backup_remote_failed: broken:/proc/clt-nope: rclone copy exited with status 1`; the rclone log names the four files it could not write. Drive had already received the set |
| E | 39 older sets fabricated on both remotes (165 files on Drive), `BACKUP_PRUNE_EXCLUDE=nas:…` | prune exit 0: `removing 36 file(s), keeping 128`. Drive went 165 → 129 files (`manifest.json` plus 32 kept sets); **NAS still 161** — untouched. `2026-10-24` and `2026-11-01` (first of the month) survived; `2026-11-02` was removed |
| F | `BACKUP_PRUNE=off` | exit 0: `prune: disabled by BACKUP_PRUNE=off`; nothing removed |
| G | restore from `drive:` into `clt_restore_drill` | exit 0: **PASSED** — 18/18 tables (the array then held 18 names; `CLT-T-095` extends it to 20), zero write grants, `audit_log` append-only, 5 users / 5 identities / 1 MFA factor, and the storage bundle decrypted and extracted with 2 objects. Report: `docs/orchestration/reports/RESTORE_DRILL_2026-12-02T08-02-41-013Z.json` |

Run G is the one that matters for the encrypted bundle: the receipts and
statements only exist inside `storage_bundle_<ts>.tar.gz.gpg`, and the drill is
not a pass unless that file decrypts and extracts. Run D is why the failure issue
is useful: the log line carries the remote name.

**Not covered by this drill:** the real Google Drive remote (no account here) and
the Synology Cloud Sync / snapshot steps, so the `drive.file` consent flow, token
persistence and Cloud Sync's deletion behaviour are unverified from this machine
(checklist §10). The local `type = local` backend exercises the same rclone
arguments without the provider.

**One honest caveat on run G:** the scratch database already contained a restored
copy from the previous drill, so the `auth` dump printed `relation … already
exists` lines (expected; see §3 step 6) rather than restoring into a virgin
database. The public dump is `--clean`, and every row-count assert is against the
live source, so this does not weaken the result — but it is not the same as a
first-ever restore.

### 8.3 Production restore drill — 2026-12-03 (first drill against the real archive)

Different from §8.1/§8.2: this one ran against the **production** archive on
Google Drive, not a local stand-in. Scratch database `clt_restore_drill` on a
Docker `postgres:17` container at `127.0.0.1:55432`, archive pulled from
`gdrive:clt-backups/daily`.

| Check | Result |
|---|---|
| Drill result | **`RESULT: PASS`** |
| Public tables in the restored database | 20 (counted with §4's query). The drill's own enumerated list holds **20** tables since `CLT-T-095`; on 2026-12-03, the day of this drill, it still held 18 |
| Row counts | `entries` 13, all in the DEMO centre (`MHK` 0, `RMP` 0), `audit_log` 51, `auth.users` 4 |
| Ledger dump decrypted | 364,518 bytes plaintext |
| Auth dump decrypted | 97,323 bytes plaintext |
| Storage bundle | decrypted and extracted, **0 objects** — both buckets exist and are empty (§0) |
| Write grants for `anon` / `authenticated` | zero |
| `audit_log` append-only | `UPDATE` rejected with `403 audit_log_is_append_only` |

The storage result is the expected one for an empty project, not a failed
extraction: the bundle opened and the `storage/` tree was there, it simply held
nothing.

### 8.4 Scheduled run — 2026-12-04 (02:20 Asia/Dhaka)

Run [`47194835126`](https://github.com/dannyzia/payment-ledger-track/actions/runs/47194835126),
`event: schedule`, branch `main`, started 2026-12-03T20:20:12Z and completed
`success` at 20:21:52Z (1m40s).

This is the run that matters for `CLT-R-033`: it is the first **scheduled** run on
the `RCLONE_CONFIG_B64` secret rotated on 2026-12-03 at 07:01 UTC, so it proves
the new Drive token survives a night without a human starting the job. Before it,
the schedule had failed six nights running (2026-11-26 to 2026-12-01) and had
passed once on 2026-12-02T15:50.

| Run | Event | Started (UTC) | Result |
|---|---|---|---|
| `47054582215` | `workflow_dispatch` | 2026-12-03 07:01 | success, 1m50s |
| `47194835126` | `schedule` | 2026-12-03 20:20 | **success, 1m40s** |

Both wrote a complete set to `gdrive:clt-backups/daily`; the 2026-12-03 set
(`2026-12-03T07-02-09-370Z`) is the one §8.3 restored.

### 8.5 Real-file test — 2026-12-05 (upload → backup → restore, per file)

The drills above restored an archive that the test had filled. This one starts
with a real upload: two generated files, each visibly stamped **"BACKUP TEST, not
a real receipt"**, posted through the live endpoint to the production **DEMO**
centre, then carried by the nightly job and restored back out of the bundle. It is
the first time the same bytes were traced through all three stages.

| Stage | Result |
|---|---|
| Upload | `POST /api/v1/settlements/receipts/upload` as the DEMO owner: **2 × HTTP 200**, both paths under the centre's own prefix |
| Objects in Storage | 2, sizes 17,761 and 24,401 bytes, `receipts` bucket still `public: false`, 0 storage policies |
| Round trip before backup | each object read back through `GET /api/v1/settlements/receipts/signed-url`; both sha256 identical to the originals |
| Backup run | [`47489463265`](https://github.com/dannyzia/payment-ledger-track/actions/runs/47489463265), `workflow_dispatch` on `main` @ `5872b10`, **success** in 1m47s |
| Manifest as published | `receipts`: **2 objects, 42,162 bytes** (= 17,761 + 24,401); `statements`: 0; three `.gpg` files: `ledger_snapshot_…sql.gpg`, `auth_snapshot_…sql.gpg`, `storage_bundle_…tar.gz.gpg` |
| Nothing plaintext on the remote | listing of `gdrive:clt-backups/daily` holds only `.gpg` archives and the run manifests — no `.sql`, `.tar.gz` or `.csv` in the clear |
| Restore, per file | `restore-from-remote.sh` printed **identical sha256** for both objects (`KEEP_STORAGE=1`) |
| Restore, ledger | **20** tables present, `entries` 13 (all DEMO), `audit_log` 51, `auth.users` 4 |

The two object keys, and what the restore printed for each:

| Object key (DEMO centre `10d31670-5f0e-40b3-ba15-17dc386a14b0`) | Bytes | SHA-256 |
|---|---|---|
| `10d31670-5f0e-40b3-ba15-17dc386a14b0/receipts/2026-12/34a0d0b6-532e-4e3c-bc92-8f550427bdb3.png` | 17,761 | `1d401c3616c32ba9cde0d52cbaf2e03687e2a7736f48e32fa8dec1f1d9c95ac5` |
| `10d31670-5f0e-40b3-ba15-17dc386a14b0/receipts/2026-12/caa3699f-024b-48f2-801d-4bd37d118f41.pdf` | 24,401 | `8726c63b93a022ca3aa4f904130592f4167f3d1a3a5b0d2095118d3d3b9d18a3` |

Both are the same values printed for the originals before upload, and the same
values the restore printed 30 minutes later out of
the `storage_bundle_2026-12-05T06-33-09-401Z.tar.gz.gpg` archive. The digest match
across all three stages is what makes this a verified archive rather than a count.

**The two test objects were deliberately left in place** in the production DEMO
centre, so a later drill can restore them again and compare. They are the only
objects in that bucket, they are labelled as tests, and the monthly demo reset
empties both buckets — so they do not outlive the demo data they belong to. The
manifest carries filenames, sizes and hashes; the files themselves exist only
inside the encrypted bundle.

**One honest limit:** the manifest is plaintext JSON by design (it names files and
hashes so a restore can verify them). It holds no ledger rows and no file
contents, which is why "nothing plaintext on the remote" refers to the data
archives, not to that pointer.

## 9. Weekly check — for the owner, five minutes

You do not need a terminal for this. Once a week, on the same day, compare the
newest file name in the two places the backup lives. That is the whole check.

**Where the two places are**

| Copy | How to open it |
|---|---|
| Google Drive (written by the nightly job) | <https://drive.google.com> → **My Drive** → `clt-backups` → `daily` |
| The NAS (pulled from Drive by Cloud Sync) | DSM → **File Station** → `homes/Zia/Drive/Digital_Papyrus_Gmail/clt-backups/daily` |

**What to do**

1. Open the Drive folder. Find the newest file whose name starts with
   `ledger_snapshot_`. The full name looks like
   `ledger_snapshot_2026-12-04T20-20-45-123Z.sql.gpg`: the date and time inside
   the name is when the backup ran, in UTC, so add six hours for Dhaka.
2. Open the NAS folder. Find its newest `ledger_snapshot_` file.
3. Compare the **names**, character by character — mainly the date and time. They
   should be identical.
4. Compare the **date in the name** with today. A backup within the last two days
   is healthy.

Do **not** compare the "Date modified" column. The NAS copy is always modified
later than the Drive copy, because that is when Cloud Sync downloaded it. Only the
name tells you when the backup actually ran.

**What each outcome means**

| What you see | What it means | What to do |
|---|---|---|
| Names identical, date within two days | Healthy. Nothing to do. | None |
| Drive has today's name, NAS has yesterday's | Normal timing: Cloud Sync has not run yet | Look again tomorrow morning. Only act if it is still a day behind after two mornings |
| NAS name is older than Drive's by more than two days | The NAS is not receiving. Your off-Google copy is stale | 1) DSM → **Cloud Sync**, read the task's status and last sync time. 2) Click **Sync now**, wait ten minutes, look again. 3) If still stale, open the task and check the remote folder is exactly `clt-backups` and the local path is exactly the one in the table above — a folder named `clt-backups (1)` means the task points at the wrong place. 4) If it reports an authorisation error, sign the Google account in again in Cloud Sync |
| Both copies are older than two days | The backup itself has stopped | Open GitHub → **Actions** → **Daily Off-Supabase Encrypted Backup** and read the newest run. A red run names its cause, and issue #4 `Nightly backup failed` quotes the log. The two usual causes are the Google app drifting out of **In production** (checklist §2c) and a changed database password (checklist §4) |
| The Drive folder has no files at all | The job has never succeeded since the folder was created, or the Drive app was replaced (checklist §2c) | Treat as "backup has stopped" above; do not create a new folder |
| Fewer than three `.gpg` files in a night's set | The set is incomplete; that night is not a usable backup | Treat as "backup has stopped". The archive is only usable when `ledger_snapshot`, `auth_snapshot` and `storage_bundle` share one timestamp, as `manifest.json` records |

**Two things never to do**

- Do not delete anything from either folder by hand. Retention is the job's own
  decision (§2.5), and the NAS keeps files that Drive has already pruned — that is
  the point of it.
- Do not turn on "remove files at the destination" in Cloud Sync. It is what would
  let a pruning night empty the NAS too (checklist §6b step 7).

If you ever cannot tell whether the backup is good, stop adding real entries and
ask for a restore drill (§7) rather than guessing.

## 9. Files that are not in the archive: student photos (2026-12-14)

The archive holds three parts, all of them database or storage objects that existed
before plan 024: `ledger_snapshot`, `auth_snapshot` and `storage_bundle`. The last one
covers the settlement-receipt bucket only.

Plan 024 adds an optional student photo in the private `student-photos` bucket. **These
photos are not backed up.** They are not in any part of the nightly set and the restore
drill does not check them.

Why not extend the drill now: a photo is a convenience for the counter, not a record of
money. A lost photo does not break a receipt, a report or a settlement, and the student
row keeps every field that matters (name, guardian, roll number). Extending the archive
and the drill to a second bucket is a real change to the backup script, the manifest and
the restore check, and it would ship without a drill against the real archive. That
belongs in its own task with its own drill.

Until then:

- Write down that a restored system returns every student row with `photo_path` set but
  no file behind it. The student screens show a placeholder, and nothing else changes.
- Do not describe the archive as a full backup of the centre's files.
- If Zia decides photos must survive a restore, open a task to add the bucket to
  `scripts/ops/backup-export.ts`, the manifest and `scripts/ops/restore-drill.ts`, and
  run a drill before anyone relies on it.
