import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { lookup } from 'dns/promises';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createRcloneIo,
  parseBackupRemotes,
  publishToRemotes,
  writeRcloneConfig,
} from './backup-destinations';
import {
  MANIFEST_VERSION,
  previousManifestPath,
  type BackupManifest,
  type StorageBucketRecord,
} from './backup-verify';

/**
 * Off-Supabase encrypted archive — Plan 023 step 2, Goldfish blocker 6.
 *
 * Four behaviours are deliberate:
 *   1. Nothing is swallowed. A missing secret, an unreachable Storage bucket or a
 *      failed upload to any destination exits non-zero with a named error, so the
 *      nightly workflow goes red and the alert step fires.
 *   2. The archive is complete enough to restore: the public schema, the auth
 *      schema (users and MFA factors), and every Storage bucket the app writes to.
 *   3. Storage objects are pulled from the Supabase Storage S3 endpoint named by
 *      BACKUP_STORAGE_SOURCE, tarred, and encrypted with the same passphrase as
 *      the database dumps. No plaintext PDF is ever uploaded: the receipts and
 *      statements buckets contain customer documents, and the destinations are a
 *      Google Drive and a NAS, not a private bucket.
 *   4. A bucket that does not exist yet is not a failure. The app creates
 *      `receipts` and `statements` on the first upload, so a project with no
 *      receipts has neither bucket. That case is recorded as `bucket_absent`
 *      with zero objects and warns; a bucket that exists but cannot be listed
 *      or read still fails the run, because that is a broken credential or a
 *      deleted bucket, not a quiet night.
 *
 * Destinations are rclone remotes (`BACKUP_REMOTES`), and the rclone config is
 * one base64 secret (`RCLONE_CONFIG_B64`) written to a 0600 file for the length
 * of the run. There is no AWS destination any more: no bucket, no IAM user, no
 * `BACKUP_ACCESS_KEY_ID`. The only AWS CLI use left is reading Supabase
 * Storage's S3-compatible endpoint.
 *
 * Secrets are read from the environment only. They are never logged, and the
 * passphrase reaches gpg over stdin, never as an argument.
 */

const DB_ENV = ['DIRECT_DATABASE_URL', 'BACKUP_GPG_PASSPHRASE'] as const;
const DESTINATION_ENV = ['BACKUP_REMOTES', 'RCLONE_CONFIG_B64'] as const;
const STORAGE_ENV = [
  'BACKUP_STORAGE_SOURCE',
  // Supabase Storage S3 keys: they can read the source buckets and nothing else.
  'BACKUP_STORAGE_ACCESS_KEY_ID',
  'BACKUP_STORAGE_SECRET_ACCESS_KEY',
] as const;

/** Created by the app itself; the previous runbook named two buckets that do not exist. */
const STORAGE_BUCKETS = ['receipts', 'statements'] as const;

/** Where the local pointer to the last successful run is written. */
export function manifestPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.BACKUP_MANIFEST_PATH?.trim() || path.join(os.tmpdir(), 'clt-backup-manifest.json');
}

/**
 * BACKUP_STORAGE_LOCAL_DIR turns the Storage half into a drill: buckets are read
 * from a directory laid out as `<dir>/<bucket>/<object>` instead of Supabase
 * Storage. The destination half is NOT skipped — the drill publishes to local
 * rclone remotes, so the same upload code runs.
 */
export function storageMirrorDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.BACKUP_STORAGE_LOCAL_DIR?.trim();
  return dir ? path.resolve(dir) : null;
}

export function assertEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  const required: string[] = [...DB_ENV, ...DESTINATION_ENV];
  if (!storageMirrorDir(env)) required.push(...STORAGE_ENV);
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`missing_environment: ${missing.join(', ')}`);
  }
}

export interface DatabaseTarget {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
  sslmode: string;
  /** `pooler` when the host is Supabase's pooler, `direct` otherwise. */
  kind: 'direct' | 'pooler';
}

/**
 * Read the Postgres URL the dump uses.
 *
 * Either connection string is accepted: the direct one (`db.<ref>.supabase.co`)
 * or the **Session** pooler (`aws-0-<region>.pooler.supabase.com:5432`,
 * username `<db-user>.<project-ref>`). GitHub's hosted runners have no IPv6
 * route and the direct host may publish an AAAA record only; the Session pooler
 * answers on IPv4. The transaction pooler (port 6543) is refused by name: it
 * multiplexes connections and cannot carry `pg_dump`.
 */
