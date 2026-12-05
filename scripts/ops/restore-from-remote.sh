#!/usr/bin/env bash
#
# Restore drill from a real archive — local only.
#
# Downloads the newest set from an rclone destination, prompts for the GPG
# passphrase with a silent prompt (never stored, never echoed), restores the
# public and auth dumps into a FRESH local PostgreSQL 17 database, decrypts the
# Storage bundle, prints the SHA-256 and size of every extracted object, and
# checks the row counts that matter. The per-file lines are what turn a storage
# restore into evidence: a restored object can be matched byte-for-byte against
# the file that was uploaded, which a bare object count cannot show.
#
# Production runs PostgreSQL 17, so the throwaway database is a `postgres:17`
# container: restoring a version-17 dump into an older server is not supported.
#
# Usage:
#   bash scripts/ops/restore-from-remote.sh
#
# Environment (all optional except the passphrase, which is asked for):
#   BACKUP_REMOTE       rclone path holding the archive   (default: from BACKUP_REMOTES, first entry)
#   RCLONE_CONFIG       rclone config file                (default: rclone's own default)
#   RCLONE_BIN          rclone executable                (default: rclone on PATH)
#   DRILL_PORT          host port for the throwaway DB    (default: 55432)
#   DRILL_CONTAINER     container name                    (default: clt-restore-drill)
#   EXPECT_DEMO_ENTRIES / EXPECT_MHK_ENTRIES / EXPECT_RMP_ENTRIES
#                       expected entry counts             (defaults: 13 / 0 / 0)
#   KEEP_DRILL=1        leave the container running for inspection
#   KEEP_STORAGE=1      keep the extracted Storage tree instead of deleting it
#   KEEP_STORAGE_DIR    where to keep it (default: a fresh mktemp directory)
#
# Nothing is written inside the repository. Everything lives in a temp
# directory that is removed on exit, except the extracted Storage tree when
# KEEP_STORAGE=1 names a directory to keep.
set -euo pipefail

REMOTE="${BACKUP_REMOTE:-}"
if [ -z "${REMOTE}" ]; then
  REMOTE="$(printf '%s' "${BACKUP_REMOTES:-}" | cut -d, -f1 | tr -d '[:space:]')"
fi
if [ -z "${REMOTE}" ]; then
  echo "FAIL: set BACKUP_REMOTE (or BACKUP_REMOTES) to the rclone path of the archive." >&2
  exit 1
fi

PORT="${DRILL_PORT:-55432}"
CONTAINER="${DRILL_CONTAINER:-clt-restore-drill}"
EXPECT_DEMO="${EXPECT_DEMO_ENTRIES:-13}"
EXPECT_MHK="${EXPECT_MHK_ENTRIES:-0}"
EXPECT_RMP="${EXPECT_RMP_ENTRIES:-0}"

RCLONE_BIN="${RCLONE_BIN:-rclone}"
command -v "${RCLONE_BIN}" >/dev/null || { echo "FAIL: rclone is not installed (or RCLONE_BIN does not point at it)." >&2; exit 1; }
command -v docker >/dev/null || { echo "FAIL: docker is not installed." >&2; exit 1; }
command -v gpg >/dev/null || { echo "FAIL: gpg is not installed." >&2; exit 1; }
command -v sha256sum >/dev/null || { echo "FAIL: sha256sum is not installed (coreutils)." >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/clt-restore-XXXXXX")"
chmod 700 "${WORK}"

cleanup() {
  unset PASSPHRASE 2>/dev/null || true
  if [ "${KEEP_DRILL:-0}" != "1" ]; then
    docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
  fi
  rm -rf "${WORK}"
}
trap cleanup EXIT

echo "==> 1/7 Downloading the manifest from ${REMOTE}"
"${RCLONE_BIN}" copyto "${REMOTE}/daily/manifest.json" "${WORK}/manifest.json"

LEDGER_KEY="$(grep -o 'daily/ledger_snapshot_[^"]*\.sql\.gpg' "${WORK}/manifest.json" | head -1)"
AUTH_KEY="$(grep -o 'daily/auth_snapshot_[^"]*\.sql\.gpg' "${WORK}/manifest.json" | head -1)"
BUNDLE_KEY="$(grep -o 'daily/storage_bundle_[^"]*\.tar\.gz\.gpg' "${WORK}/manifest.json" | head -1)"
if [ -z "${LEDGER_KEY}" ] || [ -z "${AUTH_KEY}" ]; then
  echo "FAIL: the manifest names no ledger/auth snapshot pair." >&2
  exit 1
