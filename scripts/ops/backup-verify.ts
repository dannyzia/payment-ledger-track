import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Freshness check for the off-Supabase archive — Plan 023 step 2.
 *
 * The archive silently failed for at least a week before anyone noticed, so the
 * question this answers is narrow and boring: did a backup finish, and was it in
 * the last 24 hours? It exits non-zero when the answer is no.
 *
 * It also answers a second question, because the first one is not enough: a
 * bucket the app has never written to does not exist, so "bucket archived" has
 * to mean one of two things — objects were copied, or the bucket is recorded as
 * genuinely absent. A bucket that held objects in the previous run and is now
 * absent is a failure either way.
 *
 * Manifest version 2 records each bucket as an object with its object count.
 * Version 1 recorded bare names, is still readable, and is normalised here.
 */

export const MANIFEST_VERSION = 2;
export const LEGACY_MANIFEST_VERSION = 1;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The buckets the app writes to. Both are created lazily on the first upload. */
export const REQUIRED_BUCKETS = ['receipts', 'statements'] as const;

/** File name of the previous run's manifest, written beside the current one. */
export const PREVIOUS_MANIFEST_FILENAME = 'clt-backup-previous-manifest.json';

export interface StorageBucketRecord {
  name: string;
  objects: number;
  bytes: number;
  /** True when the bucket does not exist in Storage: it has never been uploaded to. */
  bucket_absent?: boolean;
}

export interface BackupManifest {
  version: number;
  completedAt: string;
  files: Array<{ key: string; sha256: string; bytes: number }>;
  storage: {
    source: string;
    buckets: StorageBucketRecord[];
    objects?: number;
    bytes?: number;
  };
}

/**
 * Where the export stashes the manifest it is about to replace, so the verifier
 * can compare "was absent" against "had objects". Explicit override, otherwise
 * beside the current manifest.
 */
export function previousManifestPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.BACKUP_PREVIOUS_MANIFEST_PATH?.trim();
  if (explicit) return explicit;
  const current = env.BACKUP_MANIFEST_PATH?.trim();
  return current ? path.join(path.dirname(current), PREVIOUS_MANIFEST_FILENAME) : null;
}

function normaliseBuckets(value: unknown): StorageBucketRecord[] {
  if (!Array.isArray(value)) {
    throw new Error('manifest_invalid: storage section missing');
  }
  return value.map((entry: unknown): StorageBucketRecord => {
    // Version 1 wrote `buckets: ['receipts', 'statements']` with no counts.
    if (typeof entry === 'string') {
      // Zero is the only honest reading of a run that did not count objects: it
      // can never trigger the lost-objects check below, which is the safe side.
      return { name: entry, objects: 0, bytes: 0 };
    }
    const record = entry as Partial<StorageBucketRecord> | null;
    if (typeof record?.name !== 'string' || record.name.trim() === '') {
      throw new Error('manifest_invalid: storage bucket entry has no name');
    }
    if (typeof record.objects !== 'number' || typeof record.bytes !== 'number') {
      throw new Error(`manifest_invalid: storage bucket ${record.name} has no object count`);
    }
    if (record.bucket_absent !== undefined && typeof record.bucket_absent !== 'boolean') {
      throw new Error(`manifest_invalid: storage bucket ${record.name} has a non-boolean flag`);
    }
    return {
      name: record.name,
      objects: record.objects,
      bytes: record.bytes,
      ...(record.bucket_absent ? { bucket_absent: true } : {}),
    };
  });
}

export function parseManifest(raw: string): BackupManifest {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('manifest_invalid: not JSON');
  }
  if (typeof value !== 'object' || value === null) {
    throw new Error('manifest_invalid: not an object');
  }
  const manifest = value as Partial<BackupManifest>;
  if (manifest.version !== MANIFEST_VERSION && manifest.version !== LEGACY_MANIFEST_VERSION) {
    throw new Error(`manifest_invalid: unsupported version ${String(manifest.version)}`);
  }
  if (typeof manifest.completedAt !== 'string' || Number.isNaN(Date.parse(manifest.completedAt))) {
    throw new Error('manifest_invalid: completedAt missing or unparseable');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('manifest_invalid: no files recorded');
  }
  for (const file of manifest.files) {
    if (
      typeof file?.key !== 'string' ||
      typeof file?.sha256 !== 'string' ||
      typeof file?.bytes !== 'number'
    ) {
      throw new Error('manifest_invalid: file entry is incomplete');
    }
  }
  if (!manifest.storage) {
    throw new Error('manifest_invalid: storage section missing');
  }
  return {
    version: manifest.version,
    completedAt: manifest.completedAt,
    files: manifest.files,
    storage: {
      source: typeof manifest.storage.source === 'string' ? manifest.storage.source : '',
      buckets: normaliseBuckets(manifest.storage.buckets),
      objects: manifest.storage.objects,
      bytes: manifest.storage.bytes,
    },
  };
}