export function parseDatabaseUrl(raw: string): DatabaseTarget {
  const value = raw.trim();
  if (!value) throw new Error('invalid_database_url: DIRECT_DATABASE_URL is empty');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid_database_url: not a URL');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error(`invalid_database_url: protocol must be postgresql://, got ${url.protocol}`);
  }
  if (!url.hostname) throw new Error('invalid_database_url: no host');
  if (!url.username) throw new Error('invalid_database_url: no user');

  const port = url.port || '5432';
  if (port === '6543') {
    throw new Error(
      'invalid_database_url: port 6543 is the Transaction pooler, which cannot run pg_dump. ' +
        'Use the direct connection or the Session pooler (port 5432)',
    );
  }

  const host = url.hostname;
  const kind: 'direct' | 'pooler' = /\.pooler\.supabase\.com$/i.test(host) ? 'pooler' : 'direct';
  if (kind === 'pooler' && !url.username.includes('.')) {
    throw new Error(
      'invalid_database_url: the Session pooler user must be <db-user>.<project-ref> ' +
        `(for example clt_backup_reader.abcdefghijklmnop), got ${url.username}`,
    );
  }

  return {
    host,
    port,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, '') || 'postgres',
    sslmode: url.searchParams.get('sslmode') || 'require',
    kind,
  };
}

/** `ipv6-only` is the case GitHub's IPv4-only runners cannot reach. */
export function classifyAddresses(addresses: string[]): 'ipv4' | 'ipv6-only' | 'unresolved' {
  if (addresses.some((address) => !address.includes(':'))) return 'ipv4';
  return addresses.some((address) => address.includes(':')) ? 'ipv6-only' : 'unresolved';
}

/**
 * Fail early and in words when the database host has no IPv4 address, instead of
 * letting pg_dump die on "Network is unreachable" halfway through the night.
 */
export async function assertIpv4DatabaseHost(host: string): Promise<void> {
  let addresses: string[];
  try {
    addresses = (await lookup(host, { all: true })).map((entry) => entry.address);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'lookup failed';
    throw new Error(`database_host_unresolvable: ${host} (${code})`);
  }
  const reachable = classifyAddresses(addresses);
  if (reachable === 'ipv4') return;
  if (reachable === 'unresolved') {
    throw new Error(`database_host_unresolvable: ${host} returned no address`);
  }
  throw new Error(
    `database_host_ipv6_only: ${host} resolves to IPv6 only (${addresses.join(', ')}), ` +
      "but GitHub's runners have no IPv6 route. Use the Session pooler string instead: " +
      'host aws-0-<region>.pooler.supabase.com, port 5432, user <db-user>.<project-ref> ' +
      '(see docs/runbooks/BACKUP_RESTORE.md §2.1)',
  );
}

/**
 * The Storage S3 endpoint, e.g.
 *   https://<project-ref>.storage.supabase.co/storage/v1/s3
 * A bare `s3://bucket/prefix` source is refused: the source has to name an
 * endpoint, not a path.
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
 * folder. Nothing is uploaded from here: the whole staging tree is tarred and
 * encrypted as one file (step 4b), so no plaintext receipt reaches a remote.
 */
