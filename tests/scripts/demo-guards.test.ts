import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type pg from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assertDemoDatabase,
  DEMO_FRANCHISOR_EMAIL,
  readConfig,
  seedDemo,
  LOCAL_STACK_FLAG,
  type DemoConfig,
} from '../../scripts/demo/seed.ts';
import { emptyBuckets, run as runReset, WIPE_TABLES } from '../../scripts/demo/reset.ts';

/**
 * The demo reset deletes rows with no center predicate. Two things stand between it
 * and a real ledger: the project-ref allowlist in `readConfig`, and the single-DEMO-
 * center check in `assertDemoDatabase`. Both are proven here, against the same
 * functions the workflows call — not against a description of them.
 *
 * `DEMO_LOCAL_STACK` is the one override that disables the allowlist. It must stay
 * unusable from CI, unusable off loopback, and unusable on the development port.
 */

const DEMO_REF = 'demorefabcdefghij';
const PROD_REF = 'prodrefabcdefghij';
const POOLER = 'pooler.supabase.com:5432/postgres';

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    DEMO_DATABASE_URL: `postgresql://postgres.${DEMO_REF}:pw@aws-0-ap-south-1.${POOLER}`,
    DEMO_SUPABASE_URL: 'https://demo.example.test',
    DEMO_SERVICE_ROLE_KEY: 'service-key-from-the-test',
    DEMO_PROJECT_REF: DEMO_REF,
    ...overrides,
  } as NodeJS.ProcessEnv;
}

const LOCAL_DB = 'postgresql://postgres:postgres@127.0.0.1:54342/postgres';

const LOCAL_ENV: Record<string, string> = {
  [LOCAL_STACK_FLAG]: '1',
  DEMO_DATABASE_URL: LOCAL_DB,
  DEMO_SUPABASE_URL: 'http://127.0.0.1:54341',
  DEMO_SERVICE_ROLE_KEY: 'service-key-from-the-test',
};

const CONFIG: DemoConfig = {
  databaseUrl: LOCAL_DB,
  supabaseUrl: 'http://127.0.0.1:54341',
  serviceKey: 'service-key-from-the-test',
  ownerEmail: 'demo-owner@cosmoledger.demo',
  ownerPassword: 'DemoLedger2026',
  localStack: true,
};

/** Records every statement a script would send, so "wrote nothing" is checkable. */
function fakeClient(rows: Array<Array<Record<string, unknown>>>) {
  const calls: string[] = [];
  let index = 0;
  const client = {
    calls,
    query: async (sql: string) => {
      calls.push(sql);
      const result = rows[index] ?? rows[rows.length - 1] ?? [];
      index++;
      return { rows: result, rowCount: result.length };
    },
    end: async () => undefined,
    connect: async () => undefined,
  };
  return client;
}

const noAdmin = {} as SupabaseClient;

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readConfig refuses anything but the demo project', () => {
  it('refuses a production connection string under the demo project ref', () => {
    expect(() =>
      readConfig(
        env({
          DEMO_DATABASE_URL: `postgresql://postgres.${PROD_REF}:pw@aws-0-ap-south-1.${POOLER}`,
        }),
      ),
    ).toThrow(/does not belong to DEMO_PROJECT_REF/);
  });

  it('refuses the demo project over the IPv6-only direct host', () => {
    expect(() =>
      readConfig(
        env({
          DEMO_DATABASE_URL: `postgresql://postgres:${DEMO_REF}@db.${DEMO_REF}.supabase.co:5432/postgres`,
        }),
      ),
    ).toThrow(/not a Session pooler URL/);
  });

  it('accepts the demo project over the Session pooler', () => {
    expect(readConfig(env()).localStack).toBe(false);
  });
});

describe(`${LOCAL_STACK_FLAG} is a hand-run override only`, () => {
  it('is refused on a CI runner even with a valid loopback target', () => {
    expect(() => readConfig({ ...LOCAL_ENV, GITHUB_ACTIONS: 'true' })).toThrow(
      /hand-run override; it is refused in CI/,
    );
    expect(() => readConfig({ ...LOCAL_ENV, CI: 'true' })).toThrow(/refused in CI/);
  });

  it('refuses a non-loopback host', () => {
    expect(() =>
      readConfig({
        ...LOCAL_ENV,
        DEMO_DATABASE_URL: 'postgresql://postgres:pw@db.example.com:54342/postgres',
      }),
    ).toThrow(/non-loopback host/);
  });

  it('refuses the development database port', () => {
    expect(() =>
      readConfig({
        ...LOCAL_ENV,
        DEMO_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      }),
    ).toThrow(/development database port/);
  });

  it('refuses a port that is not the isolated stack', () => {
    expect(() =>
      readConfig({
        ...LOCAL_ENV,
        DEMO_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54341/postgres',
      }),
    ).toThrow(/needs the isolated stack on port 54342/);
  });

  it('allows the isolated stack on loopback, and says so loudly', () => {
    const config = readConfig(LOCAL_ENV);
    expect(config.localStack).toBe(true);
    expect(console.warn).toHaveBeenCalled();
    const banner = vi
      .mocked(console.warn)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(banner).toContain('PROJECT-REF ALLOWLIST IS OFF');
  });
});

