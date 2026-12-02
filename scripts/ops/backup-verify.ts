import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createRcloneIo,
  parseBackupRemotes,
  writeRcloneConfig,
  type RemoteIo,
} from './backup-destinations';

/**
 * Freshness check for the off-Supabase archive — Plan 023 step 2.
 *
 * The archive silently failed for at least a week before anyone noticed, so the
 * question this answers is narrow and boring: did a backup finish, and was it in
 * the last 36 hours? It exits non-zero when the answer is no.
 *
 * It answers it **per destination**. `BACKUP_REMOTES` names the rclone remotes
 * the export wrote to, and on each one this reads `daily/manifest.json`, checks
 * its age, checks that both encrypted snapshots and the Storage bundle are
 * present and non-zero, and reports the answer for that remote separately. One
 * stale or unreadable destination fails the whole check: a second copy that is
 * not receiving is exactly the failure a single-destination check cannot see.
 *
 * It also answers a second question, because the first one is not enough: a
 * bucket the app has never written to does not exist, so "bucket archived" has
 * to mean one of two things — objects were copied, or the bucket is recorded as
 * genuinely absent. A bucket that held objects in the previous run and is now
 * absent is a failure either way.
 *
 * Manifest version 3 records the destinations and the encrypted Storage bundle.
 * Versions 1 and 2 are still readable.
 */

export const MANIFEST_VERSION = 3;
export const LEGACY_MANIFEST_VERSIONS = [1, 2] as const;
export const MAX_AGE_MS = 36 * 60 * 60 * 1000;

/** The buckets the app writes to. Both are created lazily on the first upload. */
export const REQUIRED_BUCKETS = ['receipts', 'statements'] as const;

