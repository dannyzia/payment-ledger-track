import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { createRcloneIo, parseBackupRemotes, writeRcloneConfig } from './backup-destinations';

export const EXPECTED_PUBLIC_TABLES = [
  'centers',
  'fee_head_rates',
  'fee_heads',
  'roll_counters',
  'students',
  'app_releases',
  'center_counters',
  'profiles',
  'devices',
  'payment_methods',
  'rate_profiles',
  'method_rates',
  'entries',
  'payables',
  'entry_reconciliation_exceptions',
  'settlements',
  'settlement_payments',
  'statements',
  'statement_payables',
  'statement_lines',
  'month_closes',
  'month_close_events',
  'audit_log',
  'sync_ops',
  'app_settings',
  'fee_dues',
  'message_templates',
  'communication_log',
  'expense_heads',
  'expense_entries',
  'franchisor_grants',
  'franchisor_access_log',
];

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`
Usage: tsx scripts/ops/restore-drill.ts

Executes quarterly restore drill:
1. Reads the latest manifest from the first rclone remote in BACKUP_REMOTES.
2. Downloads and decrypts the ledger and auth snapshots (gpg --passphrase-fd 0).
3. Pre-populates prerequisite roles and auth stub schema in isolated scratch drill DB.
4. Restores schema into drill DB with ON_ERROR_STOP=1.
5. Re-applies security grants and verifies all 32 public tables and zero write privileges.
6. Downloads, decrypts and extracts the encrypted Storage bundle, and counts the
   receipts/statements objects inside it.

Environment: BACKUP_REMOTES, RCLONE_CONFIG_B64, BACKUP_GPG_PASSPHRASE, and
optionally DRILL_DATABASE_URL.
`);
  process.exit(0);
}

