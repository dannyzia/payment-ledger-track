# Backup Setup Checklist — Cosmo Ledger Track

Owner: Zia. Rewritten 2026-12-02 for the rclone pipeline. This is the click-path
that turns `CLT-R-033` (no working backup) from open to resolved. It contains
**no secret values**: you collect each one, store it somewhere safe, then paste it
into GitHub. Nothing here is executed by an agent.

Read [`BACKUP_RESTORE.md`](./BACKUP_RESTORE.md) §0 first: the production project
has **no** managed backup and **no** PITR, so the archive this checklist sets up
is the only recovery path that will exist.

**What changed from the previous version.** AWS is gone — no S3 bucket, no IAM
user, no lifecycle rule. The archive is copied by **rclone** to Google Drive, and
your Synology NAS pulls its own copy from Drive with Cloud Sync. There is no
custom Google Cloud project and no OAuth client to create: rclone's built-in
Drive client is used, in `drive.file` scope, so the whole Google step is **one
browser consent click** (§2).

Work top to bottom. Steps 1–6 collect **seven** secrets (one optional); step 7
puts them in GitHub; step 8 proves the pipeline; step 9 is the release gate.

> Every menu path below was written from the current Supabase, Google and Synology
> screens but was not clicked through from this machine. §10 lists exactly what is
> unverified. If a label differs, the thing you are looking for is named in the
> step.

---

## 1. Generate the archive passphrase

1. Open your password manager and create an entry named
   `CLT off-Supabase backup`.
2. Generate a **32+ character** random password. This one passphrase encrypts the
   database dumps **and** the receipts/statements bundle.
3. Store it in that entry. **Do not** write it in this repo, a shell history, or a
   chat. If it is lost, every archive becomes unreadable; if it leaks, the archive
   is not private.
4. Secret name later: `BACKUP_GPG_PASSPHRASE`.

## 2. Connect rclone to Google Drive with your own OAuth client

rclone's built-in Google client is being retired during 2026, so this project uses
its own Google Cloud OAuth client. You create it once: a **Desktop app** client that
asks only for `drive.file`, published to production so the refresh token does not
expire after seven days.

Two things to know before you start:

- No verification is needed. Because the app is yours and not submitted for review,
  Google shows **"Google hasn't verified this app"** on the consent screen. Click
  **Advanced → Go to CLT Backup (unsafe)** and continue. Nobody else signs in to it.
- **Do not leave the publishing status at "Testing".** While it says Testing, Google
  expires the refresh token seven days after you click Allow, and the nightly backup
  starts failing with an auth error. Publishing removes that expiry; it does not
  share your Drive and does not make the app public.

### 2a. Create the client (Google Cloud console, about five minutes)

1. Open <https://console.cloud.google.com/> signed in to the Google account that
   should hold the backups.
2. Project dropdown in the top bar → **New project** → name `CLT Backup` → **Create**.
   Check the selector now shows `CLT Backup`.
3. Search bar → `Google Drive API` → open → **Enable**.
4. Search bar → `Google Auth Platform` → **Get started**: app name `CLT Backup`, user
   support email = your address, audience **External**, contact email = your address,
   agree to the terms, **Create**. (If a Branding page appears instead, fill app name,
   support email and developer contact there.)
5. **Data Access** → **Add or remove scopes** → paste
   `https://www.googleapis.com/auth/drive.file` in the manual box → **Add to table**
   → **Update** → **Save**. Nothing else. Never add `.../auth/drive`.
6. **Audience** → *Test users* → **Add users** → your own address → **Save**. Then
   **Publish app** → **Confirm**: publishing status must read **In production**. If
   that button is greyed out, finish step 4 first.
7. **Clients** → **Create client** → application type **Desktop app** → name `rclone`
   → **Create**.
8. The dialog shows a **Client ID** and a **Client secret**. Put both in the same
   password-manager entry as the passphrase. Never paste them into a chat, an issue,
   a commit, or any file inside this repository.

### 2b. Authorize rclone with that client

You need a terminal on your own machine and a browser signed in to the same Google
account. The two values go only into rclone's silent prompts.

1. `rclone config`
2. `n` for **New remote**.
3. `name>` type **`gdrive`**.
4. `Storage>` type **`drive`**.
5. `client_id>` paste the Client ID and press Enter. `client_secret>` paste the Client
   secret and press Enter. These two prompts are what stop rclone using its retired
   shared client.
