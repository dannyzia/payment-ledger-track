# Backup Setup Checklist — Cosmo Ledger Track

Owner: Zia. Written 2026-12-02. This is the click-path that turns
`CLT-R-033` (no working backup) from open to resolved. It contains **no secret
values**: you collect each one and put it somewhere safe, then paste it into
GitHub. Nothing here is executed by an agent.

Read [`BACKUP_RESTORE.md`](./BACKUP_RESTORE.md) §0 first: the production project
currently has **no** managed backup and **no** PITR, so the archive this
checklist sets up is the only recovery path that will exist.

Work top to bottom. Steps 1–6 collect six secrets and two optional ones; step 7
puts them in GitHub; step 8 proves the pipeline; step 9 is the release gate.

> Every menu path below was written from the current Supabase and AWS consoles
> but not clicked through from this machine (§10 lists what is unverified). If a
> label differs, the thing you are looking for is named in the step.

---

## 1. Generate the archive passphrase

1. Open your password manager and create an entry named
   `CLT off-Supabase backup`.
2. Generate a **32+ character** random password. This is the AES-256 passphrase
   for both dumps.
3. Store it in that entry. **Do not** write it in this repo, a shell history, or
   a chat. If it is lost, every archive becomes unreadable; if it leaks, the
   archive is not private.
4. Keep the entry name in the runbook (not the value): the secret name later is
   `BACKUP_GPG_PASSPHRASE`.

## 2. Direct Postgres connection string (port 5432)

The nightly dump must not go through the connection pooler, which cannot run
`pg_dump`.

1. Supabase Dashboard → select the **Kumon Ledger Track** project.
2. **Project Settings** (gear, bottom left) → **Database**.
3. Find **Connection string** and choose the **Direct connection** tab (the URI
   begins `postgresql://postgres.…` and ends `:5432/postgres`; the *Session
   pooler* / *Transaction pooler* tabs are 6543 and are wrong here).
4. Append `?sslmode=require` if it is not already present.
5. If the database password is not on screen, **Reset database password** on the
   same page (this invalidates the old one everywhere it is used — check Vercel
   first) and store the new password with the URL.
6. Better, and what `BACKUP_RESTORE.md` §5 asks for: replace `postgres` with the
   read-only login `clt_backup_reader` before setting the secret, so one leaked
   CI secret cannot drop a table. That is a separate step (run
   `docs/runbooks/backup_reader_role.sql`); the URL shape is
   `postgresql://clt_backup_reader:<password>@db.<project-ref>.supabase.co:5432/postgres?sslmode=require`.
7. Secret name later: `PROD_DIRECT_DATABASE_URL`.

## 3. Supabase Storage over S3, and its keys

The archive copies the `receipts` and `statements` buckets through Supabase
Storage's S3-compatible endpoint. That protocol has to be enabled and its keys
generated; the project's API keys do not work for it.

1. Dashboard → the project → **Project Settings** → **Storage** (on some
   accounts it is **Storage → S3 access keys**; the panel is the one that
   mentions *S3 protocol* and *access key*).
2. Enable the **S3 protocol** / *S3 access keys* if it is off.
3. Note the **endpoint** shown there. It has the shape
   `https://<project-ref>.storage.supabase.co/storage/v1/s3` and the project ref
   is the subdomain of your project URL. This is `BACKUP_STORAGE_SOURCE` — an
   endpoint, **not** a bucket path. The pipeline refuses an `s3://…` value.
4. Create a **new access key** and copy both halves immediately; the secret is
   shown once.
5. The key only needs to read the two buckets. If the console offers scopes,
   grant read/list on `receipts` and `statements` and nothing else. Do not reuse
   the project's `service_role` key for this.
6. Store: **access key id** → `BACKUP_STORAGE_ACCESS_KEY_ID`, **secret** →
   `BACKUP_STORAGE_SECRET_ACCESS_KEY`.
7. Optional: the S3 region for this endpoint. Leave `BACKUP_STORAGE_REGION`
   unset unless the console names a region other than `ap-southeast-1`.

