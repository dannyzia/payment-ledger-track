import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Client } = pg;

/**
 * Phase 0 of the student-fees plan: the published app release, on a database built from
 * `supabase/migrations` in filename order (the throwaway `clt_test` database, CLT-D-026).
 *
 * The row decides whether a centre sees "Update available" or a notice it cannot
 * dismiss, so the checks are about the writer, not the screen: only the platform seat may
 * publish, the two versions are ordered and compared as numbers, an inverted pair is
 * refused, and the change lands in the audit log.
 */

const SEAT = 'ac000000-0000-4000-8000-000000000001';
// A staff member, not an owner: the suites share one database and `schema.test.ts`
// demotes every owner it finds, which the one-owner trigger refuses for a centre
// whose only owner this fixture had made.
const STAFF = 'ac000000-0000-4000-8000-000000000002';
const CENTER = 'ac000000-0000-4000-8000-000000000010';

let db: pg.Client;

async function seed(): Promise<void> {
  await db.query(`
    INSERT INTO auth.users (id, email) VALUES
      ('${SEAT}', 'seat.release@cosmo.local'),
      ('${STAFF}', 'staff.release@cosmo.local')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO centers (id, code, name, legal_entity_name, address, phone)
    VALUES ('${CENTER}', 'ARL', 'App Release', 'App Release Ltd', 'Dhaka', '01700000003')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO center_counters (center_id, next_entry_number) VALUES ('${CENTER}', 1)
    ON CONFLICT (center_id) DO NOTHING;

    INSERT INTO profiles (id, center_id, full_name, role, active) VALUES
      ('${SEAT}', NULL, 'Platform Seat', 'super_admin', true),
      ('${STAFF}', '${CENTER}', 'Release Staff', 'staff', true)
    ON CONFLICT (id) DO UPDATE SET center_id = EXCLUDED.center_id, role = EXCLUDED.role, active = EXCLUDED.active;
  `);
}

async function publish(
  actor: string,
  latest: string,
  minimum: string,
  url = '/downloads/dp-ledger-track.apk',
): Promise<void> {
  await db.query('SELECT admin_set_app_release($1, $2, $3, $4, $5, $6)', [
    'android',
    latest,
    minimum,
    url,
    'release test',
    actor,
  ]);
}

beforeAll(async () => {
  await ensureTestDatabase();
  db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  await seed();
}, 180_000);

afterAll(async () => {
  if (!db) return;
  await db.query(
    `UPDATE app_releases SET latest_version = '1.0.2', minimum_version = '1.0.0', notes = NULL`,
  );
  await db.end();
});

describe('app release publishing', () => {
  it('ships a seeded row that the app can read', async () => {
    const row = await db.query(
      `SELECT latest_version, minimum_version, download_url FROM app_releases WHERE platform = 'android'`,
    );
    expect(row.rowCount).toBe(1);
    expect(row.rows[0].download_url).toBe('/downloads/dp-ledger-track.apk');
  });

  it('refuses a centre role', async () => {
    await expect(publish(STAFF, '1.0.3', '1.0.0')).rejects.toThrow(/403 unauthorized/);
  });

  it('refuses a pair whose minimum is above the newest version', async () => {
    await expect(publish(SEAT, '1.0.3', '1.0.4')).rejects.toThrow(/422 minimum_above_latest/);
  });

  it('refuses a version that is not MAJOR.MINOR.PATCH', async () => {
    await expect(publish(SEAT, 'v1.0.3', '1.0.0')).rejects.toThrow(/422 invalid_version/);
  });

  it('orders 1.0.10 above 1.0.9, which a string comparison would not', async () => {
    await publish(SEAT, '1.0.10', '1.0.9');
    const rows = await db.query(
      `SELECT 1 FROM app_releases WHERE platform = 'android'
       AND string_to_array(minimum_version, '.')::int[] <= string_to_array(latest_version, '.')::int[]`,
    );
    expect(rows.rowCount).toBe(1);
    await expect(publish(SEAT, '1.0.9', '1.0.10')).rejects.toThrow(/422 minimum_above_latest/);
  });

  it('publishes and audits as the platform seat', async () => {
    await publish(SEAT, '1.0.4', '1.0.1');

    const row = await db.query(
      `SELECT latest_version, minimum_version, updated_by FROM app_releases WHERE platform = 'android'`,
    );
    expect(row.rows[0]).toMatchObject({
      latest_version: '1.0.4',
      minimum_version: '1.0.1',
      updated_by: SEAT,
    });

    const audit = await db.query(
      `SELECT actor, center_id, before, after FROM audit_log
       WHERE action = 'app_release.update' ORDER BY id DESC LIMIT 1`,
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].actor).toBe(SEAT);
    expect(audit.rows[0].center_id).toBeNull();
    expect(audit.rows[0].after).toMatchObject({
      latest_version: '1.0.4',
      minimum_version: '1.0.1',
    });
    expect(audit.rows[0].before).not.toBeNull();
  });
});
