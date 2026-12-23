import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Pool } = pg;

/**
 * CLT-T-189 (CLT-D-062, Stage 2): dual-mode rates in Postgres.
 *
 * Every center owns its commission, VAT and method charge as either integer
 * basis points (`percent`) or integer poisha (`fixed`), never both. These
 * tests exercise the schema defaults, the mutual-exclusivity CHECK
 * constraints, the draft -> publish -> clone path, the sync push snapshot and
 * arithmetic backstops for fixed commission and fixed charge (business- and
 * customer-borne), and the fixed expense charge calculation.
 *
 * The suite owns its three centers (main, run, target) and never touches the
 * development database. Each assertion uses integer strings only.
 */
describe('Dual-mode rate schema, constraints and RPCs', () => {
  let pool: pg.Pool;
  let today: string;

  const C_MAIN = '00000000-0000-0000-0000-00000000d001';
  const C_RUN = '00000000-0000-0000-0000-00000000d002';
  const C_TARGET = '00000000-0000-0000-0000-00000000d003';

  const OWNER_MAIN = '33333333-3333-3333-3333-33333333d001';
  const OWNER_RUN = '33333333-3333-3333-3333-33333333d002';
  const SUPER = '33333333-3333-3333-3333-33333333d003';

  const M_CASH = '44444444-4444-4444-4444-44444444d101';
  const M_BKASH = '44444444-4444-4444-4444-44444444d102';
  const M_CARD = '44444444-4444-4444-4444-44444444d103';

  const MR_BKASH = '44444444-4444-4444-4444-44444444d201';
  const MR_CARD = '44444444-4444-4444-4444-44444444d202';

  const MT_CASH = '44444444-4444-4444-4444-44444444d301';
  const MT_BKASH = '44444444-4444-4444-4444-44444444d302';
  const MT_CARD = '44444444-4444-4444-4444-44444444d303';

  const P_BASE = '55555555-5555-5555-5555-55555555d001';
  const P_CHECK = '55555555-5555-5555-5555-55555555d002';
  const P_LEGACY = '55555555-5555-5555-5555-55555555d003';
  const P_RUN = '55555555-5555-5555-5555-55555555d004';
  const P_TARGET_BASE = '55555555-5555-5555-5555-55555555d005';

  const H_TUITION = '66666666-6666-6666-6666-66666666d001';
  const H_ADMISSION = '66666666-6666-6666-6666-66666666d002';
  const HT_TUITION = '66666666-6666-6666-6666-66666666d003';
  const HT_ADMISSION = '66666666-6666-6666-6666-66666666d004';

  const DEVICE_RUN = 'dd000000-0000-0000-0000-00000000d999';

  async function cleanupCenters(): Promise<void> {
    await pool.query(`
      delete from sync_ops where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      delete from devices where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      alter table entries enable trigger trg_entries_immutability;
      alter table expense_entries disable trigger user;
      delete from expense_entries where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      alter table expense_entries enable trigger user;
      delete from fee_head_rates where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      delete from rate_profiles where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from fee_heads where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      delete from payment_methods where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      delete from expense_heads where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
      delete from center_counters where center_id in ('${C_MAIN}', '${C_RUN}', '${C_TARGET}');
    `);
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    pool = new Pool({ connectionString: testDatabaseUrl() });

    today = (
      await pool.query<{ d: string }>("select (now() at time zone 'Asia/Dhaka')::date::text as d")
    ).rows[0]!.d;

    await cleanupCenters();

    await pool.query(`
      insert into centers (id, code, name, legal_entity_name, address, phone, status) values
        ('${C_MAIN}', 'DMA', 'Dual Mode Main', 'Dual Mode Main Ltd', 'Dhaka', '01700000101', 'active'),
        ('${C_RUN}', 'DMR', 'Dual Mode Run', 'Dual Mode Run Ltd', 'Dhaka', '01700000102', 'active'),
        ('${C_TARGET}', 'DMT', 'Dual Mode Target', 'Dual Mode Target Ltd', 'Dhaka', '01700000103', 'active')
      on conflict (id) do update set status = 'active';

      -- Remove any auto-seeded heads so the two explicit heads below are the only
      -- active heads for the completeness gate.
      delete from fee_heads where center_id in ('${C_MAIN}', '${C_TARGET}');
      insert into fee_heads (id, center_id, code, name, kind, active, sort_order) values
        ('${H_TUITION}', '${C_MAIN}', 'tuition', 'Tuition', 'tuition', true, 1),
        ('${H_ADMISSION}', '${C_MAIN}', 'admission', 'Admission', 'admission', true, 2),
        ('${HT_TUITION}', '${C_TARGET}', 'tuition', 'Tuition', 'tuition', true, 1),
        ('${HT_ADMISSION}', '${C_TARGET}', 'admission', 'Admission', 'admission', true, 2);

      insert into auth.users (id, email) values
        ('${OWNER_MAIN}', 'dual-owner-main@cosmo.local'),
        ('${OWNER_RUN}', 'dual-owner-run@cosmo.local'),
        ('${SUPER}', 'dual-super@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER_MAIN}', '${C_MAIN}', 'Dual Main Owner', 'owner', true),
        ('${OWNER_RUN}', '${C_RUN}', 'Dual Run Owner', 'owner', true),
        ('${SUPER}', null, 'Dual Super Seat', 'super_admin', true)
      on conflict (id) do update set
        center_id = excluded.center_id, role = excluded.role, active = excluded.active;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order) values
        ('${C_MAIN}', '${M_CASH}', 'cash', 'Cash', false, false, 1),
        ('${C_MAIN}', '${M_BKASH}', 'bkash', 'bKash', false, false, 2),
        ('${C_MAIN}', '${M_CARD}', 'card', 'Card', false, false, 3),
        ('${C_RUN}', '${MR_BKASH}', 'bkash', 'bKash', false, false, 1),
        ('${C_RUN}', '${MR_CARD}', 'card', 'Card', false, false, 2),
        ('${C_TARGET}', '${MT_CASH}', 'cash', 'Cash', false, false, 1),
        ('${C_TARGET}', '${MT_BKASH}', 'bkash', 'bKash', false, false, 2),
        ('${C_TARGET}', '${MT_CARD}', 'card', 'Card', false, false, 3)
      on conflict (id) do update set active = false;

      -- Main baseline published profile (percent defaults).
      insert into rate_profiles (center_id, id, version, status, effective_from, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C_MAIN}', '${P_BASE}', 1, 'draft', '2026-01-01', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${OWNER_MAIN}');
      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp) values
        ('${C_MAIN}', '${P_BASE}', '${M_CASH}', 0),
        ('${C_MAIN}', '${P_BASE}', '${M_BKASH}', 0),
        ('${C_MAIN}', '${P_BASE}', '${M_CARD}', 0);
      update fee_head_rates set amount_poisha = 100000, vat_mode = 'manual', vat_bp = 0,
        vat_poisha = 0, commission_bp = 4200
      where center_id = '${C_MAIN}' and rate_profile_id = '${P_BASE}';
      update rate_profiles set status = 'published' where id = '${P_BASE}';
      update payment_methods set active = true where center_id = '${C_MAIN}';

      -- Target baseline published profile so its methods can be active before clone.
      insert into rate_profiles (center_id, id, version, status, effective_from, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C_TARGET}', '${P_TARGET_BASE}', 1, 'draft', '2026-01-01', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${SUPER}');
      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp) values
        ('${C_TARGET}', '${P_TARGET_BASE}', '${MT_CASH}', 0),
        ('${C_TARGET}', '${P_TARGET_BASE}', '${MT_BKASH}', 0),
        ('${C_TARGET}', '${P_TARGET_BASE}', '${MT_CARD}', 0);
      update fee_head_rates set amount_poisha = 100000, vat_mode = 'manual', vat_bp = 0,
        vat_poisha = 0, commission_bp = 4200
      where center_id = '${C_TARGET}' and rate_profile_id = '${P_TARGET_BASE}';
      update rate_profiles set status = 'published' where id = '${P_TARGET_BASE}';
      update payment_methods set active = true where center_id = '${C_TARGET}';

      -- Run center: fixed commission and fixed per-method charges (both bearer types).
      insert into rate_profiles (center_id, id, version, status, effective_from, vat_mode, vat_bp,
        vat_poisha, commission_base, commission_bp, commission_mode, commission_poisha,
        charges_borne_by, created_by)
      values ('${C_RUN}', '${P_RUN}', 1, 'draft', '${today}', 'manual', 0, 0,
        'gross_minus_vat', 0, 'fixed', 20000, 'business', '${OWNER_RUN}');
      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp, charge_mode,
        charge_poisha, charges_borne_by) values
        ('${C_RUN}', '${P_RUN}', '${MR_BKASH}', 0, 'fixed', 1500, 'business'),
        ('${C_RUN}', '${P_RUN}', '${MR_CARD}', 0, 'fixed', 2500, 'customer');
      update rate_profiles set status = 'published' where id = '${P_RUN}';
      update payment_methods set active = true where center_id = '${C_RUN}';
    `);

    const heads = await pool.query<{ n: number }>(
      'select count(*)::int as n from expense_heads where center_id = $1',
      [C_RUN],
    );
    if (heads.rows[0]!.n === 0) {
      await pool.query('select fn_seed_expense_heads($1::uuid)', [C_RUN]);
    }
  }, 180_000);

  afterAll(async () => {
    if (!pool) return;
    await cleanupCenters();
    await pool.query(`
      alter table profiles disable trigger trg_prevent_zero_owners;
      update profiles set role = 'staff' where id in ('${OWNER_MAIN}', '${OWNER_RUN}');
      alter table profiles enable trigger trg_prevent_zero_owners;
    `);
    await pool.end();
  });

  it('defaults existing rows to percent with zero poisha and accepts the legacy draft call', async () => {
    // A legacy insert that names none of the new columns gets the backward defaults.
    await pool.query(
      `insert into rate_profiles (center_id, id, version, status, effective_from, vat_mode, vat_bp,
         commission_base, commission_bp, created_by)
       values ($1, $2, 9, 'draft', $3::date, 'manual', 0, 'gross_minus_vat', 4200, $4)`,
      [C_MAIN, P_LEGACY, today, OWNER_MAIN],
    );

    const profile = await pool.query(
      `select vat_poisha::text as vat_poisha, commission_mode, commission_poisha::text as commission_poisha
       from rate_profiles where id = $1`,
      [P_LEGACY],
    );
    expect(profile.rows[0]).toEqual({
      vat_poisha: '0',
      commission_mode: 'percent',
      commission_poisha: '0',
    });

    // The seed trigger copied the published head rows with the new defaults.
    const seededHead = await pool.query(
      `select commission_mode, commission_poisha::text as commission_poisha
       from fee_head_rates where rate_profile_id = $1 and fee_head_id = $2`,
      [P_LEGACY, H_TUITION],
    );
    expect(seededHead.rows[0]).toEqual({ commission_mode: 'percent', commission_poisha: '0' });

    // A legacy method_rates insert gets percent, zero poisha and business bearer.
    await pool.query(
      `insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
       values ($1, $2, $3, 115)`,
      [C_MAIN, P_LEGACY, M_CASH],
    );
    const legacyMethod = await pool.query(
      `select charge_mode, charge_poisha::text as charge_poisha, charges_borne_by
       from method_rates where rate_profile_id = $1 and method_id = $2`,
      [P_LEGACY, M_CASH],
    );
    expect(legacyMethod.rows[0]).toEqual({
      charge_mode: 'percent',
      charge_poisha: '0',
      charges_borne_by: 'business',
    });

    // An old 9-argument call still resolves against the widened function.
    const legacyDraft = await pool.query<{ id: string }>(
      `select create_or_update_draft_rate_profile(
         $1::uuid, null, $2::date, 'manual', 0, 'gross_minus_vat', 4200, $3::jsonb, $4::uuid
       ) as id`,
      [C_MAIN, today, JSON.stringify([{ method_id: M_CASH, charge_bp: 0 }]), OWNER_MAIN],
    );
    const legacyDraftId = legacyDraft.rows[0]!.id;
    const legacyDraftRow = await pool.query(
      `select vat_poisha::text as vat_poisha, commission_mode, commission_poisha::text as commission_poisha
       from rate_profiles where id = $1`,
      [legacyDraftId],
    );
    expect(legacyDraftRow.rows[0]).toEqual({
      vat_poisha: '0',
      commission_mode: 'percent',
      commission_poisha: '0',
    });
    const legacyDraftMethod = await pool.query(
      `select charge_mode, charge_poisha::text as charge_poisha, charges_borne_by
       from method_rates where rate_profile_id = $1`,
      [legacyDraftId],
    );
    expect(legacyDraftMethod.rows[0]).toEqual({
      charge_mode: 'percent',
      charge_poisha: '0',
      charges_borne_by: 'business',
    });

    await pool.query('delete from rate_profiles where id = $1', [legacyDraftId]);
  });

  it('rejects mutually exclusive modal values with CHECK constraints on all three tables', async () => {
    await pool.query(
      `insert into rate_profiles (center_id, id, version, status, effective_from, vat_mode, vat_bp,
         commission_base, commission_bp, charges_borne_by, created_by)
       values ($1, $2, 10, 'draft', $3::date, 'manual', 0, 'gross_minus_vat', 4200, 'business', $4)`,
      [C_MAIN, P_CHECK, today, OWNER_MAIN],
    );

    // rate_profiles
    const profileInsert = (fields: string) =>
      pool.query(
        `insert into rate_profiles (center_id, id, version, status, effective_from,
           vat_mode, vat_bp, vat_poisha, commission_base, commission_bp, commission_mode,
           commission_poisha, charges_borne_by, created_by)
         values ($1, gen_random_uuid(), 11, 'draft', $2::date, ${fields})`,
        [C_MAIN, today, OWNER_MAIN],
      );
    await expect(
      profileInsert(`'manual', 0, 0, 'gross_minus_vat', 100, 'fixed', 0, 'business', $3`),
    ).rejects.toThrow(/chk_rate_profiles_commission_mode_exclusive/);
    await expect(
      profileInsert(`'manual', 0, 0, 'gross_minus_vat', 0, 'percent', 5, 'business', $3`),
    ).rejects.toThrow(/chk_rate_profiles_commission_mode_exclusive/);
    await expect(
      profileInsert(`'manual', 100, 0, 'gross_minus_vat', 4200, 'percent', 0, 'business', $3`),
    ).rejects.toThrow(/chk_rate_profiles_vat_mode_exclusive/);
    await expect(
      profileInsert(
        `'percent_of_gross', 100, 500, 'gross_minus_vat', 4200, 'percent', 0, 'business', $3`,
      ),
    ).rejects.toThrow(/chk_rate_profiles_vat_mode_exclusive/);

    // fee_head_rates
    const updateHead = (setSql: string) =>
      pool.query(
        `update fee_head_rates set ${setSql}
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C_MAIN, P_CHECK, H_TUITION],
      );
    await expect(
      updateHead(`commission_mode = 'fixed', commission_bp = 100, commission_poisha = 0`),
    ).rejects.toThrow(/chk_fee_head_rates_commission_mode_exclusive/);
    await expect(
      updateHead(`commission_mode = 'percent', commission_bp = 0, commission_poisha = 5`),
    ).rejects.toThrow(/chk_fee_head_rates_commission_mode_exclusive/);
    await expect(updateHead(`vat_mode = 'manual', vat_bp = 100, vat_poisha = 0`)).rejects.toThrow(
      /chk_fee_head_rates_vat_mode_exclusive/,
    );
    await expect(
      updateHead(`vat_mode = 'percent_of_gross', vat_bp = 100, vat_poisha = 500`),
    ).rejects.toThrow(/chk_fee_head_rates_vat_mode_exclusive/);

    // method_rates
    const methodInsert = (fields: string) =>
      pool.query(
        `insert into method_rates (center_id, rate_profile_id, method_id, charge_bp, charge_mode,
           charge_poisha, charges_borne_by)
         values ($1, $2, $3, ${fields})`,
        [C_MAIN, P_CHECK, M_CASH],
      );
    await expect(methodInsert(`50, 'fixed', 0, 'business'`)).rejects.toThrow(
      /chk_method_rates_charge_mode_exclusive/,
    );
    await expect(methodInsert(`0, 'percent', 50, 'business'`)).rejects.toThrow(
      /chk_method_rates_charge_mode_exclusive/,
    );

    // A valid fixed row passes the same constraint.
    await methodInsert(`0, 'fixed', 500, 'customer'`);
    const stored = await pool.query(
      `select charge_mode, charge_poisha::text as charge_poisha, charges_borne_by
       from method_rates where rate_profile_id = $1 and method_id = $2`,
      [P_CHECK, M_CASH],
    );
    expect(stored.rows[0]).toEqual({
      charge_mode: 'fixed',
      charge_poisha: '500',
      charges_borne_by: 'customer',
    });
  });

  it('drafts, publishes and clones mixed fixed and percent rates with per-method bearer', async () => {
    const methodRates = [
      {
        method_id: M_CASH,
        charge_bp: 0,
        charge_mode: 'fixed',
        charge_poisha: 500,
        charges_borne_by: 'business',
      },
      {
        method_id: M_BKASH,
        charge_bp: 0,
        charge_mode: 'fixed',
        charge_poisha: 1500,
        charges_borne_by: 'customer',
      },
      {
        method_id: M_CARD,
        charge_bp: 150,
        charge_mode: 'percent',
        charge_poisha: 0,
        charges_borne_by: 'business',
      },
    ];
    const headRates = [
      {
        fee_head_id: H_TUITION,
        amount_poisha: 100000,
        vat_mode: 'manual',
        vat_bp: 0,
        vat_poisha: 5000,
        commission_bp: 0,
        commission_mode: 'fixed',
        commission_poisha: 15000,
      },
      {
        fee_head_id: H_ADMISSION,
        amount_poisha: 50000,
        vat_mode: 'percent_of_gross',
        vat_bp: 1000,
        vat_poisha: 0,
        commission_bp: 4000,
        commission_mode: 'percent',
        commission_poisha: 0,
      },
    ];

    const draft = await pool.query<{ id: string }>(
      `select create_or_update_draft_rate_profile(
         $1::uuid, null, $2::date, 'percent_of_gross', 500, 'gross_minus_vat', 0,
         $3::jsonb, $4::uuid, $5::jsonb, $6::bigint, 'fixed', $7::bigint
       ) as id`,
      [
        C_MAIN,
        today,
        JSON.stringify(methodRates),
        OWNER_MAIN,
        JSON.stringify(headRates),
        '0',
        '20000',
      ],
    );
    const draftId = draft.rows[0]!.id;

    const profile = await pool.query(
      `select status, vat_mode, vat_bp, vat_poisha::text as vat_poisha,
              commission_base, commission_bp, commission_mode,
              commission_poisha::text as commission_poisha
       from rate_profiles where id = $1`,
      [draftId],
    );
    expect(profile.rows[0]).toEqual({
      status: 'draft',
      vat_mode: 'percent_of_gross',
      vat_bp: 500,
      vat_poisha: '0',
      commission_base: 'gross_minus_vat',
      commission_bp: 0,
      commission_mode: 'fixed',
      commission_poisha: '20000',
    });

    const methods = await pool.query(
      `select pm.code, mr.charge_mode, mr.charge_bp, mr.charge_poisha::text as charge_poisha,
              mr.charges_borne_by
       from method_rates mr
       join payment_methods pm on pm.id = mr.method_id and pm.center_id = mr.center_id
       where mr.rate_profile_id = $1
       order by pm.code`,
      [draftId],
    );
    expect(methods.rows).toEqual([
      {
        code: 'bkash',
        charge_mode: 'fixed',
        charge_bp: 0,
        charge_poisha: '1500',
        charges_borne_by: 'customer',
      },
      {
        code: 'card',
        charge_mode: 'percent',
        charge_bp: 150,
        charge_poisha: '0',
        charges_borne_by: 'business',
      },
      {
        code: 'cash',
        charge_mode: 'fixed',
        charge_bp: 0,
        charge_poisha: '500',
        charges_borne_by: 'business',
      },
    ]);

    const heads = await pool.query(
      `select fh.code, fr.vat_mode, fr.vat_bp, fr.vat_poisha::text as vat_poisha,
              fr.commission_mode, fr.commission_bp,
              fr.commission_poisha::text as commission_poisha
       from fee_head_rates fr
       join fee_heads fh on fh.id = fr.fee_head_id and fh.center_id = fr.center_id
       where fr.rate_profile_id = $1
       order by fh.code`,
      [draftId],
    );
    expect(heads.rows).toEqual([
      {
        code: 'admission',
        vat_mode: 'percent_of_gross',
        vat_bp: 1000,
        vat_poisha: '0',
        commission_mode: 'percent',
        commission_bp: 4000,
        commission_poisha: '0',
      },
      {
        code: 'tuition',
        vat_mode: 'manual',
        vat_bp: 0,
        vat_poisha: '5000',
        commission_mode: 'fixed',
        commission_bp: 0,
        commission_poisha: '15000',
      },
    ]);

    await pool.query('select publish_rate_profile($1::uuid, $2::uuid, $3::uuid)', [
      C_MAIN,
      draftId,
      OWNER_MAIN,
    ]);
    const published = await pool.query(
      `select status, version, vat_mode, vat_bp, commission_mode, commission_poisha::text as commission_poisha
       from rate_profiles where id = $1`,
      [draftId],
    );
    expect(published.rows[0]).toEqual({
      status: 'published',
      version: 2,
      vat_mode: 'percent_of_gross',
      vat_bp: 500,
      commission_mode: 'fixed',
      commission_poisha: '20000',
    });

    const cloned = await pool.query<{ id: string }>(
      'select rpc_clone_center_rates($1::uuid, $2::uuid, $3::uuid) as id',
      [SUPER, C_TARGET, C_MAIN],
    );
    const clonedId = cloned.rows[0]!.id;

    const clonedProfile = await pool.query(
      `select status, version, vat_mode, vat_bp, vat_poisha::text as vat_poisha,
              commission_mode, commission_bp, commission_poisha::text as commission_poisha
       from rate_profiles where id = $1`,
      [clonedId],
    );
    expect(clonedProfile.rows[0]).toEqual({
      status: 'published',
      version: 2,
      vat_mode: 'percent_of_gross',
      vat_bp: 500,
      vat_poisha: '0',
      commission_mode: 'fixed',
      commission_bp: 0,
      commission_poisha: '20000',
    });

    const clonedMethods = await pool.query(
      `select pm.code, mr.charge_mode, mr.charge_bp, mr.charge_poisha::text as charge_poisha,
              mr.charges_borne_by
       from method_rates mr
       join payment_methods pm on pm.id = mr.method_id and pm.center_id = mr.center_id
       where mr.rate_profile_id = $1
       order by pm.code`,
      [clonedId],
    );
    expect(clonedMethods.rows).toEqual(methods.rows);

    const clonedHeads = await pool.query(
      `select fh.code, fr.vat_mode, fr.vat_bp, fr.vat_poisha::text as vat_poisha,
              fr.commission_mode, fr.commission_bp,
              fr.commission_poisha::text as commission_poisha
       from fee_head_rates fr
       join fee_heads fh on fh.id = fr.fee_head_id and fh.center_id = fr.center_id
       where fr.rate_profile_id = $1
       order by fh.code`,
      [clonedId],
    );
    expect(clonedHeads.rows).toEqual(heads.rows);
  });

  it('push accepts fixed commission and fixed charge for both bearers and rejects mismatched arithmetic', async () => {
    const snapshotFor = (method: 'bkash' | 'card') => {
      const business = method === 'bkash';
      return {
        version: 1,
        engineVersion: 1,
        rateProfileId: P_RUN,
        vat: { mode: 'manual', bp: 0 },
        commission: { mode: 'fixed', bp: 0, fixedPoisha: '20000', base: 'gross_minus_vat' },
        chargeBp: 0,
        chargeMode: 'fixed',
        chargeFixedPoisha: business ? '1500' : '2500',
        chargesBorneBy: business ? 'business' : 'customer',
        rounding: 'half_up',
      };
    };

    const opFor = (payload: Record<string, unknown>) => ({
      opId: crypto.randomUUID(),
      type: 'create_entry',
      clientCreatedAt: new Date().toISOString(),
      maxKnownRateVersion: 1,
      payload,
    });

    const push = async (ops: unknown[]) => {
      const res = await pool.query<{
        res: { results: Array<{ status: string; reason?: string }> };
      }>('select rpc_push_sync_op($1::uuid, $2::text, $3::uuid, $4::user_role, $5::jsonb) as res', [
        C_RUN,
        DEVICE_RUN,
        OWNER_RUN,
        'owner',
        JSON.stringify(ops),
      ]);
      return res.rows[0]!.res.results;
    };

    // Fixed commission 20000 + fixed business-borne charge 1500.
    const businessEntryId = crypto.randomUUID();
    const businessResult = await push([
      opFor({
        id: businessEntryId,
        entryDate: today,
        customerName: 'Fixed Business',
        methodId: MR_BKASH,
        grossPoisha: '100000',
        vatPoisha: '0',
        vatInputPoisha: '0',
        commissionPoisha: '20000',
        chargePoisha: '1500',
        businessChargePoisha: '1500',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '78500',
        netPoisha: '78500',
        rateProfileId: P_RUN,
        snapshot: snapshotFor('bkash'),
        txnRef: 'FIX-TXN-1',
      }),
    ]);
    expect(businessResult[0]).toMatchObject({ status: 'ok' });

    const businessRow = await pool.query(
      `select commission_poisha::text as commission_poisha, charge_poisha::text as charge_poisha,
              business_charge_poisha::text as business_charge_poisha,
              customer_charge_poisha::text as customer_charge_poisha,
              net_poisha::text as net_poisha
       from entries where id = $1`,
      [businessEntryId],
    );
    expect(businessRow.rows[0]).toEqual({
      commission_poisha: '20000',
      charge_poisha: '1500',
      business_charge_poisha: '1500',
      customer_charge_poisha: '0',
      net_poisha: '78500',
    });

    // Fixed commission 20000 + fixed customer-borne charge 2500.
    const customerEntryId = crypto.randomUUID();
    const customerResult = await push([
      opFor({
        id: customerEntryId,
        entryDate: today,
        customerName: 'Fixed Customer',
        methodId: MR_CARD,
        grossPoisha: '100000',
        vatPoisha: '0',
        vatInputPoisha: '0',
        commissionPoisha: '20000',
        chargePoisha: '2500',
        businessChargePoisha: '0',
        customerChargePoisha: '2500',
        netAfterDeductionsPoisha: '80000',
        netPoisha: '80000',
        rateProfileId: P_RUN,
        snapshot: snapshotFor('card'),
        txnRef: 'FIX-TXN-2',
      }),
    ]);
    expect(customerResult[0]).toMatchObject({ status: 'ok' });

    const customerRow = await pool.query(
      `select charge_poisha::text as charge_poisha,
              business_charge_poisha::text as business_charge_poisha,
              customer_charge_poisha::text as customer_charge_poisha
       from entries where id = $1`,
      [customerEntryId],
    );
    expect(customerRow.rows[0]).toEqual({
      charge_poisha: '2500',
      business_charge_poisha: '0',
      customer_charge_poisha: '2500',
    });

    // Wrong fixed commission amount: arithmetic backstop rejects.
    const badCommission = await push([
      opFor({
        id: crypto.randomUUID(),
        entryDate: today,
        customerName: 'Bad Commission',
        methodId: MR_BKASH,
        grossPoisha: '100000',
        vatPoisha: '0',
        vatInputPoisha: '0',
        commissionPoisha: '21000',
        chargePoisha: '1500',
        businessChargePoisha: '1500',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '77500',
        rateProfileId: P_RUN,
        snapshot: snapshotFor('bkash'),
        txnRef: 'FIX-TXN-3',
      }),
    ]);
    expect(badCommission[0]).toMatchObject({ status: 'rejected', reason: 'calc_mismatch' });

    // Wrong fixed charge amount: arithmetic backstop rejects.
    const badCharge = await push([
      opFor({
        id: crypto.randomUUID(),
        entryDate: today,
        customerName: 'Bad Charge',
        methodId: MR_BKASH,
        grossPoisha: '100000',
        vatPoisha: '0',
        vatInputPoisha: '0',
        commissionPoisha: '20000',
        chargePoisha: '1000',
        businessChargePoisha: '1000',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '79000',
        rateProfileId: P_RUN,
        snapshot: snapshotFor('bkash'),
        txnRef: 'FIX-TXN-4',
      }),
    ]);
    expect(badCharge[0]).toMatchObject({ status: 'rejected', reason: 'calc_mismatch' });

    // Forged fixed charge in the snapshot: integrity check rejects before arithmetic.
    const forgedSnapshot = { ...snapshotFor('bkash'), chargeFixedPoisha: '1000' };
    const forged = await push([
      opFor({
        id: crypto.randomUUID(),
        entryDate: today,
        customerName: 'Forged Fixed Charge',
        methodId: MR_BKASH,
        grossPoisha: '100000',
        vatPoisha: '0',
        vatInputPoisha: '0',
        commissionPoisha: '20000',
        chargePoisha: '1500',
        businessChargePoisha: '1500',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '78500',
        rateProfileId: P_RUN,
        snapshot: forgedSnapshot,
        txnRef: 'FIX-TXN-5',
      }),
    ]);
    expect(forged[0]).toMatchObject({ status: 'rejected', reason: 'invalid_snapshot_rules' });
  });

  it('computes an exact fixed expense charge on create and supersede', async () => {
    const head = await pool.query<{ id: string }>(
      "select id from expense_heads where center_id = $1 and code = 'rent'",
      [C_RUN],
    );
    const headId = head.rows[0]!.id;
    const originalId = crypto.randomUUID();

    const created = await pool.query<{
      out: {
        duplicate: boolean;
        expense: {
          amount_poisha: string;
          charge_bp: number;
          charge_poisha: string;
          total_outflow_poisha: string;
          status: string;
        };
      };
    }>(
      `select rpc_create_expense(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date,
         $6::bigint, $7::bigint, $8::uuid, $9::text, $10::text
       ) as out`,
      [
        C_RUN,
        OWNER_RUN,
        originalId,
        headId,
        today,
        '50000',
        '0',
        MR_BKASH,
        'Fixed charge rent',
        null,
      ],
    );
    expect(created.rows[0]!.out.expense).toMatchObject({
      amount_poisha: '50000',
      charge_bp: 0,
      charge_poisha: '1500',
      total_outflow_poisha: '51500',
      status: 'active',
    });

    const replacementId = crypto.randomUUID();
    const superseded = await pool.query<{
      out: {
        original: { status: string };
        replacement: {
          amount_poisha: string;
          charge_bp: number;
          charge_poisha: string;
          total_outflow_poisha: string;
          status: string;
        };
      };
    }>(
      `select rpc_supersede_expense(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
         $6::date, $7::bigint, $8::bigint, $9::uuid, $10::text, $11::text
       ) as out`,
      [
        C_RUN,
        OWNER_RUN,
        originalId,
        replacementId,
        headId,
        today,
        '30000',
        '0',
        MR_CARD,
        'Corrected fixed charge rent',
        null,
      ],
    );
    expect(superseded.rows[0]!.out.original.status).toBe('superseded');
    expect(superseded.rows[0]!.out.replacement).toMatchObject({
      amount_poisha: '30000',
      charge_bp: 0,
      charge_poisha: '2500',
      total_outflow_poisha: '32500',
      status: 'active',
    });
  });
});
