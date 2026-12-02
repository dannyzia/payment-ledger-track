import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Where the encrypted archive goes, and how old copies are pruned.
 *
 * The archive no longer has one destination. `BACKUP_REMOTES` is a
 * comma-separated list of rclone remote paths (for example
 * `gdrive:clt-backups,nas:clt-backups`), the rclone configuration arrives as
 * one base64 secret, and every listed remote receives the same encrypted
 * artifacts. Nothing here talks to AWS: there is no bucket name and no S3
 * credential in this pipeline any more.
 *
 * This module holds the parts that can be checked without a network: remote-list
 * parsing, the retention plan, and the publish/prune loops with an injectable
 * `RemoteIo`. `backup-export.ts` and `backup-prune.ts` supply the real rclone
 * implementation.
 */

/** How many nightly sets survive on a pruned remote. */
export const DAILY_SETS_KEPT = 30;

/**
 * How many calendar months keep their first set. 84 months is seven years, the
 * audit-retention requirement; `BACKUP_RESTORE.md` §6 explains why it is counted
 * in months rather than days.
 */
export const MONTHLY_SETS_KEPT_MONTHS = 84;

/** A remote is never pruned when the newest set is older than this. */
export const PRUNE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface RemoteFile {
  name: string;
  size: number;
}

/**
 * Everything the publish and prune loops do to a destination. Tests inject a
 * fake; the scripts inject rclone. Keeping it an interface is what makes
 * "one remote failed, the others still uploaded" testable without rclone.
 */
export interface RemoteIo {
  /** Copy the contents of `localDirectory` into `<remote>/<subdirectory>`. */
  copyDirectory(remote: string, subdirectory: string, localDirectory: string): void;
  /** Copy one local file to an exact path on the remote. */
  copyFile(remote: string, remoteFile: string, localFile: string): void;
  /** Fetch one remote file to a local path. Throws when it does not exist. */
  downloadFile(remote: string, remoteFile: string, localFile: string): void;
  /** Top-level files in `<remote>/<subdirectory>`, with sizes. */
  listFiles(remote: string, subdirectory: string): RemoteFile[];
  /** Delete named files from `<remote>/<subdirectory>`. */
  removeFiles(remote: string, subdirectory: string, names: string[]): void;
}