## 4. The destination AWS bucket

In the AWS account that will hold the archive, region **ap-southeast-1**
(Singapore, same region family as the Supabase project in Tokyo, and cheap
egress between them).

1. AWS Console → **S3** → **Create bucket**.
2. Name: `cosmo-ledger-backups-prod` (any globally unique name; record it).
3. Region: **Asia Pacific (Singapore) ap-southeast-1**.
4. **Block all public access**: leave **on** (all four ticks).
5. **Bucket Versioning**: **Enable**. This is what makes an overwrite or a
   delete recoverable inside the bucket itself.
6. **Default encryption**: **Server-side encryption with Amazon S3 managed keys
   (SSE-S3)**, bucket key enabled. (The pipeline also sends `--sse AES256`; the
   bucket default covers anything written by hand.)
7. **Object Lock**: leave **off**. It cannot be enabled later on an existing
   bucket, so record the decision instead of half-enabling it.
8. Create the bucket. Record the name for `BACKUP_STORAGE_BUCKET`.

## 5. The 2557-day lifecycle rule

2557 days is seven years including leap days — the audit retention requirement.

1. The bucket → **Management** → **Lifecycle rules** → **Create lifecycle rule**.
2. Name: `keep-7-years`.
3. Scope: **Apply to all objects in the bucket**, and tick the acknowledgement.
4. Actions: **Expire current versions of objects** → **2557** days after object
   creation.
5. Because versioning is on, also: **Permanently delete noncurrent versions of
   objects** → **30** days after they become noncurrent.
6. Create the rule, then confirm it is listed with both numbers. A rule you did
   not see after saving is not a rule: re-open it and read the days back.
7. Optional second rule: transition current versions to **Glacier Instant
   Retrieval** at 90 days and **Deep Archive** at 365. A restore drill needs the
   object within hours, so do not go below Instant Retrieval.

CLI equivalent (if you prefer, and if `aws` is configured for that account):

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
  --bucket cosmo-ledger-backups-prod --lifecycle-configuration file://lifecycle.json
aws s3api get-bucket-lifecycle-configuration --bucket cosmo-ledger-backups-prod
```

## 6. An IAM user limited to that one bucket

The workflow's AWS credentials must be able to write the archive and read it
back during a restore drill, and nothing else.

1. AWS Console → **IAM** → **Users** → **Create user**. Name:
   `clt-backup-writer`. No console access.
2. **Next** → **Attach policies directly** → **Create policy** (opens a new tab).
3. In the policy editor choose **JSON** and paste this, replacing
   `cosmo-ledger-backups-prod` if your bucket name differs:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "ListTheArchiveBucketOnly",
         "Effect": "Allow",
         "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
         "Resource": "arn:aws:s3:::cosmo-ledger-backups-prod"
       },
       {
         "Sid": "ReadWriteArchiveObjectsOnly",
         "Effect": "Allow",
         "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::cosmo-ledger-backups-prod/*"
       }
     ]
   }
   ```

   Name the policy `clt-backup-archive-only`. Note there is **no** wildcard on
   the bucket ARN: this key cannot touch any other bucket in the account.
4. Back on the user tab, attach `clt-backup-archive-only` and create the user.
5. Open the user → **Security credentials** → **Create access key** → choose
   **Application running outside AWS** → create, and copy both halves now.
6. Store: access key id → `BACKUP_ACCESS_KEY_ID`, secret →
   `BACKUP_SECRET_ACCESS_KEY`.
7. Do **not** give this user `s3:*`, and do not reuse an existing admin key.

## 7. Put the names in GitHub, exactly as written

Repository → **Settings** → **Secrets and variables** → **Actions** → **Secrets**
→ **New repository secret**, once per row. The workflow passes each one into the
script; a typo in a *name* shows up as `missing_environment: <name>` on the first
run.