/** The encrypted artifacts every archive must carry. */
export const REQUIRED_ARTIFACTS = [
  { label: 'ledger snapshot', pattern: /(^|\/)ledger_snapshot_.*\.sql\.gpg$/ },
  { label: 'auth snapshot', pattern: /(^|\/)auth_snapshot_.*\.sql\.gpg$/ },
  { label: 'Storage bundle', pattern: /(^|\/)storage_bundle_.*\.tar\.gz\.gpg$/ },
] as const;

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
  /** rclone remote paths this archive was published to (version 3). */
  remotes?: string[];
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
  const supported: number[] = [MANIFEST_VERSION, ...LEGACY_MANIFEST_VERSIONS];
  if (typeof manifest.version !== 'number' || !supported.includes(manifest.version)) {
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
  if (manifest.remotes !== undefined && !Array.isArray(manifest.remotes)) {
    throw new Error('manifest_invalid: remotes is not a list');
  }
  return {
    version: manifest.version,
    completedAt: manifest.completedAt,
    ...(Array.isArray(manifest.remotes)
      ? { remotes: manifest.remotes.map((remote) => String(remote)) }
      : {}),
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

/** Every artifact the manifest promises, and both snapshots, must be named. */
export function assertArtifactsNamed(manifest: BackupManifest): void {
  for (const artifact of REQUIRED_ARTIFACTS) {
    if (!manifest.files.some((file) => artifact.pattern.test(file.key))) {
      throw new Error(`backup_incomplete: the manifest names no ${artifact.label}`);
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
    remotes: ['gdrive:clt-backups', 'nas:clt-backups'],
    files: [
      {
        key: 'daily/ledger_snapshot_2026-12-02T06-00-00-000Z.sql.gpg',
        sha256: 'a'.repeat(64),
        bytes: 1024,
      },
      {
        key: 'daily/auth_snapshot_2026-12-02T06-00-00-000Z.sql.gpg',
        sha256: 'b'.repeat(64),
        bytes: 512,
      },
      {
        key: 'daily/storage_bundle_2026-12-02T06-00-00-000Z.tar.gz.gpg',
        sha256: 'c'.repeat(64),
        bytes: 256,
      },
    ],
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
 * Pure checks with no network, no rclone and no filesystem. This is what CI and
 * the operator can run before trusting the verifier itself.
 */
export function selfTest(): void {
  const now = Date.parse('2026-11-14T12:00:00Z');

  if (isStale(sample('2026-11-14T06:00:00Z'), now)) {
    throw new Error('self_test_failed: a 6h-old backup was reported stale');
  }
  if (isStale(sample('2026-11-13T01:00:00Z'), now)) {
    throw new Error('self_test_failed: a 35h-old backup was reported stale (limit is 36h)');
  }
  if (!isStale(sample('2026-11-12T23:00:00Z'), now)) {
    throw new Error('self_test_failed: a 37h-old backup was reported fresh');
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
  const ledgerOnly = parseManifest(
    JSON.stringify({
      ...sample('2026-11-14T06:00:00Z'),
      files: [{ key: 'daily/ledger_snapshot_x.sql.gpg', sha256: 'a'.repeat(64), bytes: 1 }],
    }),
  );
  throws(() => assertArtifactsNamed(ledgerOnly), 'a manifest with no auth snapshot');

  const parsed = parseManifest(JSON.stringify(sample('2026-11-14T06:00:00Z')));
  if (parsed.files.length !== 3) {
    throw new Error('self_test_failed: valid manifest did not parse');
  }
  if (parsed.remotes?.length !== 2) {
    throw new Error('self_test_failed: remotes were not parsed');
  }
  assertArtifactsNamed(parsed);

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

export interface RemoteReport {
  remote: string;
  ok: boolean;
  detail: string;
}

/**
 * Check one destination: manifest present and fresh, every promised file present
 * with a non-zero size, both snapshots and the Storage bundle named.
 */
export function verifyRemote(
  remote: string,
  io: RemoteIo,
  now: number = Date.now(),
  previous?: BackupManifest,
): RemoteReport {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clt-verify-'));
  try {
    const manifestFile = path.join(dir, 'manifest.json');
    try {
      io.downloadFile(remote, 'daily/manifest.json', manifestFile);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { remote, ok: false, detail: `backup_manifest_missing: ${detail}` };
    }

    const manifest = parseManifest(fs.readFileSync(manifestFile, 'utf8'));
    const age = ageMs(manifest, now);
    if (isStale(manifest, now)) {
      return {
        remote,
        ok: false,
        detail: `backup_stale: last successful backup is ${formatAge(age)} old (limit 36.0h)`,
      };
    }
    try {
      assertArtifactsNamed(manifest);
    } catch (err) {
      return { remote, ok: false, detail: err instanceof Error ? err.message : String(err) };
    }

    const present = new Map(io.listFiles(remote, 'daily').map((file) => [file.name, file.size]));
    const missing = manifest.files
      .map((file) => path.basename(file.key))
      .filter((name) => present.get(name) === undefined);
    if (missing.length > 0) {
      return {
        remote,
        ok: false,
        detail: `backup_incomplete: missing on this remote: ${missing.join(', ')}`,
      };
    }
    const empty = manifest.files
      .map((file) => path.basename(file.key))
      .filter((name) => (present.get(name) ?? 0) === 0);
    if (empty.length > 0) {
      return {
        remote,
        ok: false,
        detail: `backup_incomplete: zero-byte artifacts: ${empty.join(', ')}`,
      };
    }

    for (const name of REQUIRED_BUCKETS) {
      if (!manifest.storage.buckets.some((bucket) => bucket.name === name)) {
        return {
          remote,
          ok: false,
          detail: `backup_incomplete: storage bucket ${name} was not archived`,
        };
      }
    }
    if (previous) assertAbsenceIsConsistent(manifest, previous);

    for (const bucket of manifest.storage.buckets) {
      if (bucket.bucket_absent) {
        console.warn(
          `backup warning: ${remote}: storage bucket ${bucket.name} does not exist yet (no uploads); recorded bucket_absent with 0 objects`,
        );
      }
    }
    const absent = manifest.storage.buckets.filter((bucket) => bucket.bucket_absent).length;
    const bytes = manifest.files.reduce((total, file) => total + file.bytes, 0);
    return {
      remote,
      ok: true,
      detail:
        `${manifest.files.length} encrypted artifacts, ${bytes} bytes, ` +
        `completed ${manifest.completedAt} (${formatAge(age)} old), ${absent} absent bucket(s)`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readPrevious(env: NodeJS.ProcessEnv): BackupManifest | undefined {
  const file = previousManifestPath(env);
  if (!file || !fs.existsSync(file)) return undefined;
  const previous = parseManifest(fs.readFileSync(file, 'utf8'));
  console.info(`previous archive compared: ${previous.completedAt}`);
  return previous;
}

function verifyLocal(env: NodeJS.ProcessEnv, now: number): void {
  const manifestFile = env.BACKUP_MANIFEST_PATH?.trim();
  if (!manifestFile) {
    throw new Error(
      'backup_manifest_missing: set BACKUP_REMOTES to check every destination, or ' +
        'BACKUP_MANIFEST_PATH for a single local manifest',
    );
  }
  if (!fs.existsSync(manifestFile)) {
    throw new Error(`backup_manifest_missing: ${manifestFile} does not exist`);
  }
  const manifest = parseManifest(fs.readFileSync(manifestFile, 'utf8'));
  const age = ageMs(manifest, now);
  console.info(`backup manifest: completed ${manifest.completedAt} (${formatAge(age)} old)`);

  if (isStale(manifest, now)) {
    throw new Error(`backup_stale: last successful backup is ${formatAge(age)} old (limit 36.0h)`);
  }
  assertArtifactsNamed(manifest);
  for (const name of REQUIRED_BUCKETS) {
    if (!manifest.storage.buckets.some((bucket) => bucket.name === name)) {
      throw new Error(`backup_incomplete: storage bucket ${name} was not archived`);
    }
  }

  const previous = readPrevious(env);
  if (previous) assertAbsenceIsConsistent(manifest, previous);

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
}

function verifyRemotes(env: NodeJS.ProcessEnv, remotes: string[], now: number): void {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clt-verify-config-'));
  let configPath: string;
  try {
    configPath = writeRcloneConfig(env.RCLONE_CONFIG_B64 ?? '', configDir);
  } catch (err) {
    fs.rmSync(configDir, { recursive: true, force: true });
    throw err;
  }
  try {
    const io = createRcloneIo(configPath);
    const previous = readPrevious(env);
    const reports: RemoteReport[] = [];
    for (const remote of remotes) {
      const report = verifyRemote(remote, io, now, previous);
      reports.push(report);
      if (report.ok) console.info(`backup remote ${remote}: ok (${report.detail})`);
      else console.error(`backup remote ${remote}: FAILED (${report.detail})`);
    }
    const failures = reports.filter((report) => !report.ok);
    if (failures.length > 0) {
      throw new Error(
        `backup_remote_failed: ${failures
          .map((report) => `${report.remote}: ${report.detail}`)
          .join('; ')}`,
      );
    }
    console.info(`backup fresh: ok on ${reports.length} remote(s)`);
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

export function verify(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): void {
  const remotes = parseBackupRemotes(env.BACKUP_REMOTES);
  if (remotes.length > 0) {
    verifyRemotes(env, remotes, now);
    return;
  }
  verifyLocal(env, now);
}

if (process.argv[1] && process.argv[1].endsWith('backup-verify.ts')) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.info(`
Usage: tsx scripts/ops/backup-verify.ts [--self-test] [--manifest <path>]

Verifies that the off-Supabase archive completed in the last 36 hours, on every
destination named by BACKUP_REMOTES: the manifest is present and fresh, and both
encrypted snapshots and the encrypted Storage bundle are present with non-zero
size. Each remote is reported separately, and one failure fails the check.
  --self-test        run the pure checks (no network, no rclone) and exit
  --manifest <path>  read this manifest instead (single local check)

Environment: BACKUP_REMOTES and RCLONE_CONFIG_B64 for the per-remote check, or
BACKUP_MANIFEST_PATH for one local manifest. If
<dir>/clt-backup-previous-manifest.json exists (or BACKUP_PREVIOUS_MANIFEST_PATH
names a file), the two runs are compared: a bucket recorded absent now must not
have held objects then.`);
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
      delete process.env.BACKUP_REMOTES;
    }
    verify();
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