/**
 * A bucket may be absent because nothing has been uploaded yet. It may not go
 * absent after it held objects: that is a deleted bucket or a key that can no
 * longer see it, and the archive would silently stop containing those files.
 */
export function assertAbsenceIsConsistent(current: BackupManifest, previous: BackupManifest): void {
  for (const bucket of current.storage.buckets) {
    if (bucket.bucket_absent !== true) continue;
    const before = previous.storage.buckets.find((entry) => entry.name === bucket.name);
    if (before && before.objects > 0) {
      throw new Error(
        `backup_incomplete: storage bucket ${bucket.name} is recorded absent, but the previous ` +
          `archive (${previous.completedAt}) contained ${String(before.objects)} objects from it`,
      );
    }
  }
}

export function ageMs(manifest: BackupManifest, now: number = Date.now()): number {
  return now - Date.parse(manifest.completedAt);
}

export function isStale(
  manifest: BackupManifest,
  now: number = Date.now(),
  maxAgeMs: number = MAX_AGE_MS,
): boolean {
  return ageMs(manifest, now) > maxAgeMs;
}

function formatAge(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

function sample(completedAt: string): BackupManifest {
  return {
    version: MANIFEST_VERSION,
    completedAt,
    files: [{ key: 'daily/ledger_snapshot.sql.gpg', sha256: 'a'.repeat(64), bytes: 1024 }],
    storage: {
      source: 'https://ref.storage.supabase.co/storage/v1/s3',
      buckets: [
        { name: 'receipts', objects: 2, bytes: 2048 },
        { name: 'statements', objects: 0, bytes: 0, bucket_absent: true },
      ],
    },
  };
}

function throws(fn: () => unknown, label: string): void {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error(`self_test_failed: ${label} did not throw`);
}

/**
 * Pure checks with no network, no AWS and no filesystem. This is what CI and the
 * operator can run before trusting the verifier itself.
 */
export function selfTest(): void {
  const now = Date.parse('2026-11-14T12:00:00Z');

  if (isStale(sample('2026-11-14T06:00:00Z'), now)) {
    throw new Error('self_test_failed: a 6h-old backup was reported stale');
  }
  if (!isStale(sample('2026-11-13T05:00:00Z'), now)) {
    throw new Error('self_test_failed: a 31h-old backup was reported fresh');
  }
  if (!isStale(sample('2026-11-14T11:00:00Z'), now, 30 * 60 * 1000)) {
    throw new Error('self_test_failed: a custom 30m limit was ignored');
  }

  throws(() => parseManifest('not json'), 'malformed JSON');
  throws(() => parseManifest('{"version":1,"files":[]}'), 'missing completedAt');
  throws(
    () => parseManifest(JSON.stringify({ ...sample('2026-11-14T06:00:00Z'), files: [] })),
    'empty file list',
  );
  throws(
    () => parseManifest(JSON.stringify({ ...sample('2026-11-14T06:00:00Z'), version: 99 })),
    'unknown manifest version',
  );

  const parsed = parseManifest(JSON.stringify(sample('2026-11-14T06:00:00Z')));
  if (parsed.files.length !== 1) {
    throw new Error('self_test_failed: valid manifest did not parse');
  }

  // A bucket that never held anything may stay absent; one that held objects
  // may not disappear from the archive.
  const absentNeverUsed: BackupManifest = {
    ...sample('2026-11-14T06:00:00Z'),
    storage: {
      source: 's3',
      buckets: [{ name: 'statements', objects: 0, bytes: 0, bucket_absent: true }],
    },
  };
  assertAbsenceIsConsistent(absentNeverUsed, {
    ...sample('2026-11-13T06:00:00Z'),
    storage: {
      source: 's3',
      buckets: [{ name: 'statements', objects: 0, bytes: 0, bucket_absent: true }],
    },
  });
  throws(
    () =>
      assertAbsenceIsConsistent(absentNeverUsed, {
        ...sample('2026-11-13T06:00:00Z'),
        storage: { source: 's3', buckets: [{ name: 'statements', objects: 4, bytes: 4096 }] },
      }),
    'a bucket that lost its objects',
  );

  console.info('backup self-test: ok');
}

function awsDownload(bucket: string, key: string, destination: string): void {
  const result = spawnSync('aws', ['s3', 'cp', `s3://${bucket}/${key}`, destination], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`backup_manifest_unavailable: aws s3 cp exited ${String(result.status)}`);
  }
}