describe('a database with two centers is never the demo', () => {
  it('assertDemoDatabase refuses two centers', async () => {
    const client = fakeClient([[{ n: 2 }]]);
    await expect(assertDemoDatabase(client as unknown as pg.Client)).rejects.toThrow(
      /the database holds 2 centers/,
    );
  });

  it('assertDemoDatabase refuses a single center that is not DEMO', async () => {
    const client = fakeClient([[{ n: 1 }], [{ code: 'MHK' }]]);
    await expect(assertDemoDatabase(client as unknown as pg.Client)).rejects.toThrow(
      /the only center is not DEMO/,
    );
  });

  it('assertDemoDatabase allows an empty database and the DEMO center', async () => {
    await expect(
      assertDemoDatabase(fakeClient([[{ n: 0 }]]) as unknown as pg.Client),
    ).resolves.toEqual({ centers: 0, code: null });

    await expect(
      assertDemoDatabase(fakeClient([[{ n: 1 }], [{ code: 'DEMO' }]]) as unknown as pg.Client),
    ).resolves.toEqual({ centers: 1, code: 'DEMO' });
  });

  it('seedDemo stops before it writes anything', async () => {
    const client = fakeClient([[{ n: 2 }]]);
    await expect(seedDemo(client as unknown as pg.Client, CONFIG)).rejects.toThrow(
      /the database holds 2 centers/,
    );
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]).toMatch(/count\(\*\)::int as n from centers/i);
    expect(client.calls.join('\n')).not.toMatch(/insert|update|delete|rpc_/i);
  });

  it('reset stops before the first delete', async () => {
    const client = fakeClient([[{ n: 2 }]]);
    await expect(
      runReset(CONFIG, { client: client as unknown as pg.Client, admin: noAdmin }),
    ).rejects.toThrow(/the database holds 2 centers/);
    expect(client.calls.join('\n')).not.toMatch(/delete from/i);
    // The preflight check is the only statement that reached the database.
    expect(client.calls).toHaveLength(1);
  });
});

describe('demo-reset workflow and missing Storage buckets', () => {
  it('specifies a pnpm version in demo-reset.yml or packageManager in package.json', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      packageManager?: string;
    };
    const workflow = fs.readFileSync(
      path.join(repoRoot, '.github/workflows/demo-reset.yml'),
      'utf8',
    );
    const hasActionVersion =
      /uses:\s*pnpm\/action-setup@v\d+[\s\S]*?with:[\s\S]*?^\s+version:\s*\S+/m.test(workflow);
    expect(Boolean(pkg.packageManager) || hasActionVersion).toBe(true);
  });

  it('emptyBuckets skips buckets that do not exist yet without failing', async () => {
    const remove = vi.fn();
    const list = vi.fn().mockResolvedValue({ data: null, error: new Error('Bucket not found') });
    const admin = {
      storage: {
        from: vi.fn(() => ({ list, remove })),
      },
    } as unknown as SupabaseClient;

    await expect(emptyBuckets(admin)).resolves.toBe(0);
    expect(list).toHaveBeenCalledTimes(3);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('demo seed carries the Plan 027 franchisor account and grant', () => {
  it('uses the fixed demo franchisor email', () => {
    expect(DEMO_FRANCHISOR_EMAIL).toBe('franchisor@cosmoledger.demo');
  });

  it('creates a franchisor account and an idempotent active grant for the demo center', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/demo/seed.ts'), 'utf8');
    expect(source).toMatch(/export const DEMO_FRANCHISOR_EMAIL = 'franchisor@cosmoledger\.demo'/);
    expect(source).toMatch(/app_metadata: \{ role: 'franchisor'/);
    expect(source).toContain('ensureFranchisor(client, admin, centerId, ownerId, config)');
    expect(source).toContain('insert into franchisor_grants');
    expect(source).toMatch(/revoked_at is null limit 1/);
    expect(source).toContain('if (!existingGrant.rowCount)');
  });
});

describe('demo reset wipes Plan 024/025 child tables in FK-safe order', () => {
  it('orders communication_log -> fee_dues -> entries -> students -> roll_counters -> message_templates', () => {
    const index = (table: string): number => WIPE_TABLES.indexOf(table as never);
    for (const table of [
      'communication_log',
      'fee_dues',
      'entries',
      'students',
      'roll_counters',
      'message_templates',
    ]) {
      expect(index(table)).toBeGreaterThanOrEqual(0);
    }
    expect(index('communication_log')).toBeLessThan(index('fee_dues'));
    expect(index('fee_dues')).toBeLessThan(index('entries'));
    expect(index('entries')).toBeLessThan(index('students'));
    expect(index('message_templates')).toBeLessThan(index('audit_log'));
  });

  it('wipes expense_entries before devices and keeps expense_heads', () => {
    const index = (table: string): number => WIPE_TABLES.indexOf(table as never);
    expect(index('expense_entries')).toBeGreaterThanOrEqual(0);
    expect(index('expense_entries')).toBeLessThan(index('devices'));
    expect(index('expense_heads')).toBe(-1);
  });

  it('wipes franchisor_access_log before franchisor_grants and keeps both tables (Plan 027)', () => {
    const index = (table: string): number => WIPE_TABLES.indexOf(table as never);
    expect(index('franchisor_access_log')).toBeGreaterThanOrEqual(0);
    expect(index('franchisor_grants')).toBeGreaterThanOrEqual(0);
    expect(index('franchisor_access_log')).toBeLessThan(index('franchisor_grants'));
    // Both tables stay in the schema; reset clears rows only, never drops tables.
    const resetSource = fs.readFileSync(
      path.resolve(__dirname, '../../scripts/demo/reset.ts'),
      'utf8',
    );
    expect(resetSource).not.toMatch(/drop\s+table\s+(if\s+exists\s+)?franchisor_/i);
  });
});