| # | Secret name | Where it came from |
|---|---|---|
| 1 | `PROD_DIRECT_DATABASE_URL` | §2 direct 5432 URL |
| 2 | `BACKUP_GPG_PASSPHRASE` | §1 passphrase |
| 3 | `BACKUP_STORAGE_BUCKET` | §4 bucket name |
| 4 | `BACKUP_STORAGE_SOURCE` | §3 endpoint (`https://<ref>.storage.supabase.co/storage/v1/s3`) |
| 5 | `BACKUP_STORAGE_ACCESS_KEY_ID` | §3 Storage key id |
| 6 | `BACKUP_STORAGE_SECRET_ACCESS_KEY` | §3 Storage secret |
| 7 | `BACKUP_ACCESS_KEY_ID` | §6 IAM key id |
| 8 | `BACKUP_SECRET_ACCESS_KEY` | §6 IAM secret |

Optional, set only if needed:

| Secret name | Default if unset |
|---|---|
| `BACKUP_STORAGE_REGION` | `ap-southeast-1` |

These eight (plus the optional region) are the complete set. The runbook §2.1
table and `.github/workflows/daily-backup.yml` use the same names; if they ever
disagree, the workflow is the source of truth because it is what runs.

## 8. First run, and what green looks like

1. GitHub → **Actions** → **Daily Off-Supabase Encrypted Backup** → **Run
   workflow** (`workflow_dispatch`).
2. Expect roughly two to five minutes. Read the two steps, not just the tick:
   - **Execute Backup Export** prints `Archive complete: 2 encrypted files, 2
     buckets (N absent), M storage objects.` With no uploads yet, N is 2 and M is
     0, and it prints `bucket_absent:` warnings. That is a pass.
   - **Verify the archive is fresh** prints `backup fresh: ok (…, N absent
     bucket(s))`.
3. If it fails, the error names the cause:
   - `missing_environment: <names>` → a secret is absent or misnamed (§7).
   - `storage_bucket_unreachable:` → the Storage endpoint, the Storage keys, or
     the S3 protocol is not enabled (§3). This is **not** the empty-bucket case.
   - `backup_stale`, `backup_manifest_missing` → the export did not write a
     manifest; read the export step first.
   - `backup_incomplete: storage bucket <name> is recorded absent, but the
     previous archive … contained N objects` → the bucket existed and its objects
     are gone. Stop and investigate; do not "fix" it by deleting the manifest.
4. Confirm the object landed: AWS Console → the bucket → `daily/` holds
   `ledger_snapshot_<ts>.sql.gpg`, `auth_snapshot_<ts>.sql.gpg`, `manifest.json`,
   `manifest_<ts>.json`. Sizes are tens of KB for today's data.
5. Close issue #4 `Nightly backup failed` with the run URL.

## 9. Before that, the release gate

`CLT-R-033` stays **OPEN** until the archive is green in production **and** a
restore has been verified against it:

1. Green scheduled run (not only a manual one) — wait one night and check.
2. `docs/runbooks/BACKUP_RESTORE.md` §3 executed against the real archive into a
   scratch database, with §4's checks passing.
3. Only then: no real centre records real entries is lifted. Until then, real
   centre data has no recovery path, and every entry added is data that cannot be
   restored.

## 10. What this checklist could not verify from the repository

- The exact current dashboard labels for the **Storage S3** panel and whether
  this project's plan exposes it at all. `GET /storage-config` answered HTTP 401
  with the available token, so the S3 protocol's enabled state is unknown.
- Whether a missing Supabase Storage bucket answers `NoSuchBucket` (recorded as
  absent) or a bare 404 (fails the run). If the first real run reports
  `storage_bucket_unreachable` while you know there are no uploads, that is this
  difference, not a broken key — check the bucket list in Dashboard → Storage.
- The AWS console wording for versioning, object lock and lifecycle actions.
- That the IAM policy above is sufficient for `aws s3 sync` in both directions;
  `s3:PutObject`, `s3:GetObject`, `s3:ListBucket` is the documented minimum, but
  it has not been exercised against this bucket.
- Anything about the paid plan: whether managed backups or PITR can be bought for
  this project (`BACKUP_RESTORE.md` §0 records that neither exists today).