function pullStorageBucket(
  bucket: string,
  stagingRoot: string,
  endpoint: string,
  region: string,
  sourceEnv: NodeJS.ProcessEnv,
): StorageBucketRecord {
  const staging = path.join(stagingRoot, bucket);
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 });

  if (probeStorageBucket(bucket, endpoint, region, sourceEnv) === 'absent') {
    console.warn(
      `storage bucket ${bucket} does not exist at ${endpoint} (no uploads yet); recording bucket_absent with 0 objects.`,
    );
    fs.rmdirSync(staging);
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

export async function executeBackupExport(): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tempDir = path.resolve(os.tmpdir(), `clt-backup-${timestamp}`);

  assertEnvironment();
  const remotes = parseBackupRemotes(process.env.BACKUP_REMOTES);
  if (remotes.length === 0) throw new Error('missing_environment: BACKUP_REMOTES');

  const target = parseDatabaseUrl(process.env.DIRECT_DATABASE_URL as string);
  const passphrase = process.env.BACKUP_GPG_PASSPHRASE as string;
  const region = process.env.BACKUP_STORAGE_REGION || 'ap-southeast-1';

  console.info(
    `database target: ${target.kind} ${target.host}:${target.port}/${target.database} as ${target.user}`,
  );
  await assertIpv4DatabaseHost(target.host);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: target.host,
    PGPORT: target.port,
    PGUSER: target.user,
    PGPASSWORD: target.password,
    PGDATABASE: target.database,
    PGSSLMODE: target.sslmode,
  };

  // Reading the Supabase Storage S3 endpoint needs the Storage access keys.
  const sourceEnv: NodeJS.ProcessEnv = {
    ...env,
    AWS_ACCESS_KEY_ID: process.env.BACKUP_STORAGE_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.BACKUP_STORAGE_SECRET_ACCESS_KEY,
    AWS_DEFAULT_REGION: region,
  };

  const mirrorRoot = storageMirrorDir();
  const endpoint = mirrorRoot ? '' : parseStorageEndpoint(process.env.BACKUP_STORAGE_SOURCE ?? '');

  console.info(`Starting off-Supabase archive at ${timestamp} -> ${remotes.join(', ')}`);
  fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

  let configPath: string | null = null;

  try {
    // 0. The rclone configuration, readable only by this process.
    configPath = writeRcloneConfig(process.env.RCLONE_CONFIG_B64 as string, tempDir);
    const io = createRcloneIo(configPath);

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

    // 3. Storage objects, before anything is uploaded so a broken bucket fails
    //    before a partial archive is published.
    const bucketRecords: StorageBucketRecord[] = [];
    let archivedObjects = 0;
    let archivedBytes = 0;
    const storageRoot = path.join(tempDir, 'storage');
    fs.mkdirSync(storageRoot, { recursive: true, mode: 0o700 });
    for (const storageBucket of STORAGE_BUCKETS) {
      const record = mirrorRoot
        ? copyLocalBucket(storageBucket, mirrorRoot, tempDir)
        : pullStorageBucket(
            storageBucket,
            path.join(tempDir, 'storage-staging'),
            endpoint,
            region,
            sourceEnv,
          );
      // copyLocalBucket already writes into tempDir/storage; the pulled tree is
      // moved there so one tar covers every bucket in one layout.
      if (!mirrorRoot) {
        const staged = path.join(tempDir, 'storage-staging', storageBucket);
        if (record.objects > 0 && fs.existsSync(staged)) {
          fs.cpSync(staged, path.join(storageRoot, storageBucket), { recursive: true });
        }
      }
      bucketRecords.push(record);
      archivedObjects += record.objects;
      archivedBytes += record.bytes;
    }

    // 4. Encrypt: the two dumps, then the whole storage tree as one bundle.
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

    // 4b. The receipts and statements PDFs are customer documents: they leave
    //     this machine only inside a GPG file, never as a plaintext tree.
    const bundlePlain = path.join(tempDir, 'storage_bundle.tar.gz');
    console.info('tar: bundling the staged Storage tree...');
    run('tar', ['-czf', bundlePlain, '-C', tempDir, 'storage'], env);
    const bundleName = `storage_bundle_${timestamp}.tar.gz.gpg`;
    console.info('gpg: encrypting the Storage bundle...');
    encrypt(bundlePlain, path.join(tempDir, bundleName), passphrase, env);
    encrypted.push({ file: path.join(tempDir, bundleName), key: `daily/${bundleName}` });

    // 5. The manifest names the encrypted files, their hashes and the buckets.
    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      completedAt: new Date().toISOString(),
      remotes,
      files: encrypted.map(({ file, key }) => ({
        key,
        sha256: sha256(file),
        bytes: fs.statSync(file).size,
      })),
      storage: {
        source: mirrorRoot ? `local:${mirrorRoot}` : endpoint,
        buckets: bucketRecords,
        objects: archivedObjects,
        bytes: archivedBytes,
      },
    };
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;

    // Stash the run being replaced before the new manifest takes its place, so
    // the verifier can tell a bucket that never existed from one that lost its
    // objects. Failure to read it is a first run, not a backup failure.
    const previousFile = previousManifestPath();
    if (previousFile) {
      fs.mkdirSync(path.dirname(previousFile), { recursive: true });
      // Ask the remote whether it has one rather than asking rclone to fetch a
      // missing file: that retries three times and logs three errors for a
      // perfectly normal first run.
      let hasPrevious = false;
      try {
        hasPrevious = io
          .listFiles(remotes[0], 'daily')
          .some((file) => file.name === 'manifest.json');
      } catch {
        hasPrevious = false;
      }
      if (hasPrevious) {
        io.downloadFile(remotes[0], 'daily/manifest.json', previousFile);
        console.info(`previous manifest kept from ${remotes[0]} for comparison: ${previousFile}`);
      } else {
        fs.rmSync(previousFile, { force: true });
        console.info(`no previous manifest on ${remotes[0]} (first run, or never succeeded).`);
      }
    }

    const localManifest = manifestPath();
    fs.mkdirSync(path.dirname(localManifest), { recursive: true });
    fs.writeFileSync(localManifest, manifestJson, { mode: 0o600 });

    // 6. Stage what is published: today's dumps and the timestamped manifest in
    //    `daily/`, the pointer manifest separately so it lands last.
    const publishDir = path.join(tempDir, 'publish');
    const publishDaily = path.join(publishDir, 'daily');
    fs.mkdirSync(publishDaily, { recursive: true, mode: 0o700 });
    for (const { file, key } of encrypted) {
      fs.copyFileSync(file, path.join(publishDaily, path.basename(key)));
    }
    fs.writeFileSync(path.join(publishDaily, `manifest_${timestamp}.json`), manifestJson, {
      mode: 0o600,
    });
    const publishManifest = path.join(publishDir, 'manifest.json');
    fs.writeFileSync(publishManifest, manifestJson, { mode: 0o600 });

    // 7. Every remote gets the same files. Any failure fails the run and names
    //    the remote.
    publishToRemotes(remotes, publishDaily, publishManifest, io);

    const absentBuckets = bucketRecords.filter((record) => record.bucket_absent);
    console.info(
      `Archive complete: ${encrypted.length} encrypted files (ledger, auth, storage bundle), ` +
        `${STORAGE_BUCKETS.length} buckets (${absentBuckets.length} absent), ` +
        `${archivedObjects} storage objects, published to ${remotes.length} remote(s).`,
    );
    for (const absent of absentBuckets) {
      console.warn(
        `bucket_absent: ${absent.name} does not exist in Storage yet; nothing to archive.`,
      );
    }
    console.info(`Last-run manifest: ${localManifest}`);
  } finally {
    // The rclone config carries the Drive refresh token and the NAS password.
    if (configPath) fs.rmSync(configPath, { force: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('backup-export.ts')) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.info(`
Usage: tsx scripts/ops/backup-export.ts

Required environment:
  DIRECT_DATABASE_URL      Postgres URL, port 5432. Either the direct connection
                           or the Session pooler string
                           (postgresql://<db-user>.<project-ref>:<password>@
                           aws-0-<region>.pooler.supabase.com:5432/postgres)
  BACKUP_GPG_PASSPHRASE    AES-256 passphrase, read over stdin and never logged
  BACKUP_REMOTES           comma-separated rclone remote paths, e.g.
                           gdrive:clt-backups,nas:clt-backups
  RCLONE_CONFIG_B64        base64 of rclone.conf; written to a 0600 temp file
                           and deleted at the end of the run, never logged
  BACKUP_STORAGE_SOURCE    Supabase Storage S3 endpoint, e.g.
                           https://<project-ref>.storage.supabase.co/storage/v1/s3
  BACKUP_STORAGE_ACCESS_KEY_ID
  BACKUP_STORAGE_SECRET_ACCESS_KEY
                           Supabase Storage S3 keys (read the source buckets)
Optional environment:
  BACKUP_STORAGE_REGION    default ap-southeast-1
  BACKUP_MANIFEST_PATH     where the last-run manifest is written locally
  BACKUP_STORAGE_LOCAL_DIR drill mode: read buckets from <dir>/<bucket>/...
                           (required to run against a local Supabase)

Dumps public and auth, encrypts both with AES-256, tars and encrypts the
receipts/statements tree, and copies all three files plus a manifest to every
remote in BACKUP_REMOTES. A bucket that does not exist yet is recorded as
bucket_absent with 0 objects; a bucket that cannot be listed or read fails the
run, as does any remote. Pruning is a separate step: backup-prune.ts.`);
    process.exit(0);
  }

  executeBackupExport().catch((err: unknown) => {
    console.error('backup_export_failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
