#!/usr/bin/env tsx
/**
 * CLT-T-096 — the monthly demo reset (docs/DEMO_ENVIRONMENT_PLAN.md §2).
 *
 * Order matters and is the whole design:
 *
 *   1. wipe the ledger, leaving the centre, its methods, its payables, its rate
 *      profiles, its settings and the demo owner;
 *   2. empty the two Storage buckets (SQL deletes leave the files behind);
 *   3. delete every auth user except the demo owner;
 *   4. re-seed through scripts/demo/seed.ts, i.e. through the app's own routines;
 *   5. only THEN write the `demo.reset` audit row — the wipe includes `audit_log`, so
 *      a row written before it would be deleted with everything else (plan §2.2).
 *
 * Append-only is not an obstacle: `trg_entries_immutability` and its siblings are
 * ordinary BEFORE DELETE triggers. They are disabled for this transaction, the rows
 * are deleted, the triggers are re-enabled, and `tgenabled` is read back and asserted
 * — the same shape as `maintenance_purge_entries`.
 *
 * Public log: step names and counts only. No host, project ref, key or address.
 *
 * Usage: pnpm demo:reset
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  assertDemoDatabase,
  loadDemoEnv,
  readConfig,
  safeError,
  seedDemo,
  type DemoConfig,
} from './seed.ts';

const { Client } = pg;

/**
 * Children first. `center_counters` is the only table that cascades from `centers`,
 * so everything below `centers` has to go in this order. Kept tables: `centers`,
 * `profiles`, `payment_methods`, `method_rates`, `payables`, `rate_profiles`,
 * `app_settings`, `center_counters`, `fee_heads`, `fee_head_rates`, `expense_heads`,
 * `app_releases`.
 *
 * Plan 024/025/026 children go first so demo students, roll numbers, dues, message
 * templates and communication rows are re-created clean instead of accumulating:
 * `communication_log` references `fee_dues` and `students`; `fee_dues` references
 * `entries` and `students`; `entries` references `students` and `devices`.
 */
export const WIPE_TABLES = [
  'franchisor_access_log',
  'franchisor_grants',
  'communication_log',
  'fee_dues',
  'statement_lines',
  'statement_payables',
  'settlement_payments',
  'entry_reconciliation_exceptions',
  'month_close_events',
  'month_closes',
  'settlements',
  'statements',
  'sync_ops',
  'entries',
  'students',
  'roll_counters',
  'message_templates',
  'expense_entries',
  'devices',
  'audit_log',
] as const;

const STORAGE_BUCKETS = ['receipts', 'statements', 'student-photos'] as const;

function step(name: string): void {
  console.log(`== ${name}`);
}

function count(name: string, value: number): void {
  console.log(`   ${name}: ${value}`);
}

/**
 * Every user except the demo owner and the platform runner seat is removed.
 *
 * The runner seat cannot always go: `centers` — which the reset keeps — names the
 * profile that created the centre, so the cascade delete is refused. That is the
 * approved fallback in plan §2.4a: keep the seat, rotate its password to 32 random
 * bytes nobody holds and never prints, so it is not a usable login either way.
 */
async function wipeAuthUsers(
  admin: SupabaseClient,
  keepEmails: string[],
): Promise<{ removed: number; kept: number }> {
  const keep = new Set(keepEmails.map((email) => email.toLowerCase()));
  let removed = 0;
  let kept = 0;
  // Deleting shifts the pages, so each pass restarts at page 1 and stops when a full
  // pass removes nothing. The attempt cap is the safety net, not the loop condition.
  for (let pass = 0; pass < 50; pass++) {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    if (error) throw error;
    const users = data?.users ?? [];
    let removedThisPass = 0;
    for (const user of users) {
      const email = user.email?.toLowerCase() ?? '';
      if (keep.has(email)) continue;
      const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
      if (deleteError) {
        // A kept row still names this profile (the centre names its creator). Leave the
        // seat, strip its password, and do not retry it for the rest of this run.
        const { error: rotateError } = await admin.auth.admin.updateUserById(user.id, {
          password: crypto.randomBytes(32).toString('base64url'),
        });
        if (rotateError) throw rotateError;
        kept++;
        removedThisPass++;
        if (email) keep.add(email);
        continue;
      }
      removed++;
      removedThisPass++;
    }
    if (removedThisPass === 0) break;
  }
  return { removed, kept };
}

/** Storage has no "empty bucket" call: list, then remove what is listed. */
export async function emptyBuckets(admin: SupabaseClient): Promise<number> {
  let removed = 0;
  for (const bucket of STORAGE_BUCKETS) {
    const { data: entries, error } = await admin.storage.from(bucket).list('', { limit: 1000 });
    if (error) {
      // A bucket that was never created is empty, not broken (same rule as the backup).
      continue;
    }
    const paths: string[] = [];
    for (const entry of entries ?? []) {
      if (entry.id === null) {
        const { data: nested } = await admin.storage.from(bucket).list(entry.name, { limit: 1000 });
        for (const child of nested ?? []) {
          if (child.id !== null) paths.push(`${entry.name}/${child.name}`);
        }
      } else {
        paths.push(entry.name);
      }
    }
    if (paths.length === 0) continue;
    const { error: removeError } = await admin.storage.from(bucket).remove(paths);
    if (removeError) throw removeError;
    removed += paths.length;
  }
  return removed;
}