6. `scope>` type **`3`** — **`drive.file`**. Do not pick `1` (`drive`).
7. `root_folder_id>` Enter. `service_account_file>` Enter.
8. `Edit advanced config?` `n`.
9. `Use web browser to automatically authenticate?` `y`. The browser opens Google's
   consent screen for **CLT Backup**; pick the backup account, accept the unverified
   warning, click **Allow** once. The terminal prints `Got code`.
10. `Configure this as a Shared Drive?` `n`.
11. `Keep this "gdrive" remote?` `y`.
12. `q` to quit.
13. Prove it: `rclone mkdir gdrive:clt-backups`, then `rclone lsd gdrive:`.
    `clt-backups` must appear.

### 2c. Check the client is not in Testing mode

Open <https://console.cloud.google.com/auth/audience> (Google Auth Platform →
**Audience**) with the `CLT Backup` project selected. The **Publishing status** line
must say **In production**, not Testing. A second check costs nothing: the nightly
backup keeps succeeding past eight days after you clicked Allow. If it starts failing
with an auth error exactly a week later, the app is still in Testing.

**Confirmed In production, 2026-12-03.** Re-check on **2027-03-03** (quarterly),
and again immediately after any change to the `CLT Backup` project, to its OAuth
client, or to the Google account that granted consent. To re-check: open the same
**Audience** page, read the **Publishing status** line, and confirm the previous
seven days hold green scheduled runs — an expired token shows up there first.

After the client is published, the token lives in `rclone.conf` under
`[gdrive]` as `client_id`, `client_secret` and `token`. That whole file is the
`RCLONE_CONFIG_B64` secret (§3); nothing else changes.

