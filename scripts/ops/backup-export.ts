import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  MANIFEST_VERSION,
  previousManifestPath,
  type BackupManifest,
  type StorageBucketRecord,
} from './backup-verify';

/**
 * Off-Supabase encrypted archive — Plan 023 step 2, Goldfish blocker 6.
 *
 * Three behaviours are deliberate:
 *   1. Nothing is swallowed. A missing secret, an unreachable Storage bucket or a
 *      failed upload exits non-zero with a named error, so the nightly workflow
 *      goes red and the alert step fires.
 *   2. The archive is complete enough to restore: the public schema, the auth
 *      schema (users and MFA factors), and every Storage bucket the app writes to.
 *   3. Storage objects are pulled from the Supabase Storage S3 endpoint named by
 *      BACKUP_STORAGE_SOURCE, then pushed to the destination bucket. They cannot
 *      be one `aws s3 sync` call: `--endpoint-url` applies to both sides of a
 *      sync, so a single call either reads from the wrong service or writes to
 *      it. The old `${BACKUP_STORAGE_SOURCE}/${bucket}` string was neither a
 *      valid aws path nor a bucket the keys could reach.
 *   4. A bucket that does not exist yet is not a failure. The app creates
 *      `receipts` and `statements` on the first upload, so a project with no
 *      receipts has neither bucket. That case is recorded as `bucket_absent`
 *      with zero objects and warns; a bucket that exists but cannot be listed
 *      or read still fails the run, because that is a broken credential or a
 *      deleted bucket, not a quiet night.
 *
 * Secrets are read from the environment only. They are never logged, and the
 * passphrase reaches gpg over stdin, never as an argument.
 */

const DB_ENV = ['DIRECT_DATABASE_URL', 'BACKUP_GPG_PASSPHRASE'] as const;
const S3_ENV = [
  'BACKUP_STORAGE_BUCKET',
  'BACKUP_STORAGE_SOURCE',
  // Supabase Storage S3 keys: they can read the source buckets and nothing else.
  'BACKUP_STORAGE_ACCESS_KEY_ID',
  'BACKUP_STORAGE_SECRET_ACCESS_KEY',
  // AWS keys for the destination bucket. They are a different account and a
  // different credential; the previous single pair could not reach the source.
  'BACKUP_ACCESS_KEY_ID',
  'BACKUP_SECRET_ACCESS_KEY',
] as const;

/** Created by the app itself; the previous runbook named two buckets that do not exist. */
const STORAGE_BUCKETS = ['receipts', 'statements'] as const;

/**
 * BACKUP_LOCAL_DIR turns the run into a drill: dumps and encrypts exactly as the
 * nightly job does, then writes the archive to a local directory instead of
 * uploading it. It exists so a restore drill can use this script against local
 * Supabase, where there is no backup bucket.
 */
export function localMode(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.BACKUP_LOCAL_DIR?.trim();
  return dir ? path.resolve(dir) : null;
}

/** Where the local pointer to the last successful run is written. */
export function manifestPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.BACKUP_MANIFEST_PATH?.trim() || path.join(os.tmpdir(), 'clt-backup-manifest.json');
}

export function assertEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  const required = localMode(env) ? [...DB_ENV] : [...DB_ENV, ...S3_ENV];
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`missing_environment: ${missing.join(', ')}`);
  }
}

/**
 * The Storage S3 endpoint, e.g.
 *   https://<project-ref>.storage.supabase.co/storage/v1/s3
 * A bare `s3://bucket/prefix` source is refused: the destination is an S3
 * bucket and the source is a different S3-compatible service, so the source
 * has to name an endpoint, not a path.
 */
export function parseStorageEndpoint(raw: string): string {
  const value = raw.trim().replace(/\/+$/, '');
  if (!value) throw new Error('invalid_storage_endpoint: empty');
  if (value.startsWith('s3://')) {
    throw new Error(
      'invalid_storage_endpoint: BACKUP_STORAGE_SOURCE must be the Supabase Storage S3 endpoint ' +
        '(https://<project-ref>.storage.supabase.co/storage/v1/s3), not an s3:// path',
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid_storage_endpoint: ${value} is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`invalid_storage_endpoint: ${value} must be http(s)`);
  }
  if (url.search || url.hash) {
    throw new Error(`invalid_storage_endpoint: ${value} must not carry a query or fragment`);
  }
  return value;
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { env, stdio: ['pipe', 'inherit', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 2).join(' ')} exited with status ${String(result.status)}`,
    );
  }
}

/** gpg needs the passphrase on fd 0; execSync has no input option. */
function encrypt(file: string, output: string, passphrase: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync(
    'gpg',
    [
      '--batch',
      '--yes',
      '--pinentry-mode',
      'loopback',
      '--passphrase-fd',
      '0',
      '--symmetric',
      '--cipher-algo',
      'AES256',
      '-o',
      output,
      file,
    ],
    { input: passphrase, env, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`gpg exited with status ${String(result.status)}`);
  }
}

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function countFiles(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath ?? dir, entry.name);
    files += 1;
    bytes += fs.statSync(full).size;
  }
  return { files, bytes };
}

async function uploadFile(
  file: string,
  bucket: string,
  key: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  run('aws', ['s3', 'cp', file, `s3://${bucket}/${key}`, '--sse', 'AES256'], env);
}