fi
COMPLETED="$(grep -o '"completedAt": *"[^"]*"' "${WORK}/manifest.json" | head -1)"
echo "    manifest ${COMPLETED:-completedAt unknown}"
echo "    ledger  $(basename "${LEDGER_KEY}")"
echo "    auth    $(basename "${AUTH_KEY}")"
if [ -n "${BUNDLE_KEY}" ]; then
  echo "    bundle  $(basename "${BUNDLE_KEY}")"
fi

echo "==> 2/7 Downloading the encrypted files"
"${RCLONE_BIN}" copyto "${REMOTE}/${LEDGER_KEY}" "${WORK}/ledger.sql.gpg"
"${RCLONE_BIN}" copyto "${REMOTE}/${AUTH_KEY}" "${WORK}/auth.sql.gpg"
if [ -n "${BUNDLE_KEY}" ]; then
  "${RCLONE_BIN}" copyto "${REMOTE}/${BUNDLE_KEY}" "${WORK}/storage_bundle.tar.gz.gpg"
fi
for f in "${WORK}"/*.gpg; do
  SIZE="$(wc -c <"$f")"
  if [ "${SIZE}" -eq 0 ]; then
    echo "FAIL: $(basename "$f") is zero bytes on ${REMOTE}." >&2
    exit 1
  fi
  echo "    $(basename "$f"): ${SIZE} bytes"
done

echo "==> 3/7 Passphrase"
read -r -s -p "    GPG passphrase (not echoed, not stored): " PASSPHRASE
echo
[ -n "${PASSPHRASE}" ] || { echo "FAIL: empty passphrase." >&2; exit 1; }

decrypt() {
  # Passphrase on fd 0 for gpg, never as an argument.
  printf '%s' "${PASSPHRASE}" | gpg --batch --yes --pinentry-mode loopback \
    --passphrase-fd 0 -d -o "$2" "$1"
}

echo "==> 4/7 Decrypting"
decrypt "${WORK}/ledger.sql.gpg" "${WORK}/ledger.sql"
decrypt "${WORK}/auth.sql.gpg" "${WORK}/auth.sql"
echo "    ledger $(wc -c <"${WORK}/ledger.sql") bytes, auth $(wc -c <"${WORK}/auth.sql") bytes"

echo "==> 5/7 Starting a fresh PostgreSQL 17 database on port ${PORT}"
docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --name "${CONTAINER}" -e POSTGRES_PASSWORD=drill -p "127.0.0.1:${PORT}:5432" postgres:17 >/dev/null
for _ in $(seq 1 60); do
  if docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null || { echo "FAIL: database did not start." >&2; exit 1; }
docker exec "${CONTAINER}" psql -U postgres -q -c 'create database clt_restore' >/dev/null

echo "==> 6/7 Restoring"
# The public dump's policies call auth.uid()/auth.jwt(); the auth dump replaces
# these stubs with the real functions. Neither dump can go first on its own.
docker exec -i "${CONTAINER}" psql -U postgres -d clt_restore -q -v ON_ERROR_STOP=0 >/dev/null 2>&1 <<'SQL'
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
SQL
# No ON_ERROR_STOP: the dump is --clean and its preamble drops objects that do
# not exist in a fresh database. The row-count check below is the real gate.
docker exec -i "${CONTAINER}" psql -U postgres -d clt_restore -q <"${WORK}/ledger.sql" >/dev/null 2>"${WORK}/ledger.err" || true
docker exec -i "${CONTAINER}" psql -U postgres -d clt_restore -q <"${WORK}/auth.sql" >/dev/null 2>"${WORK}/auth.err" || true
echo "    expected-harmless psql errors: ledger $(wc -l <"${WORK}/ledger.err") line(s), auth $(wc -l <"${WORK}/auth.err") line(s)"

echo "==> 7/7 Verifying"
read -r DEMO MHK RMP AUDIT USERS <<<"$(docker exec -i "${CONTAINER}" psql -U postgres -d clt_restore -tA -F ' ' -c "
  select
    (select count(*) from public.entries e join public.centers c on c.id = e.center_id where c.code = 'DEMO'),
    (select count(*) from public.entries e join public.centers c on c.id = e.center_id where c.code = 'MHK'),
    (select count(*) from public.entries e join public.centers c on c.id = e.center_id where c.code = 'RMP'),
    (select count(*) from public.audit_log),
    (select count(*) from auth.users)
")"

TABLES="$(docker exec -i "${CONTAINER}" psql -U postgres -d clt_restore -tA -c "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'")"
echo "    tables=${TABLES} entries DEMO=${DEMO} MHK=${MHK} RMP=${RMP} audit_log=${AUDIT} auth.users=${USERS}"

STORAGE_OBJECTS="n/a"
if [ -f "${WORK}/storage_bundle.tar.gz.gpg" ]; then
  decrypt "${WORK}/storage_bundle.tar.gz.gpg" "${WORK}/storage_bundle.tar.gz"
  mkdir -p "${WORK}/storage"
  tar -xzf "${WORK}/storage_bundle.tar.gz" -C "${WORK}"
  echo "    storage bundle decrypted and extracted"
  if [ ! -d "${WORK}/storage" ]; then
    echo "    WARNING: the bundle contains no storage/ directory" >&2
  fi
  # One line per object: <sha256>  <bytes>  <path inside the bundle>.
  # Sorted so two runs (source and restore) can be compared with diff.
  STORAGE_OBJECTS=0
  STORAGE_BYTES=0
  while IFS= read -r -d '' obj; do
    REL="${obj#"${WORK}/"}"
    SUM="$(sha256sum "${obj}" | cut -d' ' -f1)"
    BYTES="$(wc -c <"${obj}" | tr -d ' ')"
    printf '    %s  %8s  %s\n' "${SUM}" "${BYTES}" "${REL}"
    STORAGE_OBJECTS=$((STORAGE_OBJECTS + 1))
    STORAGE_BYTES=$((STORAGE_BYTES + BYTES))
  done < <(find "${WORK}/storage" -type f -print0 2>/dev/null | sort -z)
  echo "    storage: ${STORAGE_OBJECTS} object(s), ${STORAGE_BYTES} bytes"
  if [ "${KEEP_STORAGE:-0}" = "1" ]; then
    KEEP_DIR="${KEEP_STORAGE_DIR:-}"
    if [ -z "${KEEP_DIR}" ]; then
      KEEP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/clt-restored-storage-XXXXXX")"
    fi
    mkdir -p "${KEEP_DIR}"
    cp -a "${WORK}/storage/." "${KEEP_DIR}/"
    echo "    kept: ${KEEP_DIR} (KEEP_STORAGE=1)"
  fi
fi

STATUS=PASS
if [ "${DEMO}" != "${EXPECT_DEMO}" ]; then STATUS=FAIL; echo "    DEMO entries ${DEMO}, expected ${EXPECT_DEMO}"; fi
if [ "${MHK}" != "${EXPECT_MHK}" ]; then STATUS=FAIL; echo "    MHK entries ${MHK}, expected ${EXPECT_MHK}"; fi
if [ "${RMP}" != "${EXPECT_RMP}" ]; then STATUS=FAIL; echo "    RMP entries ${RMP}, expected ${EXPECT_RMP}"; fi
if [ "${AUDIT}" -eq 0 ]; then STATUS=FAIL; echo "    audit_log is empty"; fi
if [ "${USERS}" -eq 0 ]; then STATUS=FAIL; echo "    auth.users is empty"; fi

if [ "${STATUS}" = "PASS" ]; then
  echo "RESULT: PASS — the archive from ${REMOTE} restores to the production row counts."
else
  echo "--- last restore errors (for diagnosis, no secrets) ---"
  tail -n 10 "${WORK}/ledger.err" "${WORK}/auth.err" 2>/dev/null || true
  echo "RESULT: FAIL — the restored copy does not match the production counts. Do not trust this archive."
  exit 1
fi