function normaliseRemote(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/**
 * `BACKUP_REMOTES` -> remote paths. An empty list is returned as an empty array
 * so callers can report which environment variable is missing rather than
 * crashing on `undefined`.
 */
export function parseBackupRemotes(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  const remotes = value
    .split(',')
    .map(normaliseRemote)
    .filter((entry) => entry !== '');
  if (remotes.length === 0) {
    throw new Error('invalid_backup_remotes: BACKUP_REMOTES holds no remote paths');
  }
  const seen = new Set<string>();
  for (const remote of remotes) {
    // `name:path`. The path may be empty (`gdrive:`), which rclone reads as the
    // remote's own root; the runbooks always name a folder.
    if (!/^[^:\s]+:/.test(remote)) {
      throw new Error(
        `invalid_backup_remotes: "${remote}" is not an rclone remote path ` +
          '(expected name:path, e.g. gdrive:clt-backups)',
      );
    }
    if (seen.has(remote)) {
      throw new Error(`invalid_backup_remotes: "${remote}" is listed twice`);
    }
    seen.add(remote);
  }
  return remotes;
}

/**
 * Publish the staged `daily/` directory to every remote, then the manifest.
 *
 * The manifest goes last on purpose: a remote that received today's encrypted
 * dumps but not the manifest still reports the previous run, which the verifier
 * can read, instead of naming files that are not there yet.
 *
 * Every remote is attempted even when an earlier one fails, so one broken
 * destination does not hide the state of the others. The thrown message names
 * every failed remote, which is what the failure issue shows.
 */
export function publishToRemotes(
  remotes: string[],
  dailyDirectory: string,
  manifestFile: string,
  io: RemoteIo,
): void {
  const failures: string[] = [];
  for (const remote of remotes) {
    try {
      console.info(`rclone copy: ${remote}/daily`);
      io.copyDirectory(remote, 'daily', dailyDirectory);
      io.copyFile(remote, `${remote}/daily/manifest.json`, manifestFile);
      console.info(`rclone: ${remote} published`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      failures.push(`${remote}: ${detail}`);
      console.error(`rclone: ${remote} FAILED: ${detail}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`backup_remote_failed: ${failures.join('; ')}`);
  }
}

/** Only the timestamped files belong to a daily set; `manifest.json` is the pointer. */
const SET_FILE =
  /^(?:ledger_snapshot|auth_snapshot|storage_bundle|manifest)_(\d{4}-\d{2}-\d{2}T[0-9A-Za-z-]+)\./;

export function setTimestamp(filename: string): string | null {
  const match = SET_FILE.exec(path.basename(filename));
  return match ? match[1] : null;
}

/** `2026-12-02T09-00-00-000Z` is the export's filesystem-safe form of an ISO stamp. */
export function setTimestampToDate(timestamp: string): number {
  const iso = timestamp.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    throw new Error(`prune_invalid: cannot read set timestamp ${timestamp}`);
  }
  return ms;
}

function monthIndexOf(timestamp: string): number {
  return Number(timestamp.slice(0, 4)) * 12 + (Number(timestamp.slice(5, 7)) - 1);
}

/**
 * Retention plan: keep the newest 30 sets, plus the earliest set of each of the
 * last 84 calendar months. Everything else is returned for deletion.
 *
 * "First set of the month" is the earliest one, so a month that was backed up
 * every night leaves one dated copy — the audit trail — while its other 29
 * nights are dropped once they fall out of the newest-30 window.
 */
export function planRetention(
  filenames: string[],
  now: Date,
): { keep: string[]; delete: string[] } {
  const bySet = new Map<string, string[]>();
  for (const name of filenames) {
    const timestamp = setTimestamp(name);
    if (!timestamp) continue;
    const files = bySet.get(timestamp) ?? [];
    files.push(name);
    bySet.set(timestamp, files);
  }

  const timestamps = [...bySet.keys()].sort((a, b) => b.localeCompare(a));
  const kept = new Set<string>(timestamps.slice(0, DAILY_SETS_KEPT));

  const currentMonth = monthIndexOf(now.toISOString());
  const earliestOfMonth = new Map<number, string>();
  for (const timestamp of [...timestamps].reverse()) {
    const month = monthIndexOf(timestamp);
    if (!earliestOfMonth.has(month)) earliestOfMonth.set(month, timestamp);
  }
  for (const [month, timestamp] of earliestOfMonth) {
    if (month > currentMonth - MONTHLY_SETS_KEPT_MONTHS) kept.add(timestamp);
  }

  const deleted: string[] = [];
  for (const [timestamp, files] of bySet) {
    if (!kept.has(timestamp)) deleted.push(...files);
  }
  return {
    keep: [...kept].flatMap((timestamp) => bySet.get(timestamp) ?? []),
    delete: deleted,
  };
}

export function newestSetTimestamp(filenames: string[]): string | null {
  const timestamps = filenames
    .map(setTimestamp)
    .filter((value): value is string => value !== null)
    .sort((a, b) => b.localeCompare(a));
  return timestamps[0] ?? null;
}

/**
 * Prune one remote.
 *
 * It refuses unless the newest set is under 24 hours old: pruning is a separate
 * step that can run on its own, and "today's upload failed" must never turn into
 * "delete yesterday's good copy". The workflow's step order adds a second guard;
 * this one survives a manual run.
 */
export function pruneRemote(
  remote: string,
  io: RemoteIo,
  now: Date = new Date(),
  maxAgeMs: number = PRUNE_MAX_AGE_MS,
): string[] {
  const files = io.listFiles(remote, 'daily');
  const newest = newestSetTimestamp(files.map((file) => file.name));
  if (!newest) {
    throw new Error(`prune_refused: ${remote}/daily holds no backup set, so nothing is pruned`);
  }
  const age = now.getTime() - setTimestampToDate(newest);
  if (age > maxAgeMs) {
    throw new Error(
      `prune_refused: ${remote} has no set newer than ${(age / 3_600_000).toFixed(1)}h old; ` +
        "today's upload has not landed, so pruning is unsafe",
    );
  }
  const plan = planRetention(
    files.map((file) => file.name),
    now,
  );
  if (plan.delete.length === 0) {
    console.info(`prune: ${remote} nothing to remove (${plan.keep.length} files kept)`);
    return [];
  }
  console.info(
    `prune: ${remote} removing ${plan.delete.length} file(s), keeping ${plan.keep.length}`,
  );
  io.removeFiles(remote, 'daily', plan.delete);
  return plan.delete;
}

/**
 * Decode `RCLONE_CONFIG_B64` (base64 of `rclone.conf`). The decoded text is
 * never logged: it carries the Drive token and the NAS password.
 */
export function decodeRcloneConfig(encoded: string): string {
  const value = encoded.trim();
  if (!value) throw new Error('invalid_rclone_config: RCLONE_CONFIG_B64 is empty');
  let decoded: string;
  try {
    decoded = Buffer.from(value, 'base64').toString('utf8');
  } catch {
    throw new Error('invalid_rclone_config: RCLONE_CONFIG_B64 is not base64');
  }
  if (!/^\s*\[[^\]]+\]/m.test(decoded)) {
    throw new Error(
      'invalid_rclone_config: decoded RCLONE_CONFIG_B64 has no [remote] section ' +
        '(base64-encode the whole rclone.conf)',
    );
  }
  return decoded;
}

/** Writes the config to a 0600 file inside `directory` and returns its path. */
export function writeRcloneConfig(encoded: string, directory: string): string {
  const file = path.join(directory, 'rclone.conf');
  fs.writeFileSync(file, decodeRcloneConfig(encoded), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

function rcloneEnv(configPath: string): NodeJS.ProcessEnv {
  return { ...process.env, RCLONE_CONFIG: configPath };
}

function runRclone(configPath: string, args: string[]): void {
  const result = spawnSync('rclone', args, {
    env: rcloneEnv(configPath),
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`rclone ${args[0]} exited with status ${String(result.status)}`);
  }
}

/** `rclone lsl` prints "<size> <date> <time> <name>" per file. */
export function parseLsl(output: string): RemoteFile[] {
  const files: RemoteFile[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    files.push({ size: Number(match[1]), name: match[2] });
  }
  return files;
}

/** The real implementation: every call shells out to rclone with this config. */
export function createRcloneIo(configPath: string): RemoteIo {
  return {
    copyDirectory(remote, subdirectory, localDirectory) {
      runRclone(configPath, ['copy', localDirectory, `${remote}/${subdirectory}`, '--stats', '0']);
    },
    copyFile(remote, remoteFile, localFile) {
      runRclone(configPath, ['copyto', localFile, remoteFile, '--stats', '0']);
    },
    downloadFile(remote, remoteFile, localFile) {
      runRclone(configPath, ['copyto', `${remote}/${remoteFile}`, localFile, '--stats', '0']);
    },
    listFiles(remote, subdirectory) {
      // `lsl` lists files (not directories) in this directory and is not
      // recursive, which is what the retention plan needs.
      const result = spawnSync('rclone', ['lsl', `${remote}/${subdirectory}`], {
        env: rcloneEnv(configPath),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        const detail = (result.stderr?.toString() ?? '').trim().split('\n').slice(-1)[0] ?? '';
        throw new Error(
          `rclone lsl ${remote}/${subdirectory} exited with status ${String(result.status)}` +
            (detail ? ` (${detail})` : ''),
        );
      }
      return parseLsl(result.stdout?.toString() ?? '');
    },
    removeFiles(remote, subdirectory, names) {
      if (names.length === 0) return;
      const listFile = path.join(os.tmpdir(), `clt-prune-${process.pid}-${Date.now()}.txt`);
      fs.writeFileSync(listFile, `${names.join('\n')}\n`, { mode: 0o600 });
      try {
        runRclone(configPath, [
          'delete',
          `${remote}/${subdirectory}`,
          '--files-from-raw',
          listFile,
          '--stats',
          '0',
        ]);
      } finally {
        fs.rmSync(listFile, { force: true });
      }
    },
  };
}
