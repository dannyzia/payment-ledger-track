import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MANIFEST_VERSION,
  PREVIOUS_MANIFEST_FILENAME,
  parseManifest,
  verify,
  type BackupManifest,
  type StorageBucketRecord,
} from '../../scripts/ops/backup-verify';

const NOW = Date.parse('2026-12-02T09:00:00Z');
const COMPLETED = '2026-12-02T06:00:00.000Z';

function manifest(buckets: StorageBucketRecord[], completedAt: string = COMPLETED): BackupManifest {
  return {
    version: MANIFEST_VERSION,
    completedAt,
    files: [{ key: 'daily/ledger_snapshot.sql.gpg', sha256: 'a'.repeat(64), bytes: 1024 }],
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