export function verify(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): void {
  let manifestFile = env.BACKUP_MANIFEST_PATH?.trim();
  let temporary: string | null = null;

  if (!manifestFile) {
    const bucket = env.BACKUP_STORAGE_BUCKET?.trim();
    if (!bucket) {
      throw new Error('backup_manifest_missing: set BACKUP_MANIFEST_PATH or BACKUP_STORAGE_BUCKET');
    }
    temporary = path.join(os.tmpdir(), `clt-backup-manifest-${process.pid}.json`);
    awsDownload(bucket, 'daily/manifest.json', temporary);
    manifestFile = temporary;
  }

  try {
    if (!fs.existsSync(manifestFile)) {
      throw new Error(`backup_manifest_missing: ${manifestFile} does not exist`);
    }
    const manifest = parseManifest(fs.readFileSync(manifestFile, 'utf8'));
    const age = ageMs(manifest, now);
    console.info(`backup manifest: completed ${manifest.completedAt} (${formatAge(age)} old)`);

    if (isStale(manifest, now)) {
      throw new Error(
        `backup_stale: last successful backup is ${formatAge(age)} old (limit 24.0h)`,
      );
    }
    for (const name of REQUIRED_BUCKETS) {
      if (!manifest.storage.buckets.some((bucket) => bucket.name === name)) {
        throw new Error(`backup_incomplete: storage bucket ${name} was not archived`);
      }
    }

    const previousFile = previousManifestPath(env);
    if (previousFile && fs.existsSync(previousFile)) {
      const previous = parseManifest(fs.readFileSync(previousFile, 'utf8'));
      assertAbsenceIsConsistent(manifest, previous);
      console.info(`previous archive compared: ${previous.completedAt}`);
    }

    for (const bucket of manifest.storage.buckets) {
      if (bucket.bucket_absent) {
        console.warn(
          `backup warning: storage bucket ${bucket.name} does not exist yet (no uploads); recorded bucket_absent with 0 objects`,
        );
      }
    }
    const absent = manifest.storage.buckets.filter((bucket) => bucket.bucket_absent).length;
    console.info(
      `backup fresh: ok (${String(manifest.storage.objects ?? 0)} storage objects, ` +
        `${String(manifest.storage.bytes ?? 0)} bytes, ${String(absent)} absent bucket(s))`,
    );
  } finally {
    if (temporary) fs.rmSync(temporary, { force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('backup-verify.ts')) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.info(`
Usage: tsx scripts/ops/backup-verify.ts [--self-test] [--manifest <path>]

Verifies that the off-Supabase archive completed in the last 24 hours.
  --self-test        run the pure checks (no network, no AWS) and exit
  --manifest <path>  read this manifest instead of downloading the latest one

Environment: BACKUP_MANIFEST_PATH, or BACKUP_STORAGE_BUCKET to fetch
s3://<bucket>/daily/manifest.json. If <dir>/clt-backup-previous-manifest.json
exists (or BACKUP_PREVIOUS_MANIFEST_PATH names a file), the two runs are
compared: a bucket recorded absent now must not have held objects then.`);
    process.exit(0);
  }

  try {
    if (args.includes('--self-test')) {
      selfTest();
      process.exit(0);
    }
    const manifestFlag = args.indexOf('--manifest');
    if (manifestFlag !== -1) {
      const value = args[manifestFlag + 1];
      if (!value) throw new Error('backup_manifest_missing: --manifest needs a path');
      process.env.BACKUP_MANIFEST_PATH = value;
    }
    verify();
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
