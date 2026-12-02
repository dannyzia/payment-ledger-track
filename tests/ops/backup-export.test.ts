import { describe, expect, it } from 'vitest';
import {
  assertEnvironment,
  classifyBucketProbe,
  localMode,
  parseStorageEndpoint,
} from '../../scripts/ops/backup-export';

const FULL_ENV = {
  DIRECT_DATABASE_URL: 'postgresql://u:p@db.example.com:5432/postgres?sslmode=require',
  BACKUP_GPG_PASSPHRASE: 'passphrase',
  BACKUP_STORAGE_BUCKET: 'clt-backups',
  BACKUP_STORAGE_SOURCE: 'https://ref.storage.supabase.co/storage/v1/s3',
  BACKUP_STORAGE_ACCESS_KEY_ID: 'storage-key',
  BACKUP_STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
  BACKUP_ACCESS_KEY_ID: 'aws-key',
  BACKUP_SECRET_ACCESS_KEY: 'aws-secret',
};

describe('parseStorageEndpoint', () => {
  it('accepts the Supabase Storage S3 endpoint and drops trailing slashes', () => {
    expect(parseStorageEndpoint('https://ref.storage.supabase.co/storage/v1/s3/')).toBe(
      'https://ref.storage.supabase.co/storage/v1/s3',
    );
  });

  it('accepts a plain http endpoint for a local drill stack', () => {
    expect(parseStorageEndpoint('http://127.0.0.1:54321/storage/v1/s3')).toBe(
      'http://127.0.0.1:54321/storage/v1/s3',
    );
  });

  it('refuses an s3:// path: the source is an endpoint, not a bucket', () => {
    expect(() => parseStorageEndpoint('s3://receipts/2026')).toThrow(/invalid_storage_endpoint/);
  });

  it('refuses a value that is not a URL', () => {
    expect(() => parseStorageEndpoint('receipts')).toThrow(/invalid_storage_endpoint/);
  });

  it('refuses an endpoint carrying a query or fragment', () => {
    expect(() => parseStorageEndpoint('https://ref.storage.supabase.co/s3?x=1')).toThrow(
      /invalid_storage_endpoint/,
    );
    expect(() => parseStorageEndpoint('https://ref.storage.supabase.co/s3#x')).toThrow(
      /invalid_storage_endpoint/,
    );
  });
});

describe('assertEnvironment', () => {
  it('accepts a complete production environment', () => {
    expect(() => assertEnvironment({ ...FULL_ENV })).not.toThrow();
  });

  it('names every missing secret instead of swallowing it', () => {
    expect(() => assertEnvironment({})).toThrow(
      /missing_environment: DIRECT_DATABASE_URL, BACKUP_GPG_PASSPHRASE, BACKUP_STORAGE_BUCKET/,
    );
  });

  it('requires both credential pairs: Storage source and AWS destination', () => {
    const withoutStorageKeys = {
      ...FULL_ENV,
      BACKUP_STORAGE_ACCESS_KEY_ID: '',
      BACKUP_STORAGE_SECRET_ACCESS_KEY: '',
    };
    expect(() => assertEnvironment(withoutStorageKeys)).toThrow(
      /BACKUP_STORAGE_ACCESS_KEY_ID, BACKUP_STORAGE_SECRET_ACCESS_KEY/,
    );
    const withoutAws = { ...FULL_ENV, BACKUP_ACCESS_KEY_ID: '', BACKUP_SECRET_ACCESS_KEY: '' };
    expect(() => assertEnvironment(withoutAws)).toThrow(
      /BACKUP_ACCESS_KEY_ID, BACKUP_SECRET_ACCESS_KEY/,
    );
  });

  it('needs only the database and passphrase in local drill mode', () => {
    expect(() =>
      assertEnvironment({
        DIRECT_DATABASE_URL: FULL_ENV.DIRECT_DATABASE_URL,
        BACKUP_GPG_PASSPHRASE: 'passphrase',
        BACKUP_LOCAL_DIR: '/tmp/clt-archive',
      }),
    ).not.toThrow();
  });
});

describe('classifyBucketProbe', () => {
  it('reads a successful list as present', () => {
    expect(classifyBucketProbe(0, '')).toBe('present');
  });

  it('reads NoSuchBucket as absent: the app has not uploaded yet', () => {
    expect(
      classifyBucketProbe(
        1,
        'An error occurred (NoSuchBucket) when calling the ListObjectsV2 operation: The specified bucket does not exist',
      ),
    ).toBe('absent');
  });

  it('does not read a bare 404 as absent: a wrong endpoint answers the same way', () => {
    expect(
      classifyBucketProbe(1, 'An error occurred (404) when calling the ListObjectsV2 operation'),
    ).toBe('unreachable');
  });

  it('keeps an unreadable bucket a failure', () => {
    expect(
      classifyBucketProbe(
        1,
        'An error occurred (AccessDenied) when calling the ListObjectsV2 operation: Access Denied',
      ),
    ).toBe('unreachable');
  });

  it('keeps a broken endpoint or credential a failure', () => {
    expect(classifyBucketProbe(1, 'Could not connect to the endpoint URL')).toBe('unreachable');
    expect(classifyBucketProbe(null, '')).toBe('unreachable');
  });
});

describe('localMode', () => {
  it('is off unless BACKUP_LOCAL_DIR is set', () => {
    expect(localMode({})).toBeNull();
    expect(localMode({ BACKUP_LOCAL_DIR: '   ' })).toBeNull();
  });

  it('resolves the archive directory when set', () => {
    expect(localMode({ BACKUP_LOCAL_DIR: '/tmp/clt-archive' })).toBe('/tmp/clt-archive');
  });
});
