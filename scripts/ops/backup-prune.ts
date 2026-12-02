import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createRcloneIo,
  parseBackupRemotes,
  pruneRemote,
  writeRcloneConfig,
} from './backup-destinations';

/**
 * Retention step for the off-Supabase archive — separate from the upload on
 * purpose.
 *
 * It runs only after the export step went green (the workflow orders it that
 * way, and `pruneRemote` independently refuses a remote whose newest set is not
 * from the last 24 hours). Keeping it separate is what makes it switchable:
 * `BACKUP_PRUNE=off` turns it into a no-op, and `BACKUP_PRUNE_EXCLUDE` lists the
 * destinations that must never be pruned by CI — the Synology NAS pulls from
 * Google Drive and keeps its own history, so deleting there would destroy the
 * only offline copy that is not also the one being changed.
 *
 * Rule: keep the newest 30 nightly sets plus the first set of each of the last
 * 84 calendar months (seven years). See `planRetention`.
 */

const DISABLED = new Set(['off', 'false', '0', 'no', 'disabled']);

/**
 * Which remotes to prune. Unset `BACKUP_REMOTES` is an error; an unset
 * `BACKUP_PRUNE` means on; `BACKUP_PRUNE_EXCLUDE` entries that are not in
 * `BACKUP_REMOTES` are reported and ignored.
 */
export function pruneTargets(env: NodeJS.ProcessEnv = process.env): string[] {
  const remotes = parseBackupRemotes(env.BACKUP_REMOTES);
  if (remotes.length === 0) {
    throw new Error('missing_environment: BACKUP_REMOTES');
  }
  const flag = (env.BACKUP_PRUNE ?? 'on').trim().toLowerCase();
  if (DISABLED.has(flag)) {
    console.info(`prune: disabled by BACKUP_PRUNE=${env.BACKUP_PRUNE?.trim() ?? ''}`);
    return [];
  }
  const excluded = new Set(
    (env.BACKUP_PRUNE_EXCLUDE ?? '')
      .split(',')
      .map((entry) => entry.trim().replace(/\/+$/, ''))
      .filter((entry) => entry !== ''),
  );
  for (const entry of excluded) {
    if (!remotes.includes(entry)) {
      console.warn(`prune: BACKUP_PRUNE_EXCLUDE names ${entry}, which is not in BACKUP_REMOTES`);
    }
  }
  const targets = remotes.filter((remote) => !excluded.has(remote));
  for (const remote of targets) {
    if (excluded.size > 0) console.info(`prune: ${remote} is not excluded and will be pruned`);
  }
  return targets;
}

export function executeBackupPrune(env: NodeJS.ProcessEnv = process.env): void {
  const targets = pruneTargets(env);
  if (targets.length === 0) {
    console.info('prune: nothing to do');
    return;
  }
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clt-prune-config-'));
  let configPath: string;
  try {
    configPath = writeRcloneConfig(env.RCLONE_CONFIG_B64 ?? '', configDir);
  } catch (err) {
    fs.rmSync(configDir, { recursive: true, force: true });
    throw err;
  }

  const failures: string[] = [];
  try {
    const io = createRcloneIo(configPath);
    const now = new Date();
    for (const remote of targets) {
      try {
        const removed = pruneRemote(remote, io, now);
        console.info(`prune: ${remote} removed ${removed.length} file(s)`);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        failures.push(`${remote}: ${detail}`);
        console.error(`prune: ${remote} FAILED: ${detail}`);
      }
    }
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    throw new Error(`backup_prune_failed: ${failures.join('; ')}`);
  }
}

if (process.argv[1] && process.argv[1].endsWith('backup-prune.ts')) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.info(`
Usage: tsx scripts/ops/backup-prune.ts

Prunes every remote in BACKUP_REMOTES except the destinations named in
BACKUP_PRUNE_EXCLUDE. Keeps the newest 30 nightly sets and the first set of each
of the last 84 calendar months. Refuses a remote whose newest set is older than
24 hours, so a failed night never deletes a good archive.

Required environment:
  BACKUP_REMOTES        comma-separated rclone remote paths
  RCLONE_CONFIG_B64     base64 of rclone.conf
Optional environment:
  BACKUP_PRUNE          "off" disables pruning entirely (default: on)
  BACKUP_PRUNE_EXCLUDE  comma-separated remotes to leave untouched, e.g. the NAS`);
    process.exit(0);
  }

  try {
    executeBackupPrune();
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