export type BucketProbeState = 'present' | 'absent' | 'unreachable';

/**
 * Read an `aws s3 ls` outcome.
 *
 * Only S3's explicit no-such-bucket answer means "absent". A bare 404 is not
 * enough: a wrong endpoint path, a proxy and a missing bucket all answer 404, and
 * treating those as "absent" would archive nothing while reporting success. So
 * AccessDenied, an expired key, a wrong endpoint, a network failure and any
 * unrecognised error are all "unreachable" and fail the run.
 */
export function classifyBucketProbe(status: number | null, stderr: string): BucketProbeState {
  if (status === 0) return 'present';
  return /NoSuchBucket|specified bucket does not exist/i.test(stderr) ? 'absent' : 'unreachable';
}

/**
 * Present, absent, or a hard failure. `env` carries the Storage source
 * credentials (see sourceEnv below).
 */
function probeStorageBucket(
  bucket: string,
  endpoint: string,
  region: string,
  env: NodeJS.ProcessEnv,
): BucketProbeState {
  const result = spawnSync(
    'aws',
    ['s3', 'ls', `s3://${bucket}`, '--endpoint-url', endpoint, '--region', region],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (result.error) throw result.error;
  const state = classifyBucketProbe(result.status, result.stderr?.toString() ?? '');
  if (state !== 'unreachable') return state;
  const detail = (result.stderr?.toString() ?? '').trim().split('\n').slice(-1)[0] ?? '';
  throw new Error(
    `storage_bucket_unreachable: s3://${bucket} at ${endpoint}${detail ? ` (${detail})` : ''}`,
  );
}

/**
 * Pull one Storage bucket from the Supabase S3 endpoint into a local staging
 * folder, then push that folder to the destination bucket. Two calls, because
 * one `aws s3 sync` cannot address two S3 services at once.
 */
function syncStorageBucket(
  bucket: string,
  stagingRoot: string,
  endpoint: string,
  region: string,
  destination: string,
  sourceEnv: NodeJS.ProcessEnv,
  destinationEnv: NodeJS.ProcessEnv,
): StorageBucketRecord {
  const staging = path.join(stagingRoot, bucket);
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 });

  if (probeStorageBucket(bucket, endpoint, region, sourceEnv) === 'absent') {
    console.warn(
      `storage bucket ${bucket} does not exist at ${endpoint} (no uploads yet); recording bucket_absent with 0 objects.`,
    );
    return { name: bucket, objects: 0, bytes: 0, bucket_absent: true };
  }

  console.info(`aws s3 sync: s3://${bucket} (${endpoint}) -> staging/${bucket}`);
  run(
    'aws',
    [
      's3',
      'sync',
      `s3://${bucket}`,
      staging,
      '--endpoint-url',
      endpoint,
      '--region',
      region,
      '--only-show-errors',
    ],
    sourceEnv,
  );

  const counts = countFiles(staging);
  if (counts.files === 0) {
    console.info(`storage bucket ${bucket} is empty; recording zero objects.`);
  }

  console.info(`aws s3 sync: staging/${bucket} -> s3://${destination}/storage/${bucket}`);
  run(
    'aws',
    [
      's3',
      'sync',
      staging,
      `s3://${destination}/storage/${bucket}`,
      '--sse',
      'AES256',
      '--only-show-errors',
    ],
    destinationEnv,
  );
  return { name: bucket, objects: counts.files, bytes: counts.bytes };
}

/**
 * Drill path: copy a bucket mirror laid out as `<dir>/<bucket>/<object path>`.
 * A missing mirror directory stands in for a bucket that does not exist, which
 * is the production case before the first upload.
 */
function copyLocalBucket(
  bucket: string,
  mirrorRoot: string,
  archiveRoot: string,
): StorageBucketRecord {
  const source = path.join(mirrorRoot, bucket);
  if (!fs.existsSync(source)) {
    console.warn(
      `storage bucket ${bucket} has no local mirror at ${source} (no uploads yet); recording bucket_absent with 0 objects.`,
    );
    return { name: bucket, objects: 0, bytes: 0, bucket_absent: true };
  }
  const destination = path.join(archiveRoot, 'storage', bucket);
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  fs.cpSync(source, destination, { recursive: true });
  const counts = countFiles(destination);
  return { name: bucket, objects: counts.files, bytes: counts.bytes };
}

