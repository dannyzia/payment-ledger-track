import { describe, expect, it } from 'vitest';
import {
  DAILY_SETS_KEPT,
  MONTHLY_SETS_KEPT_MONTHS,
  newestSetTimestamp,
  parseBackupRemotes,
  parseLsl,
  planRetention,
  publishToRemotes,
  pruneRemote,
  setTimestamp,
  setTimestampToDate,
  type RemoteFile,
  type RemoteIo,
} from '../../scripts/ops/backup-destinations';
import { pruneTargets } from '../../scripts/ops/backup-prune';

/** Records what was asked of each remote, and fails the ones told to fail. */
function fakeIo(failing: string[] = []): RemoteIo & {
  copies: Array<{ remote: string; subdirectory: string }>;
  manifests: string[];
  removed: Array<{ remote: string; names: string[] }>;
  files: Record<string, RemoteFile[]>;
} {
  const copies: Array<{ remote: string; subdirectory: string }> = [];
  const manifests: string[] = [];
  const removed: Array<{ remote: string; names: string[] }> = [];
  const files: Record<string, RemoteFile[]> = {};
  const io: RemoteIo = {
    copyDirectory(remote, subdirectory) {
      if (failing.includes(remote)) throw new Error('rclone copy exited with status 1');
      copies.push({ remote, subdirectory });
    },
    copyFile(remote) {
      if (failing.includes(remote)) throw new Error('rclone copyto exited with status 1');
      manifests.push(remote);
    },
    downloadFile() {},
    listFiles(remote) {
      return files[remote] ?? [];
    },
    removeFiles(remote, _subdirectory, names) {
      removed.push({ remote, names });
    },
  };
  return Object.assign(io, { copies, manifests, removed, files });
}

describe('parseBackupRemotes', () => {
  it('reads a Drive + NAS list and trims the entries', () => {
    expect(parseBackupRemotes(' gdrive:clt-backups , nas:clt-backups/ ')).toEqual([
      'gdrive:clt-backups',
      'nas:clt-backups',
    ]);
  });

  it('returns an empty list when unset, so the caller can name the secret', () => {
    expect(parseBackupRemotes(undefined)).toEqual([]);
    expect(parseBackupRemotes('   ')).toEqual([]);
  });

  it('refuses an entry that is not a remote path', () => {
    expect(() => parseBackupRemotes('/mnt/backups')).toThrow(/invalid_backup_remotes/);
  });

  it('refuses the same remote twice', () => {
    expect(() => parseBackupRemotes('gdrive:clt,gdrive:clt')).toThrow(
      /invalid_backup_remotes: "gdrive:clt" is listed twice/,
    );
  });
});

describe('publishToRemotes', () => {
  it("copies today's set and the manifest to every remote", () => {
    const io = fakeIo();
    expect(() =>
      publishToRemotes(['gdrive:clt', 'nas:clt'], '/tmp/daily', '/tmp/manifest.json', io),
    ).not.toThrow();
    expect(io.copies).toEqual([
      { remote: 'gdrive:clt', subdirectory: 'daily' },
      { remote: 'nas:clt', subdirectory: 'daily' },
    ]);
    expect(io.manifests).toEqual(['gdrive:clt', 'nas:clt']);
  });

  it('names the failing remote, still tries the others, and fails the run', () => {
    const io = fakeIo(['nas:clt']);
    expect(() =>
      publishToRemotes(['gdrive:clt', 'nas:clt'], '/tmp/daily', '/tmp/manifest.json', io),
    ).toThrow(/backup_remote_failed: nas:clt: rclone copy/);
    // Drive was published before the NAS failed, and the error names only NAS.
    expect(io.copies).toEqual([{ remote: 'gdrive:clt', subdirectory: 'daily' }]);
  });
});

const T = (iso: string) => iso.replace(/[:.]/g, '-');

describe('set timestamps', () => {
  it('reads the timestamp out of every file that belongs to a set', () => {
    const stamp = T('2026-12-02T09:00:00.000Z');
    expect(setTimestamp(`ledger_snapshot_${stamp}.sql.gpg`)).toBe(stamp);
    expect(setTimestamp(`auth_snapshot_${stamp}.sql.gpg`)).toBe(stamp);
    expect(setTimestamp(`storage_bundle_${stamp}.tar.gz.gpg`)).toBe(stamp);
    expect(setTimestamp(`manifest_${stamp}.json`)).toBe(stamp);
    expect(setTimestamp('manifest.json')).toBeNull();
  });

  it('turns the filesystem-safe stamp back into a real date', () => {
    expect(setTimestampToDate('2026-12-02T09-00-00-000Z')).toBe(
      Date.parse('2026-12-02T09:00:00.000Z'),
    );
  });
});

/** Builds `days` consecutive daily sets ending on `lastDay` (UTC). */
function dailySets(lastDay: string, days: number): string[] {
  const end = Date.parse(`${lastDay}T00:00:00Z`);
  const files: string[] = [];
  for (let index = 0; index < days; index += 1) {
    const stamp = new Date(end - index * 86_400_000).toISOString().replace(/[:.]/g, '-');
    files.push(`ledger_snapshot_${stamp}.sql.gpg`);
    files.push(`auth_snapshot_${stamp}.sql.gpg`);
    files.push(`storage_bundle_${stamp}.tar.gz.gpg`);
    files.push(`manifest_${stamp}.json`);
    files.push('manifest.json');
  }
  return files;
}

