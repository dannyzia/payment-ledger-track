import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../scripts/ops/restore-from-remote.sh',
);
const DEMO_CENTER = '10d31670-5f0e-40b3-ba15-17dc386a14b0';
const TS = '20261204T020000';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clt-restore-test-'));
  roots.push(dir);
  return dir;
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * Container-safe bytes that are still recognisably a PNG and a PDF, so the
 * fixture is not mistaken for an empty or truncated file.
 */
const FILES: Record<string, Buffer> = {
  [`storage/receipts/${DEMO_CENTER}/2026-12/BACKUP-TEST.png`]: Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('BACKUP TEST, not a real receipt\n', 'utf8'),
  ]),
  [`storage/receipts/${DEMO_CENTER}/2026-12/BACKUP-TEST.pdf`]: Buffer.from(
    '%PDF-1.4\n%BACKUP TEST, not a real receipt\n%%EOF\n',
    'utf8',
  ),
};

function stub(binDir: string, name: string, body: string): string {
  const path = join(binDir, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

/**
 * Builds an archive laid out like the real one (manifest + two dumps + the
 * encrypted storage bundle) and the stand-ins for the three external tools the
 * script shells out to.
 */
function makeArchive() {
  const root = tempRoot();
  const remote = join(root, 'remote');
  const daily = join(remote, 'daily');
  mkdirSync(daily, { recursive: true });

  const stage = join(root, 'stage');
  for (const [rel, bytes] of Object.entries(FILES)) {
    const target = join(stage, rel);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, bytes);
  }
  const bundle = join(root, 'storage_bundle.tar.gz');
  execFileSync('tar', ['-czf', bundle, '-C', stage, 'storage']);

  const ledgerKey = `daily/ledger_snapshot_${TS}.sql.gpg`;
  const authKey = `daily/auth_snapshot_${TS}.sql.gpg`;
  const bundleKey = `daily/storage_bundle_${TS}.tar.gz.gpg`;
  writeFileSync(join(remote, ledgerKey), Buffer.from('-- encrypted ledger dump\n'));
  writeFileSync(join(remote, authKey), Buffer.from('-- encrypted auth dump\n'));
  writeFileSync(join(remote, bundleKey), readFileSync(bundle));
  writeFileSync(
    join(daily, 'manifest.json'),
    JSON.stringify(
      {
        completedAt: '2026-12-04T02:00:00.000Z',
        files: {
          ledger: ledgerKey,
          auth: authKey,
          storage: bundleKey,
        },
        storage: {
          receipts: { objects: Object.keys(FILES).length, bytes: 96 },
          statements: { objects: 0, bytes: 0 },
        },
      },
      null,
      2,
    ),
  );

  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });

  // rclone: `copyto SRC DST` against a local directory.
  const rclone = stub(bin, 'rclone', 'cp "$2" "$3"\n');

  // gpg: the payload is already the plaintext in this fixture, so decryption is
  // a copy. The passphrase arrives on stdin and is deliberately ignored.
  stub(
    bin,
    'gpg',
    [
      'out=""; in=""',
      'args=("$@")',
      'for ((i=0;i<${#args[@]};i++)); do',
      '  if [ "${args[i]}" = "-o" ]; then out="${args[i+1]}"; fi',
      '  in="${args[i]}"',
      'done',
      'cat "$in" > "$out"',
      '',
    ].join('\n'),
  );

  // docker: answers the handful of psql calls the verification step makes.
  stub(
    bin,
    'docker',
    [
      'case "$1" in',
      '  rm) exit 0 ;;',
      '  run) echo stub-container; exit 0 ;;',
      '  exec)',
      '    for a in "$@"; do',
      '      if [ "$a" = "pg_isready" ]; then exit 0; fi',
      '    done',
      '    if printf "%s\\n" "$@" | grep -qx -- "-F"; then echo "13 0 0 5 2"; exit 0; fi',
      '    if printf "%s\\n" "$@" | grep -q "information_schema.tables"; then echo "20"; exit 0; fi',
      '    cat >/dev/null',
      '    exit 0 ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );

  return { root, remote, bin, rclone };
}

function run(archive: ReturnType<typeof makeArchive>, extraEnv: Record<string, string> = {}) {
  return spawnSync('bash', [SCRIPT], {
    input: 'drill-passphrase\n',
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${archive.bin}:${process.env.PATH ?? ''}`,
      RCLONE_BIN: archive.rclone,
      BACKUP_REMOTE: archive.remote,
      TMPDIR: archive.root,
      ...extraEnv,
    },
  });
}

const OBJECT_LINE = /^ {4}([0-9a-f]{64}) +(\d+) +(storage\/\S+)$/;

describe('restore-from-remote.sh storage proof', () => {
  it('prints sha256 and size for every extracted object, one line each', () => {
    const archive = makeArchive();
    const result = run(archive);

    expect(result.stderr).not.toMatch(/FAIL:/);
    expect(result.status).toBe(0);

    const lines = result.stdout
      .split('\n')
      .map((line) => OBJECT_LINE.exec(line))
      .filter((m): m is RegExpExecArray => m !== null);

    expect(lines).toHaveLength(Object.keys(FILES).length);

    const restored = new Map(lines.map((m) => [m[3], { sha: m[1], bytes: Number(m[2]) }]));
    for (const [rel, bytes] of Object.entries(FILES)) {
      const entry = restored.get(rel);
      expect(entry, `missing line for ${rel}`).toBeDefined();
      expect(entry?.sha).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(entry?.bytes).toBe(bytes.length);
    }

    expect(result.stdout).toContain('storage: 2 object(s),');
    expect(result.stdout).toContain('RESULT: PASS');
    // Default behaviour is unchanged: nothing is kept, nothing is announced.
    expect(result.stdout).not.toContain('kept:');
  });

  it('keeps the extracted files when KEEP_STORAGE=1', () => {
    const archive = makeArchive();
    const keepDir = join(archive.root, 'kept');
    const result = run(archive, { KEEP_STORAGE: '1', KEEP_STORAGE_DIR: keepDir });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`kept: ${keepDir}`);

    for (const [rel, bytes] of Object.entries(FILES)) {
      const kept = join(keepDir, rel.replace(/^storage\//, ''));
      expect(sha256(kept)).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
    expect(readdirSync(keepDir)).toEqual(['receipts']);
  });
});
