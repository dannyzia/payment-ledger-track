# Privacy Policy — CLT Backup

CLT Backup is a private, single-owner backup automation. It makes encrypted copies of the
Cosmo Ledger Track database and stores them in its owner's Google Drive. This page describes
what it does with Google user data.

Last updated: 2026-12-02

## Who operates it

CLT Backup is run by the owner of the CLT Backup Google Cloud project, using that owner's own
Google account. It has no other users, is not offered to the public, and collects no sign-ups.

## What it accesses in a Google account

- One OAuth scope: `https://www.googleapis.com/auth/drive.file`.
- With `drive.file`, the app can reach only files and folders that it created itself. It cannot
  see, list, read, modify, share or delete anything else in the account; Google enforces this at
  the API, not just in the app's own code.
- It uses no other Google API and requests no other scope.

## What it writes to Drive

Once a day, into a folder named `clt-backups`:

- `daily/ledger_snapshot_<timestamp>.sql.gpg` — the ledger database contents.
- `daily/auth_snapshot_<timestamp>.sql.gpg` — the authentication schema contents.
- `daily/storage_bundle_<timestamp>.tar.gz.gpg` — contents of the app's private file storage.
- `daily/manifest_<timestamp>.json` and `daily/manifest.json` — sizes, checksums and the
  timestamp of the most recent run.

The `.gpg` files are encrypted with OpenPGP symmetric encryption using a passphrase that is
never stored in Google Drive. A copy of those files alone, or access to the Drive account
alone, is not enough to read them. Older backups beyond a small rolling number of recent days
are removed by the same job.

## What is not done with the data

- No Google user data is sold, rented, or transferred to any third party.
- No Google user data is used for advertising, profiling, or training machine-learning models.
- No Google user data is used for any purpose other than producing and keeping these backups.
- No analytics, tracking, or telemetry of any kind is sent anywhere.
- The data is not hosted anywhere except the owner's own Google Drive; the backup job reads the
  database, encrypts locally on the runner, and uploads the encrypted result.

## Retention, access and deletion

Backups are kept until the owner deletes them. To remove this app's data and access:

1. Delete the `clt-backups` folder in Google Drive.
2. Revoke the app's access at <https://myaccount.google.com/permissions>.
3. Delete the OAuth client in the Google Cloud project.

The daily job then has nothing to write to until it is authorized again.

## Contact

Questions about this policy: digital.papyrus.bd@gmail.com

## Changes

This page is updated whenever the backup job's behaviour or scope changes.