describe('planRetention', () => {
  const now = new Date('2026-12-02T12:00:00Z');

  it('keeps everything while there are fewer than 30 nightly sets', () => {
    const plan = planRetention(dailySets('2026-12-02', 10), now);
    expect(plan.delete).toEqual([]);
    expect(plan.keep).toHaveLength(40); // 10 sets x 4 files; the pointer is not a set
  });

  it('never lists the manifest pointer for deletion', () => {
    const plan = planRetention(dailySets('2026-12-02', 60), now);
    expect(plan.delete).not.toContain('manifest.json');
    expect(plan.keep).not.toContain('manifest.json');
  });

  it('keeps the newest 30 sets, plus the first set of each month they miss', () => {
    const plan = planRetention(dailySets('2026-12-02', 40), now);
    const keptSets = [...new Set(plan.keep.map(setTimestamp))];
    // 30 newest days (2026-11-03..2026-12-02), plus 2026-10-24 and 2026-11-01.
    expect(keptSets).toHaveLength(32);
    expect(plan.delete).toHaveLength((40 - 32) * 4);
    expect(keptSets).toContain('2026-10-24T00-00-00-000Z');
    expect(keptSets).toContain('2026-11-01T00-00-00-000Z');
    // 2026-11-02 falls outside the newest 30 and is not a first-of-month.
    expect(plan.delete.some((name) => name.includes('2026-11-02T'))).toBe(true);
    expect(plan.delete.some((name) => name.includes('2026-10-24T'))).toBe(false);
  });

  it('keeps the first set of each month for 84 months, even outside the newest 30', () => {
    expect(DAILY_SETS_KEPT).toBe(30);
    // One set on the 1st of each month: 2019-06 through 2026-11.
    const files: string[] = [];
    for (let back = 0; back < 90; back += 1) {
      const date = new Date(Date.UTC(2026, 10 - back, 1));
      const stamp = date.toISOString().replace(/[:.]/g, '-');
      files.push(`ledger_snapshot_${stamp}.sql.gpg`);
      files.push(`manifest_${stamp}.json`);
    }
    const plan = planRetention(files, now);
    const keptMonths = new Set(plan.keep.map((name) => setTimestamp(name)?.slice(0, 7)));
    // Window ends Dec 2026 and holds 84 months; no set exists for December, so 83
    // months keep their one set. The newest 30 all fall inside that window.
    expect(keptMonths.size).toBe(MONTHLY_SETS_KEPT_MONTHS - 1);
    expect([...keptMonths].sort()[0]).toBe('2020-01');
    expect(plan.delete.some((name) => name.includes('_2019-12-01T'))).toBe(true);
    expect(plan.delete.some((name) => name.includes('_2020-01-01T'))).toBe(false);
  });
});

describe('pruneRemote', () => {
  const now = new Date('2026-12-02T12:00:00Z');

  it('removes only the sets outside the retention plan', () => {
    const io = fakeIo();
    io.files['gdrive:clt'] = dailySets('2026-12-02', 40).map((name) => ({ name, size: 10 }));
    const removed = pruneRemote('gdrive:clt', io, now);
    expect(removed.length).toBeGreaterThan(0);
    expect(io.removed).toEqual([{ remote: 'gdrive:clt', names: removed }]);
  });

  it('refuses to prune a remote whose newest set is over a day old', () => {
    const io = fakeIo();
    io.files['gdrive:clt'] = dailySets('2026-11-20', 40).map((name) => ({ name, size: 10 }));
    expect(() => pruneRemote('gdrive:clt', io, now)).toThrow(
      /prune_refused: gdrive:clt has no set newer than/,
    );
    expect(io.removed).toEqual([]);
  });

  it('refuses to prune a remote that holds no set at all', () => {
    const io = fakeIo();
    io.files['gdrive:clt'] = [{ name: 'manifest.json', size: 10 }];
    expect(() => pruneRemote('gdrive:clt', io, now)).toThrow(/holds no backup set/);
    expect(newestSetTimestamp(['manifest.json'])).toBeNull();
  });
});

describe('pruneTargets', () => {
  it('prunes every remote by default', () => {
    expect(pruneTargets({ BACKUP_REMOTES: 'gdrive:clt,nas:clt' })).toEqual([
      'gdrive:clt',
      'nas:clt',
    ]);
  });

  it('leaves the NAS alone when BACKUP_PRUNE_EXCLUDE names it', () => {
    expect(
      pruneTargets({ BACKUP_REMOTES: 'gdrive:clt,nas:clt', BACKUP_PRUNE_EXCLUDE: 'nas:clt' }),
    ).toEqual(['gdrive:clt']);
  });

  it('is off when BACKUP_PRUNE says so', () => {
    expect(pruneTargets({ BACKUP_REMOTES: 'gdrive:clt,nas:clt', BACKUP_PRUNE: 'off' })).toEqual([]);
    expect(pruneTargets({ BACKUP_REMOTES: 'gdrive:clt', BACKUP_PRUNE: 'false' })).toEqual([]);
  });

  it('names the missing remote list instead of pruning nothing quietly', () => {
    expect(() => pruneTargets({})).toThrow(/missing_environment: BACKUP_REMOTES/);
  });
});

describe('parseLsl', () => {
  it('reads rclone lsl output', () => {
    const output = [
      '     4096 2026-12-02 09:00:01.123456789 auth_snapshot_2026-12-02T09-00-00-000Z.sql.gpg',
      '      512 2026-12-02 09:00:01.123456789 manifest.json',
    ].join('\n');
    expect(parseLsl(output)).toEqual([
      { size: 4096, name: 'auth_snapshot_2026-12-02T09-00-00-000Z.sql.gpg' },
      { size: 512, name: 'manifest.json' },
    ]);
  });
});