async function disableTriggers(client: pg.Client): Promise<void> {
  for (const table of WIPE_TABLES) {
    await client.query(`alter table ${table} disable trigger user`);
  }
}

async function enableTriggers(client: pg.Client): Promise<void> {
  for (const table of WIPE_TABLES) {
    await client.query(`alter table ${table} enable trigger user`);
  }
}

/**
 * The append-only guarantee is only restored if every trigger reads back enabled.
 *
 * `tgenabled` is a column of `pg_trigger`, not of `pg_class`: `disable trigger user`
 * marks each non-internal trigger of the table, so that is the row to read back.
 */
async function assertTriggersEnabled(
  client: pg.Client,
): Promise<{ tables: number; triggers: number }> {
  const rows = await client.query<{ relname: string; enabled: boolean; triggers: number }>(
    `select c.relname,
            coalesce(bool_and(t.tgenabled = 'O'), true) as enabled,
            count(t.oid)::int as triggers
     from pg_class c
     left join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal
     where c.relname = any($1::text[]) and c.relkind = 'r'
     group by c.relname`,
    [WIPE_TABLES],
  );
  if (rows.rowCount !== WIPE_TABLES.length)
    throw new Error('wipe table list does not match schema');
  const disabled = rows.rows.filter((row) => row.enabled !== true);
  if (disabled.length > 0) throw new Error('triggers were not re-enabled after the wipe');
  return {
    tables: rows.rows.length,
    triggers: rows.rows.reduce((total, row) => total + Number(row.triggers ?? 0), 0),
  };
}

export async function wipeLedger(client: pg.Client): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  await disableTriggers(client);
  try {
    for (const table of WIPE_TABLES) {
      const before = await client.query<{ n: string }>(`select count(*)::text as n from ${table}`);
      await client.query(`delete from ${table}`);
      deleted[table] = Number(before.rows[0]?.n ?? '0');
      count(table, deleted[table] ?? 0);
    }
  } finally {
    await enableTriggers(client);
  }
  const verified = await assertTriggersEnabled(client);
  count('tables with triggers checked', verified.tables);
  count('triggers enabled', verified.triggers);
  return deleted;
}

async function writeResetRecord(
  client: pg.Client,
  centerId: string,
  summary: { deleted: Record<string, number>; filed: number; seededStatement: boolean },
): Promise<void> {
  const totalDeleted = Object.values(summary.deleted).reduce((sum, n) => sum + n, 0);
  await client.query(
    `insert into audit_log (center_id, actor, action, target_table, target_id, after)
     values ($1::uuid, null, 'demo.reset', 'centers', $2, $3::jsonb)`,
    [
      centerId,
      centerId,
      JSON.stringify({
        rows_deleted: totalDeleted,
        tables_wiped: Object.keys(summary.deleted).length,
        entries_seeded: summary.filed,
        statement_seeded: summary.seededStatement,
      }),
    ],
  );
}

/** Injected by tests; production and CI let `run` open its own client. */
export interface ResetDeps {
  client: pg.Client;
  admin: SupabaseClient;
}

export async function run(config: DemoConfig, deps?: ResetDeps): Promise<void> {
  const own = deps === undefined;
  const client = deps?.client ?? new Client({ connectionString: config.databaseUrl });
  if (own) await (client as pg.Client).connect();
  const admin =
    deps?.admin ??
    createClient(config.supabaseUrl, config.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  try {
    step('preflight');
    // The deletes below carry no center predicate, so this is the only thing that
    // stops the wipe from reaching a real ledger. Checked before the first delete.
    const target = await assertDemoDatabase(client);
    count('centers present', target.centers);
    const center = await client.query<{ id: string }>(`select id from centers where code = 'DEMO'`);
    count('demo centre present', center.rowCount ?? 0);

    step('wipe ledger');
    const deleted = await wipeLedger(client);

    step('empty storage');
    count('files removed', await emptyBuckets(admin));

    step('reset auth users');
    const users = await wipeAuthUsers(admin, [config.ownerEmail]);
    count('users removed', users.removed);
    count('seats kept with a rotated password', users.kept);

    step('reseed');
    const seeded = await seedDemo(client, config);
    count('entries filed', seeded.filed);

    step('write reset record');
    // After the wipe, never before it: this row is the one that survives.
    await writeResetRecord(client, seeded.centerId, {
      deleted,
      filed: seeded.filed,
      seededStatement: seeded.statementCreated,
    });
    count('reset records written', 1);

    step('done');
  } finally {
    if (own) await client.end();
  }
}

async function main(): Promise<void> {
  loadDemoEnv();
  // readConfig owns every target check: the project-ref allowlist, the pooler
  // requirement, and the DEMO_LOCAL_STACK escape hatch that pins a local run to
  // e2e/supabase on loopback and is refused on a CI runner.
  await run(readConfig());
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main().catch((error: unknown) => {
    // Action log is public: code or a scrubbed message, never the raw error.
    console.error(`demo reset failed: ${safeError(error)}`);
    process.exitCode = 1;
  });
}