> **Scope consequence, stated plainly:** `drive.file` lets rclone see only files
> rclone created. That is the point — the token cannot read the rest of your
> Drive. It also means the archive is invisible to *other* Google apps; use
> `rclone` (or the Drive web UI, which shows your own app's files) to look at it.

> **Replacing the client strands the old archive.** `drive.file` access is granted
> per OAuth client, so a new client cannot see files or folders created by the
> previous one — even when both folders are named `clt-backups` in the same Drive.
> Observed 2026-12-02 when the shared client was replaced: the first run logged
> `no previous manifest ... (first run, or never succeeded)` and re-created
> `clt-backups`, and `rclone lsf -R gdrive:clt-backups` listed only that run's
> artifacts. The older files stay visible in the Drive web UI, but `rclone` — and
> therefore `restore-from-remote.sh` — cannot reach them. Before replacing the
> client, download anything still needed and rename the old folder to mark it as
> an archive; do not assume the two folders are the same one.

## 3. Base64 the rclone config

The workflow takes the whole config as one secret. Never paste the config itself
into a chat, an issue, or a file inside this repository: it contains the Drive
token.

1. Print the config as one base64 line:
   - Linux: `base64 -w0 ~/.config/rclone/rclone.conf`
   - Windows (Git Bash): `base64 -w0 "$APPDATA/rclone/rclone.conf"`
2. Copy the whole output. It is one long line with no spaces.
3. Check it decodes before storing it:
   ```bash
   echo '<paste>' | base64 -d | head -3
   ```
   You should see `[gdrive]` and `type = drive`. Then clear that shell.
4. Secret name later: `RCLONE_CONFIG_B64`.

If you later add the NAS as a second rclone remote (§6, optional), re-run this
step and replace the secret: the config must contain **every** remote named in
`BACKUP_REMOTES`.

## 4. The database connection string (port 5432)

The dump needs a real Postgres connection on port **5432**. Either form works:

- **Direct connection** — `db.<project-ref>.supabase.co:5432`.
- **Session pooler** — `aws-0-<region>.pooler.supabase.com:5432`, username
  `<db-user>.<project-ref>`.

GitHub's runners have **no IPv6 route**. If the direct host publishes only an IPv6
address, the job stops with
`database_host_ipv6_only: … Use the Session pooler string instead` — that message
is the signal to switch to the Session pooler, not a broken secret.

1. Supabase Dashboard → select the **Kumon Ledger Track** project.
2. **Project Settings** (gear, bottom left) → **Database** → **Connection string**.
3. Choose the **Session pooler** tab (recommended) or **Direct connection**. Do
   **not** use the **Transaction pooler** (port 6543): it multiplexes connections
   and cannot run `pg_dump`. The pipeline refuses port 6543 by name.
4. With the Session pooler, the username is your database user **plus a dot and
   the project ref**, e.g. `postgres.tobobydowcglgmpsrxui` (or
   `clt_backup_reader.tobobydowcglgmpsrxui` once you create the read-only role).
5. Append `?sslmode=require` if it is not already there.
6. If the database password is not on screen, **Reset database password** on the
   same page (this invalidates the old one everywhere it is used — check Vercel
   first) and store the new password with the URL.
7. Better, and what `BACKUP_RESTORE.md` §5 asks for: replace the database user with
   the read-only login `clt_backup_reader` before setting the secret, so one leaked
   CI secret cannot drop a table. That is a separate step
   (`docs/runbooks/backup_reader_role.sql`). That role also needs `BYPASSRLS`: the
   tenant tables force RLS, so without it the role reads nothing and `pg_dump`
   fails. It stays read-only because `default_transaction_read_only` is on. URL shape:
   `postgresql://clt_backup_reader.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`.
8. Secret name later: `PROD_DIRECT_DATABASE_URL`.

## 5. Supabase Storage over S3, and its read keys

The archive copies the `receipts` and `statements` buckets through Supabase
Storage's S3-compatible endpoint. That protocol has to be enabled and its keys
generated; the project's API keys do not work for it. This is the **source** only —
nothing is written back to S3.

1. Dashboard → the project → **Project Settings** → **Storage** (on some accounts
   it is **Storage → S3 access keys**; the panel is the one that mentions *S3
   protocol* and *access key*).
2. Enable the **S3 protocol** / *S3 access keys* if it is off.
3. Note the **endpoint** shown there. It has the shape
   `https://<project-ref>.storage.supabase.co/storage/v1/s3`. This is
   `BACKUP_STORAGE_SOURCE` — an endpoint, **not** a bucket path. The pipeline
   refuses an `s3://…` value.
4. Create a **new access key** and copy both halves immediately; the secret is
   shown once.
5. The key only needs to read the two buckets. If the console offers scopes, grant
   read/list on `receipts` and `statements` and nothing else. Do not reuse the
   project's `service_role` key for this.
6. Store: **access key id** → `BACKUP_STORAGE_ACCESS_KEY_ID`, **secret** →
   `BACKUP_STORAGE_SECRET_ACCESS_KEY`.
7. Optional: the S3 region for this endpoint. Leave `BACKUP_STORAGE_REGION` unset
   unless the console names a region other than `ap-southeast-1`.

Both buckets now exist and are empty, which the pipeline records as
`"bucket_absent": false, "objects": 0` — an empty bucket is archived as an empty
tree, not as a failure.

## 6. Where the copies go

### 6a. `BACKUP_REMOTES` — the destinations CI writes

The value is a comma-separated list of rclone paths, **no spaces**:

```
gdrive:clt-backups
```

That is the recommended value: Drive is the copy CI writes, and the NAS pulls from
Drive (§6b), so CI never writes the NAS and never prunes it.

If you also want CI to push straight to the NAS over the network, add a second
remote (rclone supports Synology over WebDAV or SFTP; see `rclone config`) and use:

```
gdrive:clt-backups,nas:clt-backups
```

Do **not** set `BACKUP_PRUNE_EXCLUDE` in this case (§7b). The NAS is not an rclone
remote: CI never writes it and the prune step cannot reach it, so naming it would
exclude a remote that does not exist and change nothing. The job fails if **any**
listed remote fails, and the failure issue names that remote.

### 6b. Synology Cloud Sync: Drive → NAS, one-way

This is the offline copy that does not depend on Google or on GitHub.

1. DSM → **Package Center** → install **Cloud Sync**.
2. Open **Cloud Sync** → **+** → **Google Drive** → **Next**.
3. Sign in with the same Google account, then **Allow**.
4. Select the folder **`clt-backups`** (the one rclone created) → **Next**.
5. **Local path**: choose a shared folder, or create one, e.g. `backups/clt`.
6. **Sync Direction**: choose **Download remote changes only**. One-way,
   Google Drive → NAS. Never "Upload local changes" or two-way: the NAS copy must
   not be able to overwrite the archive.
7. **Deletion behaviour**: leave **unchecked** the option to remove files at the
   destination when they are removed at the source. This is what keeps the NAS copy
   when CI prunes Drive.
8. **Schedule**: **Continuously** (or a nightly window if the NAS sleeps). Turn off
   any "skip files larger than" filter, or a big bundle will never sync.
9. **Apply**, then open the local folder and confirm `daily/` contains
   `ledger_snapshot_*.sql.gpg`, `auth_snapshot_*.sql.gpg`,
   `storage_bundle_*.tar.gz.gpg` and `manifest.json`.

### 6c. Btrfs snapshots on that share (if available)

Snapshots protect the NAS copy against accidental deletion, a bad Cloud Sync rule,
or ransomware on the NAS. They are **not** off-site, so they do not replace Drive.

1. **Control Panel → Shared Folder** → select the share → read **File system**.
   - **Btrfs**: continue.
   - **ext4**: snapshots are unavailable and an ext4 share cannot be converted in
     place. Either keep Cloud Sync's own version history on, or create a new Btrfs
     share and point Cloud Sync's local path at it.
2. **Package Center** → install **Snapshot Replication**.
3. **Snapshot Replication → Snapshots** → select the share → **Settings** → tick
   **Enable snapshot schedule** → e.g. **Daily 03:00**, **Keep 90** snapshots (or
   "Keep all for 90 days") → **OK**.
4. Take one manually now: **Snapshot → Take a snapshot**, named
   `before-first-backup`.
5. Re-open the share's snapshot list and confirm the snapshot and the schedule are
   both shown. A setting you did not see after saving is not a setting.

## 7. Put the names in GitHub, exactly as written

### 7a. Secrets

Repository → **Settings** → **Secrets and variables** → **Actions** → **Secrets**
→ **New repository secret**, once per row. The workflow passes each one into the
script; a typo in a *name* shows up as `missing_environment: <name>` on the first
run.

| # | Secret name | Where it came from |
|---|---|---|
| 1 | `PROD_DIRECT_DATABASE_URL` | §4 — port 5432, direct or Session pooler |
| 2 | `BACKUP_GPG_PASSPHRASE` | §1 passphrase |
| 3 | `BACKUP_REMOTES` | §6a remote list, e.g. `gdrive:clt-backups` |
| 4 | `RCLONE_CONFIG_B64` | §3 base64 of `rclone.conf` |
| 5 | `BACKUP_STORAGE_SOURCE` | §5 endpoint (`https://<ref>.storage.supabase.co/storage/v1/s3`) |
| 6 | `BACKUP_STORAGE_ACCESS_KEY_ID` | §5 Storage key id |
| 7 | `BACKUP_STORAGE_SECRET_ACCESS_KEY` | §5 Storage secret |

Optional, set only if needed:

| Secret name | Default if unset |
|---|---|
| `BACKUP_STORAGE_REGION` | `ap-southeast-1` |

### 7b. Repository variables (retention)

**Settings → Secrets and variables → Actions → Variables → New repository
variable.**

| Variable | Value | Why |
|---|---|---|
| `BACKUP_PRUNE_EXCLUDE` | **Leave unset** | It lists remotes for retention to leave alone. The NAS is not an rclone remote and is not in `BACKUP_REMOTES`, so CI never prunes it and there is nothing to exclude. Set it only if you later add a remote whose copy must survive pruning, e.g. `nas:clt-backups` when the NAS is written by CI |
| `BACKUP_PRUNE` | **Leave unset** (pruning runs); `off` only to switch pruning off deliberately | Turns the prune step into a no-op |

Retention keeps the newest 30 nightly sets plus the first set of each of the last
84 calendar months. With neither variable set, every remote in `BACKUP_REMOTES` is
pruned. That is correct here because `BACKUP_REMOTES` holds only `gdrive:clt-backups`:
the NAS copy is made by Cloud Sync pulling **from** Drive, and Cloud Sync is set to
keep files deleted at the source (§6b step 7), so pruning Drive never empties the NAS.

These seven secrets (plus the optional region) are the complete set. The runbook
§2.1 table and `.github/workflows/daily-backup.yml` use the same names; if they
ever disagree, the workflow is the source of truth because it is what runs.

## 8. First run, and what green looks like

1. GitHub → **Actions** → **Daily Off-Supabase Encrypted Backup** → **Run
   workflow** (`workflow_dispatch`).
2. Expect roughly two to five minutes. Read the three steps, not just the tick:
   - **Execute Backup Export** prints `Archive complete: 3 encrypted files
     (ledger, auth, storage bundle), 2 buckets (0 absent), N storage objects,
     published to 1 remote(s).` With both buckets empty, N is 0 and the buckets are
     **not** absent — they exist and are empty.
   - **Verify the archive on every destination** prints one line per remote, e.g.
     `backup remote gdrive:clt-backups: ok (3 encrypted artifacts, …)` and then
     `backup fresh: ok on 1 remote(s)`.
   - **Prune the destinations that retention owns** prints `prune: … removing 0
     file(s)` on the first night.
3. If it fails, the error names the cause, and the failure issue quotes the log:
   - `missing_environment: <names>` → a secret is absent or misnamed (§7).
   - `database_host_ipv6_only: …` → use the Session pooler string (§4).
   - `invalid_rclone_config:` → the base64 secret is truncated or is not the whole
     config file (§3).
   - `backup_remote_failed: <remote>: …` → that destination refused the upload;
     for Drive, re-check the consent and the folder (§2), for the NAS, that it is
     reachable and the path exists.
   - `storage_bucket_unreachable:` → the Storage endpoint, the Storage keys, or the
     S3 protocol is not enabled (§5). This is **not** the empty-bucket case.
   - `backup_stale`, `backup_manifest_missing` → the export did not write a
     manifest; read the export step first.
   - `backup_incomplete: storage bucket <name> is recorded absent, but the previous
     archive … contained N objects` → the bucket existed and its objects are gone.
     Stop and investigate; do not "fix" it by deleting the manifest.
4. Confirm the objects landed: `rclone lsf gdrive:clt-backups/daily` lists
   `ledger_snapshot_<ts>.sql.gpg`, `auth_snapshot_<ts>.sql.gpg`,
   `storage_bundle_<ts>.tar.gz.gpg`, `manifest.json` and `manifest_<ts>.json`.
   Sizes are tens of KB for today's data.
5. Confirm the NAS: the same files appear in the Cloud Sync folder, and the
   snapshot list shows last night's snapshot.
6. Close issue #4 `Nightly backup failed` with the run URL.

## 9. Before that, the release gate

`CLT-R-033` stays **OPEN** until the archive is green in production **and** a
restore has been verified against it:

1. Green scheduled run (not only a manual one) — wait one night and check.
2. `docs/runbooks/BACKUP_RESTORE.md` §3 executed against the real archive into a
   scratch database, with §4's checks passing, **including decrypting the storage
   bundle and opening one receipt**.
3. Only then: no real centre records real entries is lifted. Until then, real
   centre data has no recovery path, and every entry added is data that cannot be
   restored.

## 10. What this checklist could not verify from the repository

- The exact current dashboard labels for the **Storage S3** panel and whether this
  project's plan exposes it at all. `GET /storage-config` answered HTTP 401 with
  the available token, so the S3 protocol's enabled state is unknown.
- Whether rclone's config wizard in your installed version numbers the Drive scope
  exactly `3`; the option to pick is the one that reads **"Full access to all files
  created by rclone"** (`drive.file`). Pick it by wording if the number differs.
- That rclone's built-in Drive client keeps a non-expiring refresh token for you.
  This is the documented difference from a self-published OAuth app, but it was not
  exercised against your Google account from here.
- Whether Supabase's **Session pooler** accepts the custom `clt_backup_reader`
  role (`<user>.<project-ref>`) as well as `postgres`. The pooler is documented to
  work with per-user logins; the read-only role was not run through it.
- Whether a missing Supabase Storage bucket answers `NoSuchBucket` (recorded as
  absent) or a bare 404 (fails the run). Both buckets now exist, so this no longer
  matters for production.
- The Synology Cloud Sync and Snapshot Replication wording for your DSM version,
  and whether your share is Btrfs. §6b/§6c name the options to look for.
- Anything about the paid plan: whether managed backups or PITR can be bought for
  this project (`BACKUP_RESTORE.md` §0 records that neither exists today).
