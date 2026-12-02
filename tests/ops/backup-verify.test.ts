import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MANIFEST_VERSION,
  MAX_AGE_MS,
  PREVIOUS_MANIFEST_FILENAME,
  parseManifest,
  verify,
  verifyRemote,
  type BackupManifest,
  type StorageBucketRecord,
} from '../../scripts/ops/backup-verify';
import type { RemoteFile, RemoteIo } from '../../scripts/ops/backup-destinations';

const NOW = Date.parse('2026-12-02T09:00:00Z');
const COMPLETED = '2026-12-02T06:00:00.000Z';
const STAMP = '2026-12-02T06-00-00-000Z';

const ARTIFACTS = [
  `daily/ledger_snapshot_${STAMP}.sql.gpg`,
  `daily/auth_snapshot_${STAMP}.sql.gpg`,
  `daily/storage_bundle_${STAMP}.tar.gz.gpg`,
];

function manifest(buckets: StorageBucketRecord[], completedAt: string = COMPLETED): BackupManifest {
  return {
    version: MANIFEST_VERSION,
    completedAt,
    remotes: ['gdrive:clt-backups'],
    files: ARTIFACTS.map((key) => ({ key, sha256: 'a'.repeat(64), bytes: 1024 })),
    storage: {
      source: 'https://ref.storage.supabase.co/storage/v1/s3',
      buckets,
      objects: buckets.reduce((total, bucket) => total + bucket.objects, 0),
      bytes: buckets.reduce((total, bucket) => total + bucket.bytes, 0),
    },
  };
}

function absent(name: string): StorageBucketRecord {
  return { name, objects: 0, bytes: 0, bucket_absent: true };
}

function empty(name: string): StorageBucketRecord {
  return { name, objects: 0, bytes: 0 };
}

function objects(name: string, count: number): StorageBucketRecord {
  return { name, objects: count, bytes: count * 100 };
}

const directories: string[] = [];

function writeRun(current: BackupManifest, previous?: BackupManifest): NodeJS.ProcessEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clt-verify-test-'));
  directories.push(dir);
  const currentFile = path.join(dir, 'manifest.json');
  fs.writeFileSync(currentFile, JSON.stringify(current));
  if (previous) {
    fs.writeFileSync(path.join(dir, PREVIOUS_MANIFEST_FILENAME), JSON.stringify(previous));
  }
  return { BACKUP_MANIFEST_PATH: currentFile };
}

afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('verify with buckets that do not exist yet', () => {
  it('accepts a bucket recorded absent, and says so', () => {
    const env = writeRun(manifest([absent('receipts'), empty('statements')]));
    expect(() => verify(env, NOW)).not.toThrow();
  });

  it('accepts an absent bucket that was already absent in the previous run', () => {
    const env = writeRun(
      manifest([absent('receipts'), absent('statements')]),
      manifest([absent('receipts'), absent('statements')], '2026-12-01T06:00:00Z'),
    );
    expect(() => verify(env, NOW)).not.toThrow();
  });

  it('accepts a bucket that exists and already holds objects', () => {
    const env = writeRun(
      manifest([objects('receipts', 2), objects('statements', 1)]),
      manifest([empty('receipts'), empty('statements')], '2026-12-01T06:00:00Z'),
    );
    expect(() => verify(env, NOW)).not.toThrow();
  });

  it('fails when a bucket that held objects is now recorded absent', () => {
    const env = writeRun(
      manifest([absent('receipts'), empty('statements')]),
      manifest([objects('receipts', 3), empty('statements')], '2026-12-01T06:00:00Z'),
    );
    expect(() => verify(env, NOW)).toThrow(
      /backup_incomplete: storage bucket receipts is recorded absent, but the previous archive \(2026-12-01T06:00:00Z\) contained 3 objects/,
    );
  });

  it('still fails when a required bucket is missing from the manifest entirely', () => {
    const env = writeRun(manifest([empty('statements')]));
    expect(() => verify(env, NOW)).toThrow(
      /backup_incomplete: storage bucket receipts was not archived/,
    );
  });

  it('fails when the manifest names no encrypted Storage bundle', () => {
    const current = manifest([empty('receipts'), empty('statements')]);
    current.files = current.files.filter((file) => !file.key.includes('storage_bundle'));
    const env = writeRun(current);
    expect(() => verify(env, NOW)).toThrow(
      /backup_incomplete: the manifest names no Storage bundle/,
    );
  });

  it('fails a 37-hour-old manifest under the 36-hour limit', () => {
    expect(MAX_AGE_MS).toBe(36 * 60 * 60 * 1000);
    const env = writeRun(
      manifest([empty('receipts'), empty('statements')], '2026-11-30T19:00:00Z'),
    );
    expect(() => verify(env, NOW)).toThrow(/backup_stale/);
  });
});