/**
 * Keep the manifest this run is about to replace, so the verifier can tell a
 * bucket that never existed from one that lost its objects.
 */
function capturePreviousManifest(
  bucket: string,
  destination: string,
  env: NodeJS.ProcessEnv,
): void {
  const result = spawnSync('aws', ['s3', 'cp', `s3://${bucket}/daily/manifest.json`, destination], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // No previous manifest is a normal first run, not a backup failure.
  if (result.status !== 0 || result.error) {
    fs.rmSync(destination, { force: true });
    console.info('no previous manifest in the bucket (first run, or never succeeded).');
    return;
  }
  console.info(`previous manifest kept for comparison: ${destination}`);
}

export async function executeBackupExport(): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tempDir = path.resolve(os.tmpdir(), `clt-backup-${timestamp}`);
  const archiveDir = localMode();

  assertEnvironment();

  const directDbUrl = process.env.DIRECT_DATABASE_URL as string;
  const passphrase = process.env.BACKUP_GPG_PASSPHRASE as string;
  const region = process.env.BACKUP_STORAGE_REGION || 'ap-southeast-1';

  const parsedDb = new URL(directDbUrl);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: parsedDb.hostname,
    PGPORT: parsedDb.port || '5432',
    PGUSER: parsedDb.username,
    PGPASSWORD: parsedDb.password,
    PGDATABASE: parsedDb.pathname.replace(/^\//, '') || 'postgres',
    PGSSLMODE: parsedDb.searchParams.get('sslmode') || 'require',
    AWS_ACCESS_KEY_ID: process.env.BACKUP_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.BACKUP_SECRET_ACCESS_KEY,
    AWS_DEFAULT_REGION: region,
  };

  // Reading the Supabase Storage S3 endpoint needs the Storage access keys,
  // not the destination bucket's AWS keys.
  const sourceEnv: NodeJS.ProcessEnv = {
    ...env,
    AWS_ACCESS_KEY_ID: process.env.BACKUP_STORAGE_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.BACKUP_STORAGE_SECRET_ACCESS_KEY,
  };

  const bucket = process.env.BACKUP_STORAGE_BUCKET?.trim() ?? '';
  const endpoint = archiveDir ? '' : parseStorageEndpoint(process.env.BACKUP_STORAGE_SOURCE ?? '');
  const mirrorRoot = archiveDir
    ? path.resolve(process.env.BACKUP_STORAGE_LOCAL_DIR?.trim() || '')
    : '';
  if (archiveDir && !process.env.BACKUP_STORAGE_LOCAL_DIR?.trim()) {
    throw new Error('missing_environment: BACKUP_STORAGE_LOCAL_DIR');
  }

  console.info(
    archiveDir
      ? `Starting off-Supabase archive at ${timestamp} in LOCAL MODE (drill): ${archiveDir}`
      : `Starting off-Supabase archive at ${timestamp}...`,
  );
  fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

  try {
    // 1. Public schema, re-runnable on restore.
    const publicDump = path.join(tempDir, 'ledger_snapshot.sql');
    console.info('pg_dump: public schema...');
    run(
      'pg_dump',
      [
        '--schema=public',
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-privileges',
        '-f',
        publicDump,
      ],
      env,
    );

    // 2. Auth schema: users, identities and MFA factors. Without it a restore
    //    brings back no logins and no 2FA enrolment. No --clean: this restores
    //    into a fresh instance and must not drop the target's auth schema.
    const authDump = path.join(tempDir, 'auth_snapshot.sql');
    console.info('pg_dump: auth schema...');
    run('pg_dump', ['--schema=auth', '--no-owner', '--no-privileges', '-f', authDump], env);

    // 3. Encrypt both.
    const encrypted: Array<{ file: string; key: string }> = [];
    for (const [source, name] of [
      [publicDump, `ledger_snapshot_${timestamp}.sql.gpg`],
      [authDump, `auth_snapshot_${timestamp}.sql.gpg`],
    ] as const) {
      const output = path.join(tempDir, name);
      console.info(`gpg: encrypting ${path.basename(source)}...`);
      encrypt(source, output, passphrase, env);
      encrypted.push({ file: output, key: `daily/${name}` });
    }

    // 4. Storage objects, before the upload so a broken bucket fails before
    //    anything is published as a complete archive.
    const bucketRecords: StorageBucketRecord[] = [];
    let archivedObjects = 0;
    let archivedBytes = 0;
    for (const storageBucket of STORAGE_BUCKETS) {
      const record = archiveDir
        ? copyLocalBucket(storageBucket, mirrorRoot, tempDir)
        : syncStorageBucket(
            storageBucket,
            path.join(tempDir, 'storage-staging'),
            endpoint,
            region,
            bucket,
            sourceEnv,
            env,
          );
      bucketRecords.push(record);
      archivedObjects += record.objects;
      archivedBytes += record.bytes;
    }

    // 5. Upload the encrypted dumps, then the manifest that names them.
    if (archiveDir) {
      fs.mkdirSync(path.join(archiveDir, 'daily'), { recursive: true, mode: 0o700 });
      for (const { file, key } of encrypted) {
        fs.copyFileSync(file, path.join(archiveDir, key));
      }
      // Nothing to copy when every bucket is absent: there is no storage folder
      // at all, and copying it would fail the whole run.
      const stagedStorage = path.join(tempDir, 'storage');
      if (fs.existsSync(stagedStorage)) {
        fs.mkdirSync(path.join(archiveDir, 'storage'), { recursive: true, mode: 0o700 });
        fs.cpSync(stagedStorage, path.join(archiveDir, 'storage'), { recursive: true });
      }
    } else {
      for (const { file, key } of encrypted) {
        console.info(`aws s3 cp: s3://${bucket}/${key}`);
        await uploadFile(file, bucket, key, env);
      }
    }

    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      completedAt: new Date().toISOString(),
      files: encrypted.map(({ file, key }) => ({
        key,
        sha256: sha256(file),
        bytes: fs.statSync(file).size,
      })),
      storage: {
        source: archiveDir ? `local:${mirrorRoot}` : endpoint,
        buckets: bucketRecords,
        objects: archivedObjects,
        bytes: archivedBytes,
      },
    };

    // Stash the run being replaced before the new manifest takes its place.
    const previousFile = previousManifestPath();
    if (previousFile) {
      fs.mkdirSync(path.dirname(previousFile), { recursive: true });
      if (archiveDir) {
        const archived = path.join(archiveDir, 'daily', 'manifest.json');
        if (fs.existsSync(archived)) fs.copyFileSync(archived, previousFile);
      } else {
        capturePreviousManifest(bucket, previousFile, env);
      }
    }

    const localManifest = manifestPath();
    fs.mkdirSync(path.dirname(localManifest), { recursive: true });
    fs.writeFileSync(localManifest, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

    if (archiveDir) {
      fs.writeFileSync(
        path.join(archiveDir, 'daily', 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        { mode: 0o600 },
      );
    } else {
      // `latest` is what the verifier reads; the timestamped copy is the audit trail.
      const manifestFile = path.join(tempDir, 'manifest.json');
      fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
      await uploadFile(manifestFile, bucket, 'daily/manifest.json', env);
      await uploadFile(manifestFile, bucket, `daily/manifest_${timestamp}.json`, env);
    }

    const absentBuckets = bucketRecords.filter((record) => record.bucket_absent);
    console.info(
      `Archive complete: ${encrypted.length} encrypted files, ${STORAGE_BUCKETS.length} buckets ` +
        `(${absentBuckets.length} absent), ${archivedObjects} storage objects.`,
    );
    for (const absent of absentBuckets) {
      console.warn(
        `bucket_absent: ${absent.name} does not exist in Storage yet; nothing to archive.`,
      );
    }
    console.info(`Last-run manifest: ${localManifest}`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('backup-export.ts')) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.info(`
Usage: tsx scripts/ops/backup-export.ts

Required environment:
  DIRECT_DATABASE_URL      direct Postgres URL (port 5432; poolers cannot pg_dump)
  BACKUP_GPG_PASSPHRASE    AES-256 passphrase, read over stdin and never logged
  BACKUP_STORAGE_BUCKET    destination bucket for the archive
  BACKUP_STORAGE_SOURCE    Supabase Storage S3 endpoint, e.g.
                           https://<project-ref>.storage.supabase.co/storage/v1/s3
  BACKUP_STORAGE_ACCESS_KEY_ID
  BACKUP_STORAGE_SECRET_ACCESS_KEY
                           Supabase Storage S3 keys (read the source buckets)
  BACKUP_ACCESS_KEY_ID     destination credentials (AWS S3)
  BACKUP_SECRET_ACCESS_KEY
Optional environment:
  BACKUP_STORAGE_REGION    default ap-southeast-1
  BACKUP_MANIFEST_PATH     where the last-run manifest is written locally
  BACKUP_LOCAL_DIR         drill mode: write the archive to this directory and
                           skip every S3 upload (local Supabase only)
  BACKUP_STORAGE_LOCAL_DIR drill mode: bucket mirror laid out as <dir>/<bucket>/...
                           (required with BACKUP_LOCAL_DIR)

Dumps public and auth, encrypts both with AES-256, archives the receipts and
statements buckets, and writes a manifest. A bucket that does not exist yet is
recorded as bucket_absent with 0 objects; a bucket that cannot be listed or read
fails the run. Any failure exits non-zero.`);
    process.exit(0);
  }

  executeBackupExport().catch((err: unknown) => {
    console.error('backup_export_failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
