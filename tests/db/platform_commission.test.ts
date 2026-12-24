import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Pool } = pg;

/**
 * CLT-T-180 (CLT-D-061) — commission is franchisor-set.
 *
 * The platform seat clones a centre's published rate profile into a draft with new
 * commission basis points and publishes it through `publish_rate_profile`. A centre
 * admin or owner is refused, a published row is never updated in place, and the change
 * is audited in the same transaction.
 *
 * The suite owns its own centre so it cannot collide with other DB fixtures.
 */
describe('Platform-seat commission control', () => {
  let pool: pg.Pool;

  const C = '00000000-0000-0000-0000-00000000f001';
  const OWNER = '33333333-3333-3333-3333-33333333f001';
  const ADMIN = '33333333-3333-3333-3333-33333333f002';
  const SUPER = '33333333-3333-3333-3333-33333333f003';

  const METHOD_CASH = '44444444-4444-4444-4444-44444444f001';
  const PROFILE_V1 = '55555555-5555-5555-5555-55555555f001';
  const FEE_HEAD_TUITION = '66666666-6666-6666-6666-66666666f001';

  async function seed(): Promise<void> {
    await pool.query(`
      delete from fee_head_rates where center_id = '${C}';
      delete from fee_heads where center_id = '${C}';
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id = '${C}';
      delete from rate_profiles where center_id = '${C}';
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from payment_methods where center_id = '${C}';

      insert into centers (id, code, name, legal_entity_name, address, phone, status)
      values ('${C}', 'PMC1', 'Platform Commission Center', 'Platform Commission Ltd', 'Dhaka',
              '01700000041', 'active')
      on conflict (id) do update set status = 'active';

      insert into auth.users (id, email) values
        ('${OWNER}', 'pmc-owner@cosmo.local'),
        ('${ADMIN}', 'pmc-admin@cosmo.local'),
        ('${SUPER}', 'pmc-super@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER}', '${C}', 'PMC Owner', 'owner', true),
        ('${ADMIN}', '${C}', 'PMC Admin', 'admin', true),
        ('${SUPER}', null, 'PMC Platform Seat', 'super_admin', true)
      on conflict (id) do update set
        center_id = excluded.center_id, role = excluded.role, active = excluded.active;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
      values ('${C}', '${METHOD_CASH}', 'cash', 'Cash', false, false, 1)
      on conflict (id) do update set active = false;

      insert into fee_heads (id, center_id, code, name, kind, active, sort_order)
      values ('${FEE_HEAD_TUITION}', '${C}', 'tuition', 'Tuition', 'tuition', true, 1)
      on conflict (id) do update set active = true;

      insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C}', '${PROFILE_V1}', 1, '2026-01-01', 'draft', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${OWNER}');

      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values ('${C}', '${PROFILE_V1}', '${METHOD_CASH}', 0);

      update rate_profiles set status = 'published' where id = '${PROFILE_V1}';

      -- The AFTER INSERT seed trigger already wrote a zero row for the draft; the
      -- centre's own published amounts and commission are set here.
      update fee_head_rates
      set amount_poisha = 500000, vat_mode = 'manual', vat_bp = 0, vat_poisha = 0, commission_bp = 4200
      where center_id = '${C}' and rate_profile_id = '${PROFILE_V1}'
        and fee_head_id = '${FEE_HEAD_TUITION}';
      update payment_methods set active = true where center_id = '${C}';
    `);
  }

  async function setCommission(
    options: {
      actor?: string;
      commissionBp?: number;
      headBps?: Array<{ fee_head_id: string; commission_bp: number }> | null;
      effectiveFrom?: string | null;
    } = {},
  ): Promise<string> {
    const res = await pool.query<{ id: string }>(
      `select rpc_create_center_commission_draft(
         $1::uuid, $2::uuid, $3::int, $4::text, $5::jsonb, $6::date
       ) as id`,
      [
        options.actor ?? SUPER,
        C,
        options.commissionBp ?? 4500,
        null,
        options.headBps === undefined ? null : JSON.stringify(options.headBps),
        options.effectiveFrom === undefined ? null : options.effectiveFrom,
      ],
    );
    return res.rows[0]!.id;
  }

  async function setFixedCommission(
    options: {
      actor?: string;
      commissionPoisha?: string;
      headCommissions?: Array<{
        fee_head_id: string;
        commission_mode: 'fixed' | 'percent';
        commission_bp: number;
        commission_poisha: string;
      }> | null;
    } = {},
  ): Promise<string> {
    const res = await pool.query<{ id: string }>(
      `select rpc_create_center_commission_draft(
         $1::uuid, $2::uuid, $3::int, $4::text, $5::jsonb, $6::date, $7::text, $8::bigint
       ) as id`,
      [
        options.actor ?? SUPER,
        C,
        0,
        null,
        options.headCommissions === undefined ? null : JSON.stringify(options.headCommissions),
        null,
        'fixed',
        options.commissionPoisha ?? '25000',
      ],
    );
    return res.rows[0]!.id;
  }

  async function profileRow(id: string) {
    const res = await pool.query(
      `select id, version, status, commission_bp, commission_base,
              commission_mode, commission_poisha::text
         from rate_profiles where id = $1`,
      [id],
    );
    return res.rows[0] as
      | {
          id: string;
          version: number;
          status: string;
          commission_bp: number;
          commission_base: string;
          commission_mode: string;
          commission_poisha: string;
        }
      | undefined;
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    pool = new Pool({ connectionString: testDatabaseUrl() });
    await seed();
  });

  afterAll(async () => {
    if (!pool) return;
    // The schema suite demotes every other centre's owner in one transaction; leave no
    // owner behind, or that demotion trips the zero-owner invariant. Same teardown as
    // students_fee_heads.test.ts.
    await pool.query(`
      alter table profiles disable trigger trg_prevent_zero_owners;
      update profiles set role = 'staff' where id in ('${OWNER}', '${ADMIN}');
      alter table profiles enable trigger trg_prevent_zero_owners;
    `);
    await pool.end();
  });

  it('refuses a centre owner and a centre admin', async () => {
    for (const actor of [OWNER, ADMIN]) {
      await expect(setCommission({ actor })).rejects.toThrow(/403 unauthorized/);
    }
    const drafts = await pool.query(
      `select id from rate_profiles where center_id = $1 and status = 'draft'`,
      [C],
    );
    expect(drafts.rowCount).toBe(0);
  });

  it('refuses commission basis points outside 0..10000', async () => {
    await expect(setCommission({ commissionBp: 10001 })).rejects.toThrow(
      /422 invalid_commission_bp/,
    );
  });

  it('refuses a backdated effective date', async () => {
    await expect(setCommission({ effectiveFrom: '2026-01-02' })).rejects.toThrow(
      /422 effective_date_in_past/,
    );
  });

  it('clones the published profile into a draft with the new commission', async () => {
    const draftId = await setCommission({ commissionBp: 4500 });

    const draft = await profileRow(draftId);
    expect(draft).toMatchObject({
      version: 2,
      status: 'draft',
      commission_bp: 4500,
      commission_base: 'gross_minus_vat',
    });

    // The published row is untouched: no in-place edit, same version and commission.
    expect(await profileRow(PROFILE_V1)).toMatchObject({
      version: 1,
      status: 'published',
      commission_bp: 4200,
    });

    const methodRates = await pool.query(
      'select method_id, charge_bp from method_rates where rate_profile_id = $1',
      [draftId],
    );
    expect(methodRates.rows).toEqual([{ method_id: METHOD_CASH, charge_bp: 0 }]);

    const headRates = await pool.query(
      'select fee_head_id, amount_poisha::text, commission_bp from fee_head_rates where rate_profile_id = $1',
      [draftId],
    );
    expect(headRates.rows).toEqual([
      { fee_head_id: FEE_HEAD_TUITION, amount_poisha: '500000', commission_bp: 4500 },
    ]);
  });

  it('clones the published profile into a draft with a fixed BDT commission (CLT-T-193)', async () => {
    const draftId = await setFixedCommission({ commissionPoisha: '25000' });

    expect(await profileRow(draftId)).toMatchObject({
      status: 'draft',
      commission_mode: 'fixed',
      commission_poisha: '25000',
      commission_bp: 0,
    });
    // Published row is untouched.
    expect(await profileRow(PROFILE_V1)).toMatchObject({
      status: 'published',
      commission_bp: 4200,
    });
  });

  it('refuses a fixed commission that also carries basis points', async () => {
    const res = await pool
      .query(
        `select rpc_create_center_commission_draft(
           $1::uuid, $2::uuid, $3::int, $4::text, $5::jsonb, $6::date, $7::text, $8::bigint
         ) as id`,
        [SUPER, C, 500, null, null, null, 'fixed', '25000'],
      )
      .then(
        () => null,
        (error: Error) => error,
      );
    expect(res).toBeInstanceOf(Error);
    expect((res as Error).message).toMatch(/422 commission_mode_conflict/);
  });

  it('applies a fixed per-head commission override to the draft', async () => {
    const draftId = await setFixedCommission({
      commissionPoisha: '25000',
      headCommissions: [
        {
          fee_head_id: FEE_HEAD_TUITION,
          commission_mode: 'fixed',
          commission_bp: 0,
          commission_poisha: '12000',
        },
      ],
    });

    const headRates = await pool.query(
      `select commission_mode, commission_bp, commission_poisha::text
         from fee_head_rates where rate_profile_id = $1`,
      [draftId],
    );
    expect(headRates.rows).toEqual([
      { commission_mode: 'fixed', commission_bp: 0, commission_poisha: '12000' },
    ]);
  });

  it('applies a per-head commission override to the draft', async () => {
    const draftId = await setCommission({
      commissionBp: 4500,
      headBps: [{ fee_head_id: FEE_HEAD_TUITION, commission_bp: 3000 }],
    });

    const headRates = await pool.query(
      'select commission_bp from fee_head_rates where rate_profile_id = $1',
      [draftId],
    );
    expect(headRates.rows).toEqual([{ commission_bp: 3000 }]);
  });

  it('writes a rate_profile.platform_commission audit row in the same transaction', async () => {
    const draftId = await setCommission({ commissionBp: 4600 });

    const audit = await pool.query(
      `select actor, action, target_table, target_id, before->>'commission_bp' as before_bp,
              after->>'commission_bp' as after_bp
         from audit_log
        where center_id = $1 and target_id = $2 and action = 'rate_profile.platform_commission'`,
      [C, draftId],
    );
    // A seat save reuses the centre's open draft, so the same profile id carries one
    // audit row per change; the 4600 row proves this transaction was audited.
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.rows.map((row) => row.after_bp)).toContain('4600');
    expect(audit.rows[0]).toMatchObject({ actor: SUPER, target_table: 'rate_profiles' });
  });

  it('refuses an in-place update of the published profile', async () => {
    await expect(
      pool.query('update rate_profiles set commission_bp = 9000 where id = $1', [PROFILE_V1]),
    ).rejects.toThrow(/published_rate_profile_immutable/);
  });

  it('publishes the draft as the next version and keeps the old one published', async () => {
    const draftId = await setCommission({ commissionBp: 4700 });

    await pool.query('select publish_rate_profile($1::uuid, $2::uuid, $3::uuid)', [
      C,
      draftId,
      SUPER,
    ]);

    expect(await profileRow(draftId)).toMatchObject({
      version: 2,
      status: 'published',
      commission_bp: 4700,
    });
    expect(await profileRow(PROFILE_V1)).toMatchObject({ version: 1, commission_bp: 4200 });

    const latest = await pool.query(
      `select commission_bp from rate_profiles
        where center_id = $1 and status = 'published'
        order by version desc limit 1`,
      [C],
    );
    expect(latest.rows[0]).toEqual({ commission_bp: 4700 });
  });
});