describe('parseManifest storage records', () => {
  it('normalises a version 1 manifest that recorded bare bucket names', () => {
    const legacy = {
      version: 1,
      completedAt: COMPLETED,
      files: [{ key: 'daily/x.gpg', sha256: 'a'.repeat(64), bytes: 1 }],
      storage: { source: 's3://source', buckets: ['receipts', 'statements'] },
    };
    const parsed = parseManifest(JSON.stringify(legacy));
    expect(parsed.storage.buckets.map((bucket) => bucket.name)).toEqual(['receipts', 'statements']);
    // A v1 archive never counted objects, so it can never claim they were lost.
    expect(parsed.storage.buckets.every((bucket) => bucket.objects === 0)).toBe(true);
  });

  it('accepts a version 2 manifest and reads the remotes of a version 3 one', () => {
    const v2 = { ...manifest([empty('receipts')]), version: 2, remotes: undefined };
    expect(parseManifest(JSON.stringify(v2)).version).toBe(2);
    const v3 = parseManifest(JSON.stringify(manifest([empty('receipts')])));
    expect(v3.remotes).toEqual(['gdrive:clt-backups']);
  });

  it('rejects a bucket record with no object count', () => {
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...manifest([]),
          storage: { source: 's3', buckets: [{ name: 'receipts' }] },
        }),
      ),
    ).toThrow(/manifest_invalid: storage bucket receipts has no object count/);
  });
});

/** A remote holding exactly the files it is told to hold. */
function remoteIo(
  files: RemoteFile[],
  options: { manifest?: BackupManifest; downloadFails?: boolean } = {},
): RemoteIo {
  return {
    copyDirectory() {},
    copyFile() {},
    downloadFile(_remote, _file, localFile) {
      if (options.downloadFails || !options.manifest) throw new Error('object not found');
      fs.writeFileSync(localFile, JSON.stringify(options.manifest));
    },
    listFiles() {
      return files;
    },
    removeFiles() {},
  };
}

function keyFiles(): RemoteFile[] {
  return [
    ...ARTIFACTS.map((key) => ({ name: path.basename(key), size: 1024 })),
    { name: 'manifest.json', size: 512 },
    { name: `manifest_${STAMP}.json`, size: 512 },
  ];
}

describe('verifyRemote', () => {
  it('reports a healthy destination', () => {
    const io = remoteIo(keyFiles(), {
      manifest: manifest([empty('receipts'), empty('statements')]),
    });
    const report = verifyRemote('gdrive:clt-backups', io, NOW);
    expect(report.ok).toBe(true);
    expect(report.detail).toMatch(/3 encrypted artifacts/);
  });

  it('reports a missing manifest on that destination only', () => {
    const report = verifyRemote(
      'nas:clt-backups',
      remoteIo(keyFiles(), { downloadFails: true }),
      NOW,
    );
    expect(report.ok).toBe(false);
    expect(report.remote).toBe('nas:clt-backups');
    expect(report.detail).toMatch(/backup_manifest_missing/);
  });

  it('reports a stale destination', () => {
    const io = remoteIo(keyFiles(), {
      manifest: manifest([empty('receipts')], '2026-11-30T00:00:00Z'),
    });
    const report = verifyRemote('gdrive:clt-backups', io, NOW);
    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/backup_stale/);
  });

  it('reports a zero-byte artifact as incomplete', () => {
    const files = keyFiles().map((file) =>
      file.name.startsWith('auth_snapshot') ? { ...file, size: 0 } : file,
    );
    const io = remoteIo(files, { manifest: manifest([empty('receipts'), empty('statements')]) });
    const report = verifyRemote('gdrive:clt-backups', io, NOW);
    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/zero-byte artifacts: auth_snapshot_/);
  });

  it('reports an artifact that never reached this destination', () => {
    const files = keyFiles().filter((file) => !file.name.startsWith('storage_bundle'));
    const io = remoteIo(files, { manifest: manifest([empty('receipts'), empty('statements')]) });
    const report = verifyRemote('nas:clt-backups', io, NOW);
    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/missing on this remote: storage_bundle_/);
  });
});