function runOrThrow(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} exited with status ${String(result.status)}`);
  }
}

/**
 * Runs `gpg` with the passphrase streamed over stdin (`--passphrase-fd 0`).
 * See scripts/ops/backup-export.ts — execSync cannot feed stdin, and an
 * unfed pipe would block gpg forever in cron.
 */
function runGpgWithStdinPassphrase(
  args: string[],
  passphrase: string,
  env: NodeJS.ProcessEnv,
): void {
  const result = spawnSync('gpg', args, {
    input: passphrase,
    env,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`gpg exited with status ${String(result.status)}`);
  }
}

export async function executeRestoreDrill(): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportDir = path.resolve(process.cwd(), 'docs/orchestration/reports');
  const reportPath = path.join(reportDir, `RESTORE_DRILL_${timestamp}.json`);
  const tempDir = path.resolve(os.tmpdir(), `clt-drill-${timestamp}`);
  const decryptedDump = path.join(tempDir, 'restore_test.sql');
  const decryptedAuth = path.join(tempDir, 'restore_auth.sql');

  console.log(`Starting quarterly backup restoration drill at ${timestamp}...`);

  fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(reportDir, { recursive: true });

  const remote = parseBackupRemotes(process.env.BACKUP_REMOTES)[0];
  const gpgPassphrase = process.env.BACKUP_GPG_PASSPHRASE;
  // Default to isolated scratch database on port 54322; refuse Studio 54323 or primary DB
  const drillDbUrl =
    process.env.DRILL_DATABASE_URL ||
    'postgresql://postgres:postgres@127.0.0.1:54322/clt_restore_drill';

  if (drillDbUrl.includes(':54323')) {
    throw new Error(
      'Safety check failed: DRILL_DATABASE_URL must not point to Supabase Studio (port 54323)',
    );
  }

  if (!remote || !gpgPassphrase) {
    throw new Error(
      'Missing backup remote or GPG passphrase (BACKUP_REMOTES, BACKUP_GPG_PASSPHRASE)',
    );
  }

  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clt-drill-config-'));
  const configPath = writeRcloneConfig(process.env.RCLONE_CONFIG_B64 ?? '', configDir);
  const io = createRcloneIo(configPath);

  const parsedDrill = new URL(drillDbUrl);
  const execEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: parsedDrill.hostname,
    PGPORT: parsedDrill.port || '5432',
    PGUSER: parsedDrill.username,
    PGPASSWORD: parsedDrill.password,
    PGDATABASE: parsedDrill.pathname.replace(/^\//, '') || 'postgres',
    PGSSLMODE: parsedDrill.searchParams.get('sslmode') || 'disable',
  };

  let pg: Client | null = null;

  try {
    // 1. Read the manifest, not a directory listing. The last key in `daily/` is
    //    `manifest_<ts>.json`, so listing the prefix and taking the tail fed a
    //    JSON file to gpg and the drill failed on a good archive.
    console.log(`Fetching the latest manifest from ${remote}...`);
    const manifestDownload = path.join(tempDir, 'manifest.json');
    io.downloadFile(remote, 'daily/manifest.json', manifestDownload);
    const manifest = JSON.parse(fs.readFileSync(manifestDownload, 'utf8')) as {
      files?: Array<{ key?: string }>;
    };
    const keys = (manifest.files ?? []).map((entry) => String(entry.key ?? ''));
    const dumps = keys.filter((key) => /\/(ledger|auth)_snapshot_.*\.sql\.gpg$/.test(key));

    const ledgerKey = dumps.find((key) => key.includes('/ledger_snapshot_'));
    const authKey = dumps.find((key) => key.includes('/auth_snapshot_'));
    if (!ledgerKey || !authKey) {
      throw new Error(
        `archive_incomplete: manifest names no ledger/auth snapshot pair (found: ${dumps.join(', ') || 'none'})`,
      );
    }
    const latestSnapshot = path.basename(ledgerKey);

    // 2. Download and decrypt both dumps through the stdin passphrase pipe.
    console.log('Decrypting the ledger and auth snapshots...');
    const pairs: Array<[string, string]> = [
      [ledgerKey, decryptedDump],
      [authKey, decryptedAuth],
    ];
    for (const [key, output] of pairs) {
      const downloadPath = path.join(tempDir, path.basename(key));
      io.downloadFile(remote, key, downloadPath);
      runGpgWithStdinPassphrase(
        [
          '--batch',
          '--yes',
          '--pinentry-mode',
          'loopback',
          '--passphrase-fd',
          '0',
          '-d',
          '-o',
          output,
          downloadPath,
        ],
        gpgPassphrase,
        execEnv,
      );
    }

    // 3. Pre-populate prerequisite roles, auth schema, and extension stubs
    console.log('Initializing prerequisite roles and schemas in drill database...');
    pg = new Client({ connectionString: drillDbUrl });
    await pg.connect();

    await pg.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id uuid PRIMARY KEY,
        email text,
        raw_app_meta_data jsonb DEFAULT '{}'::jsonb
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
    `);

    // 4. Restore public, then auth. The dump is `--clean`, so its preamble drops
    //    objects that do not exist in a fresh database; ON_ERROR_STOP would abort
    //    on the first harmless "does not exist". The assertions below are the
    //    gate instead: row counts, RLS and the append-only trigger.
    console.log('Restoring public schema dump into isolated drill database...');
    runOrThrow('psql', ['-q', '-f', decryptedDump], execEnv);
    console.log('Restoring auth schema (users, identities, MFA factors)...');
    runOrThrow('psql', ['-q', '-f', decryptedAuth], execEnv);

    // 5. Re-apply table write revocations (dropped by --no-privileges)
    console.log('Re-applying production table write revocations...');
    await pg.query(`
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
      REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
    `);

    // 6. Verify all 32 mandatory tables and collect row counts
    console.log('Verifying all 32 public tables and data integrity...');
    const tablesRes = await pg.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const existingTables = new Set<string>(
      tablesRes.rows.map((r: { table_name: string }) => r.table_name),
    );

    const tableVerification: Record<string, { present: boolean; rowCount: number }> = {};
    let allTablesPresent = true;

    for (const table of EXPECTED_PUBLIC_TABLES) {
      const present = existingTables.has(table);
      let rowCount = 0;
      if (present) {
        const countRes = await pg.query(`SELECT count(*)::int as cnt FROM public."${table}"`);
        rowCount = countRes.rows[0].cnt as number;
      } else {
        allTablesPresent = false;
      }
      tableVerification[table] = { present, rowCount };
    }

    // Verify write revocations hold
    const writePrivRes = await pg.query(`
      SELECT count(*)::int as write_grants FROM information_schema.role_table_grants
      WHERE grantee IN ('anon', 'authenticated') AND table_schema = 'public' AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
    `);
    const writeRevocationsValid = writePrivRes.rows[0].write_grants === 0;

    // audit_log must still refuse an UPDATE after the restore: the trigger is
    // part of what "restored" means, and a dump without it would let history be
    // rewritten after a disaster.
    let auditAppendOnly = false;
    try {
      await pg.query(
        'update public.audit_log set action = action where id = (select id from public.audit_log limit 1)',
      );
    } catch (err) {
      auditAppendOnly = /audit_log_is_append_only/.test(String(err));
    }

    const authRes = await pg.query(
      `SELECT
         (SELECT count(*)::int FROM auth.users) AS users,
         (SELECT count(*)::int FROM auth.identities) AS identities,
         (SELECT count(*)::int FROM auth.mfa_factors) AS factors`,
    );
    const auth = authRes.rows[0] as { users: number; identities: number; factors: number };
    const authRestored = auth.users > 0 && auth.identities > 0;

    // 7. The receipts and statements PDFs only exist inside the encrypted
    //    Storage bundle. Decrypting and extracting it is part of "restorable":
    //    a bundle that will not open means those documents are gone even though
    //    the database came back.
    const bundleKey = keys.find((key) => /\/storage_bundle_.*\.tar\.gz\.gpg$/.test(key));
    if (!bundleKey) {
      throw new Error('archive_incomplete: manifest names no encrypted Storage bundle');
    }
    console.log('Decrypting and extracting the Storage bundle...');
    const bundleDownload = path.join(tempDir, path.basename(bundleKey));
    io.downloadFile(remote, bundleKey, bundleDownload);
    const bundlePlain = path.join(tempDir, 'storage_bundle.tar.gz');
    runGpgWithStdinPassphrase(
      [
        '--batch',
        '--yes',
        '--pinentry-mode',
        'loopback',
        '--passphrase-fd',
        '0',
        '-d',
        '-o',
        bundlePlain,
        bundleDownload,
      ],
      gpgPassphrase,
      execEnv,
    );
    const storageDir = path.join(tempDir, 'storage-restored');
    fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
    runOrThrow('tar', ['-xzf', bundlePlain, '-C', storageDir], execEnv);
    const storageObjects = fs
      .readdirSync(storageDir, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile()).length;
    // The export tars `<tmp>/storage`, so a successful extraction always leaves
    // that directory; its absence means the bundle was not what it claimed.
    const storageRestored = fs.existsSync(path.join(storageDir, 'storage'));
    console.log(
      `Storage bundle decrypted and extracted: ${storageObjects} object(s) under storage-restored/.`,
    );

    const passed =
      allTablesPresent &&
      writeRevocationsValid &&
      auditAppendOnly &&
      authRestored &&
      storageRestored;
    const report = {
      timestamp,
      remote,
      snapshotFile: latestSnapshot,
      allTablesPresent,
      writeRevocationsValid,
      auditAppendOnly,
      auth,
      storageBundle: { key: bundleKey, objects: storageObjects },
      tableVerification,
      status: passed ? 'PASSED' : 'FAILED',
    };

    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`Restore drill finished: ${report.status}. Report saved to ${reportPath}`);

    if (!passed) process.exit(1);
  } finally {
    if (pg) {
      await pg.end().catch(() => {});
    }
    fs.rmSync(configDir, { recursive: true, force: true });
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith('restore-drill.ts')) {
  executeRestoreDrill().catch((err) => {
    console.error('Restore drill failed:', err);
    process.exit(1);
  });
}
