import { describe, expect, it } from 'vitest';
import {
  assertEnvironment,
  classifyAddresses,
  classifyBucketProbe,
  parseDatabaseUrl,
  parseStorageEndpoint,
  storageMirrorDir,
} from '../../scripts/ops/backup-export';
import { decodeRcloneConfig } from '../../scripts/ops/backup-destinations';

const FULL_ENV = {
  DIRECT_DATABASE_URL: 'postgresql://u:p@db.example.com:5432/postgres?sslmode=require',
  BACKUP_GPG_PASSPHRASE: 'passphrase',
  BACKUP_REMOTES: 'gdrive:clt-backups,nas:clt-backups',
  RCLONE_CONFIG_B64: Buffer.from('[gdrive]\ntype = drive\n').toString('base64'),
  BACKUP_STORAGE_SOURCE: 'https://ref.storage.supabase.co/storage/v1/s3',
  BACKUP_STORAGE_ACCESS_KEY_ID: 'storage-key',
  BACKUP_STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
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
      /missing_environment: DIRECT_DATABASE_URL, BACKUP_GPG_PASSPHRASE, BACKUP_REMOTES, RCLONE_CONFIG_B64/,
    );
  });

  it('needs no AWS destination credentials any more', () => {
    expect(() => assertEnvironment({ ...FULL_ENV })).not.toThrow();
    expect(FULL_ENV).not.toHaveProperty('BACKUP_ACCESS_KEY_ID');
    expect(FULL_ENV).not.toHaveProperty('BACKUP_STORAGE_BUCKET');
  });

  it('still requires the two Supabase Storage keys for the source pull', () => {
    expect(() => assertEnvironment({ ...FULL_ENV, BACKUP_STORAGE_ACCESS_KEY_ID: '' })).toThrow(
      /BACKUP_STORAGE_ACCESS_KEY_ID/,
    );
    expect(() => assertEnvironment({ ...FULL_ENV, BACKUP_STORAGE_SECRET_ACCESS_KEY: '' })).toThrow(
      /BACKUP_STORAGE_SECRET_ACCESS_KEY/,
    );
  });

  it('needs only the database, passphrase and destination in drill mode', () => {
    expect(() =>
      assertEnvironment({
        DIRECT_DATABASE_URL: FULL_ENV.DIRECT_DATABASE_URL,
        BACKUP_GPG_PASSPHRASE: 'passphrase',
        BACKUP_REMOTES: 'drive:/tmp/clt-drive',
        RCLONE_CONFIG_B64: FULL_ENV.RCLONE_CONFIG_B64,
        BACKUP_STORAGE_LOCAL_DIR: '/tmp/clt-mirror',
      }),
    ).not.toThrow();
  });
});

describe('storageMirrorDir', () => {
  it('is off unless BACKUP_STORAGE_LOCAL_DIR is set', () => {
    expect(storageMirrorDir({})).toBeNull();
    expect(storageMirrorDir({ BACKUP_STORAGE_LOCAL_DIR: '   ' })).toBeNull();
  });

  it('resolves the mirror directory when set', () => {
    expect(storageMirrorDir({ BACKUP_STORAGE_LOCAL_DIR: '/tmp/clt-mirror' })).toBe(
      '/tmp/clt-mirror',
    );
  });
});

describe('parseDatabaseUrl', () => {
  it('reads a direct connection', () => {
    const target = parseDatabaseUrl(
      'postgresql://clt_backup_reader:secret@db.tobobydowcglgmpsrxui.supabase.co:5432/postgres?sslmode=require',
    );
    expect(target).toEqual({
      host: 'db.tobobydowcglgmpsrxui.supabase.co',
      port: '5432',
      user: 'clt_backup_reader',
      password: 'secret',
      database: 'postgres',
      sslmode: 'require',
      kind: 'direct',
    });
  });

  it('accepts the Session pooler: port 5432 and user.<project-ref>', () => {
    const target = parseDatabaseUrl(
      'postgresql://clt_backup_reader.tobobydowcglgmpsrxui:pw@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require',
    );
    expect(target.kind).toBe('pooler');
    expect(target.host).toBe('aws-0-ap-northeast-1.pooler.supabase.com');
    expect(target.port).toBe('5432');
    expect(target.user).toBe('clt_backup_reader.tobobydowcglgmpsrxui');
  });

  it('refuses the Transaction pooler (6543), which cannot run pg_dump', () => {
    expect(() =>
      parseDatabaseUrl(
        'postgresql://postgres.ref:pw@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres',
      ),
    ).toThrow(/port 6543 is the Transaction pooler/);
  });

  it('refuses a pooler user with no project ref', () => {
    expect(() =>
      parseDatabaseUrl(
        'postgresql://postgres:pw@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres',
      ),
    ).toThrow(/Session pooler user must be <db-user>\.<project-ref>/);
  });

  it('refuses a value that is not a Postgres URL', () => {
    expect(() => parseDatabaseUrl('https://example.com')).toThrow(/protocol must be postgresql/);
    expect(() => parseDatabaseUrl('not a url')).toThrow(/invalid_database_url/);
    expect(() => parseDatabaseUrl('')).toThrow(/DIRECT_DATABASE_URL is empty/);
  });

  it('decodes an escaped password', () => {
    expect(parseDatabaseUrl('postgresql://u:p%40ss@127.0.0.1:54322/postgres').password).toBe(
      'p@ss',
    );
  });
});

describe('classifyAddresses', () => {
  it('accepts a host with any IPv4 address', () => {
    expect(classifyAddresses(['2406:da18::1', '203.0.113.9'])).toBe('ipv4');
    expect(classifyAddresses(['203.0.113.9'])).toBe('ipv4');
  });

  it('flags the IPv6-only host a GitHub runner cannot reach', () => {
    expect(classifyAddresses(['2406:da18::1', '2406:da18::2'])).toBe('ipv6-only');
  });

  it('reports an empty answer separately', () => {
    expect(classifyAddresses([])).toBe('unresolved');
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

describe('decodeRcloneConfig', () => {
  it('decodes a base64 rclone.conf', () => {
    expect(decodeRcloneConfig(FULL_ENV.RCLONE_CONFIG_B64)).toContain('[gdrive]');
  });

  it('refuses an empty or sectionless value, naming the secret', () => {
    expect(() => decodeRcloneConfig('')).toThrow(
      /invalid_rclone_config: RCLONE_CONFIG_B64 is empty/,
    );
    expect(() => decodeRcloneConfig(Buffer.from('type = drive').toString('base64'))).toThrow(
      /has no \[remote\] section/,
    );
  });
});
