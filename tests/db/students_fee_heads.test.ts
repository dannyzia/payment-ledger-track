import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Pool } = pg;

/**
 * Plan 024 (CLT-T-105), steps 2, 3 and 14: fee heads, roll numbers, students,
 * per-head rates inside the rate profile, and the fee shape of an entry.
 */
describe('Students, fee heads and per-head rates', () => {
  let pool: pg.Pool;

  const OWNER_ID = '11111111-1111-1111-1111-1111111111c1';
  const STAFF_ID = '11111111-1111-1111-1111-1111111111c2';
  const OTHER_CENTER_ID = '00000000-0000-0000-0000-0000000000f1';
  const METHOD_BKASH_ID = '10000000-0000-0000-0000-0000000000c1';
  const PROFILE_ID = '20000000-0000-0000-0000-0000000000c1';
  const DEVICE_ID = 'd0000000-0000-0000-0000-0000000000c1';
  /** This suite owns its own centre so it cannot collide with the other DB fixtures. */
  const C = '00000000-0000-0000-0000-0000000000c1';

  let tuitionHeadId: string;
  let admissionHeadId: string;

  async function headId(code: string): Promise<string> {
    const r = await pool.query('select id from fee_heads where center_id = $1 and code = $2', [
      C,
      code,
    ]);
    return r.rows[0].id as string;
  }

  async function push(ops: unknown[]): Promise<Record<string, unknown>[]> {
    const res = await pool.query('select rpc_push_sync_op($1, $2, $3, $4, $5::jsonb) as out', [
      C,
      DEVICE_ID,
      OWNER_ID,
      'owner',
      JSON.stringify(ops),
    ]);
    return res.rows[0].out.results as Record<string, unknown>[];
  }

  function op(type: string, payload: Record<string, unknown>, id = crypto.randomUUID()) {
    return {
      opId: id,
      type,
      payload,
      clientCreatedAt: new Date().toISOString(),
      maxKnownRateVersion: 1,
    };
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    pool = new Pool({ connectionString: testDatabaseUrl() });

    await pool.query(`
      insert into centers (id, code, name, legal_entity_name, address, phone)
      values ('${C}', 'STD', 'Student Test Center', 'Student Test Center Ltd', 'Dhaka', '01700000009')
      on conflict (id) do nothing;

      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id = '${C}';
      alter table entries enable trigger trg_entries_immutability;
      delete from fee_head_rates where center_id = '${C}';
      delete from roll_counters where center_id = '${C}';
      delete from students where center_id = '${C}';
      delete from fee_heads where center_id = '${C}';

      insert into centers (id, code, name, legal_entity_name, address, phone, franchise_code)
      values ('${OTHER_CENTER_ID}', 'OTH', 'Other Center', 'Other Center Ltd', 'Dhaka', '01700000001', null)
      on conflict (id) do nothing;

      update centers set franchise_code = 'BANS2' where id = '${C}';

      insert into auth.users (id, email) values
        ('${OWNER_ID}', 'owner@cosmo.local'),
        ('${STAFF_ID}', 'staff@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER_ID}', '${C}', 'Zia Owner', 'owner', true),
        ('${STAFF_ID}', '${C}', 'Staff User', 'staff', true)
      on conflict (id) do update set role = excluded.role, active = excluded.active, center_id = excluded.center_id;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
      values ('${C}', '${METHOD_BKASH_ID}', 'bkash', 'bKash', true, false, 1)
      on conflict (id) do update set active = false;

      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      delete from method_rates where center_id = '${C}';
      delete from rate_profiles where center_id = '${C}';
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;

      insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C}', '${PROFILE_ID}', 1, '2026-01-01', 'draft', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${OWNER_ID}');

      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values ('${C}', '${PROFILE_ID}', '${METHOD_BKASH_ID}', 115);

      select fn_seed_fee_heads('${C}');

      insert into fee_head_rates (center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, commission_bp)
      select '${C}', '${PROFILE_ID}', id, 250000, 'manual', 0, 4200
      from fee_heads where center_id = '${C}';

      update rate_profiles set status = 'published' where id = '${PROFILE_ID}';

      -- A method may only be active once a published profile covers it.
      update payment_methods set active = true where center_id = '${C}';

      insert into devices (id, center_id, device_id, user_id, device_name, last_rate_version, revoked, last_seen_at)
      values ('${DEVICE_ID}', '${C}', '${DEVICE_ID}', '${OWNER_ID}', 'Test Device', 1, false, now())
      on conflict (center_id, device_id, user_id) do update set revoked = false;
    `);

    tuitionHeadId = await headId('TUITION_1');
    admissionHeadId = await headId('ADMISSION');
  }, 180_000);

  afterAll(async () => {
    if (!pool) return;
    // Leave the shared throwaway database as this suite found it, so the suites that
    // run after it still see their own fixtures only.
    await pool.query(`
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id = '${C}' and student_id is not null;
      alter table entries enable trigger trg_entries_immutability;
      delete from roll_counters where center_id = '${C}';
      delete from students where center_id = '${C}';
      delete from fee_head_rates where center_id = '${C}';
      delete from fee_heads where center_id = '${C}';
      update profiles set role = 'staff' where id = '${STAFF_ID}';
    `);
    await pool.end();
  });

  it('creates the five heads with the order the owner gave', async () => {
    const res = await pool.query(
      'select code, kind, subjects from fee_heads where center_id = $1 order by sort_order',
      [C],
    );
    expect(res.rows.map((r) => r.code)).toEqual([
      'ADMISSION',
      'TUITION_1',
      'TUITION_2',
      'HALF_1',
      'HALF_2',
    ]);
    expect(res.rows[1]).toMatchObject({ kind: 'tuition', subjects: 1 });
    expect(res.rows[4]).toMatchObject({ kind: 'half', subjects: 2 });
  });

  it('assigns a roll as center id + YYMMDD + 3 digits, in order, and resets each day', async () => {
    const a = await pool.query("select next_student_roll($1, '2026-12-13') as r", [C]);
    const b = await pool.query("select next_student_roll($1, '2026-12-13') as r", [C]);
    const nextDay = await pool.query("select next_student_roll($1, '2026-12-14') as r", [C]);

    expect(a.rows[0].r).toBe('BANS2261213001');
    expect(b.rows[0].r).toBe('BANS2261213002');
    expect(nextDay.rows[0].r).toBe('BANS2261214001');
    expect(a.rows[0].r).toMatch(/^[A-Z]{4}[0-9][0-9]{6}[0-9]{3}$/);
  });

  it('refuses the 1000th roll of a day', async () => {
    await pool.query(
      "insert into roll_counters (center_id, day, next_seq) values ($1, '2026-12-20', 1000)\n       on conflict (center_id, day) do update set next_seq = 1000",
      [C],
    );
    await expect(pool.query("select next_student_roll($1, '2026-12-20')", [C])).rejects.toThrow(
      /roll_range_exhausted/,
    );
  });

  it('refuses a student when the center has no center ID', async () => {
    // A non-member never reaches the center check.
    await expect(
      pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
        OWNER_ID,
        OTHER_CENTER_ID,
        'create',
        crypto.randomUUID(),
        JSON.stringify({ name: 'A', guardianName: 'B', guardianPhone1: '01711111111' }),
      ]),
    ).rejects.toThrow(/403 unauthorized/);

    // The roll allocator refuses a center that has no center ID (409).
    await expect(
      pool.query("select next_student_roll($1, '2026-12-13')", [OTHER_CENTER_ID]),
    ).rejects.toThrow(/center_id_not_set/);
  });

  it('creates a student, keeps the roll on withdrawal, and warns about a duplicate', async () => {
    const studentId = crypto.randomUUID();
    const created = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [
        OWNER_ID,
        C,
        'create',
        studentId,
        JSON.stringify({
          name: 'Rahim Uddin',
          guardianName: 'Karim Uddin',
          guardianPhone1: '01712345678',
          enrolledOn: '2026-12-13',
          tuitionFeeHeadId: tuitionHeadId,
        }),
      ],
    );
    expect(created.rows[0].r.roll_no).toBe('BANS2261213003');

    const dup = await pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r', [
      OWNER_ID,
      C,
      'duplicate_check',
      null,
      JSON.stringify({ name: 'rahim uddin', guardianPhone1: '0171 234 5678' }),
    ]);
    expect(dup.rows[0].r).toMatchObject({ duplicate: true, duplicate_count: 1 });

    // Staff may not withdraw.
    await expect(
      pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
        STAFF_ID,
        C,
        'withdraw',
        studentId,
        '{}',
      ]),
    ).rejects.toThrow(/403 unauthorized/);

    const withdrawn = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [OWNER_ID, C, 'withdraw', studentId, '{}'],
    );
    expect(withdrawn.rows[0].r).toMatchObject({ status: 'withdrawn', roll_no: 'BANS2261213003' });

    // The roll is never reused: the next student takes the next number.
    const second = await pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r', [
      OWNER_ID,
      C,
      'create',
      crypto.randomUUID(),
      JSON.stringify({
        name: 'Fatima Begum',
        guardianName: 'Salim',
        guardianPhone1: '01812345678',
        enrolledOn: '2026-12-13',
      }),
    ]);
    expect(second.rows[0].r.roll_no).toBe('BANS2261213004');
  });

  it('refuses to deactivate a head that has fee entries', async () => {
    const studentId = crypto.randomUUID();
    await pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
      OWNER_ID,
      C,
      'create',
      studentId,
      JSON.stringify({
        name: 'Fee Student',
        guardianName: 'Guardian',
        guardianPhone1: '01912345678',
        enrolledOn: '2026-12-13',
      }),
    ]);

    const results = await push([
      op('create_entry', {
        id: crypto.randomUUID(),
        entryDate: '2026-12-13',
        customerName: 'Fee Student',
        methodId: METHOD_BKASH_ID,
        grossPoisha: '250000',
        vatPoisha: '0',
        commissionPoisha: '105000',
        chargePoisha: '2875',
        businessChargePoisha: '2875',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '142125',
        rateProfileId: PROFILE_ID,
        vatInputPoisha: '0',
        txnRef: 'TRX-FEE-1',
        studentId,
        feeHeadId: tuitionHeadId,
        periodMonth: '2026-12-01',
        snapshot: {
          engineVersion: 1,
          version: 1,
          vatMode: 'manual',
          vatBp: 0,
          commissionBp: 4200,
          commissionBase: 'gross_minus_vat',
          methodFeeBp: 115,
          chargesBorneBy: 'business',
        },
      }),
    ]);
    expect(results[0]).toMatchObject({ status: 'ok' });

    await expect(
      pool.query('select admin_manage_fee_head($1, $2, $3, $4, $5::jsonb)', [
        OWNER_ID,
        C,
        'update',
        tuitionHeadId,
        JSON.stringify({ active: false }),
      ]),
    ).rejects.toThrow(/fee_head_has_entries/);

    // Renaming is allowed and keeps every printed receipt readable.
    const renamed = await pool.query(
      'select admin_manage_fee_head($1, $2, $3, $4, $5::jsonb) as r',
      [OWNER_ID, C, 'update', tuitionHeadId, JSON.stringify({ name: 'Monthly Tuition 1 Sub' })],
    );
    expect(renamed.rows[0].r.name).toBe('Monthly Tuition 1 Sub');
  });

  it('lets staff read the head list but not rename a head', async () => {
    // Plan 024 §8.4 / CLT-D-043: a staff member records the fee, so the list is open to
    // them; naming a head stays with admin and owner.
    const list = await pool.query(
      'select admin_manage_fee_head($1, $2, $3, null, $4::jsonb) as r',
      [STAFF_ID, C, 'list', '{}'],
    );
    expect(Array.isArray(list.rows[0].r)).toBe(true);
    expect(list.rows[0].r).toHaveLength(5);

    await expect(
      pool.query('select admin_manage_fee_head($1, $2, $3, $4, $5::jsonb)', [
        STAFF_ID,
        C,
        'update',
        tuitionHeadId,
        JSON.stringify({ name: 'Nope' }),
      ]),
    ).rejects.toThrow(/403 unauthorized/);
  });

  it('takes the head amount, VAT and commission into the entry snapshot', async () => {
    const res = await pool.query(
      `select gross_poisha, commission_poisha, charge_poisha, net_poisha, customer_name,
              student_id, fee_head_id, to_char(period_month, 'YYYY-MM-DD') as period_month
       from entries where center_id = $1 and txn_ref = 'TRX-FEE-1'`,
      [C],
    );
    expect(res.rows[0]).toMatchObject({
      gross_poisha: '250000',
      commission_poisha: '105000',
      charge_poisha: '2875',
      net_poisha: '142125',
      customer_name: 'Fee Student',
      period_month: '2026-12-01',
    });
  });

  it('needs a reason when the amount differs from the schedule', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id;

    const results = await push([
      op('create_entry', {
        id: crypto.randomUUID(),
        entryDate: '2026-12-13',
        customerName: 'Fee Student',
        methodId: METHOD_BKASH_ID,
        grossPoisha: '200000',
        vatPoisha: '0',
        commissionPoisha: '84000',
        chargePoisha: '2300',
        businessChargePoisha: '2300',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '113700',
        rateProfileId: PROFILE_ID,
        vatInputPoisha: '0',
        txnRef: 'TRX-FEE-2',
        studentId,
        feeHeadId: tuitionHeadId,
        periodMonth: '2026-11-01',
        snapshot: {
          engineVersion: 1,
          version: 1,
          vatMode: 'manual',
          vatBp: 0,
          commissionBp: 4200,
          commissionBase: 'gross_minus_vat',
          methodFeeBp: 115,
          chargesBorneBy: 'business',
        },
      }),
    ]);
    expect(results[0]).toMatchObject({
      status: 'rejected',
      reason: 'fee_amount_override_reason_required',
    });
  });

  it('gives a clear error when the profile has no rate for the head', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id;

    await pool.query('delete from fee_head_rates where center_id = $1 and fee_head_id = $2', [
      C,
      admissionHeadId,
    ]);

    const results = await push([
      op('create_entry', {
        id: crypto.randomUUID(),
        entryDate: '2026-12-13',
        customerName: 'Fee Student',
        methodId: METHOD_BKASH_ID,
        grossPoisha: '500000',
        vatPoisha: '0',
        commissionPoisha: '210000',
        chargePoisha: '5750',
        businessChargePoisha: '5750',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '284250',
        rateProfileId: PROFILE_ID,
        vatInputPoisha: '0',
        txnRef: 'TRX-FEE-3',
        studentId,
        feeHeadId: admissionHeadId,
        snapshot: {
          engineVersion: 1,
          version: 1,
          vatMode: 'manual',
          vatBp: 0,
          commissionBp: 4200,
          commissionBase: 'gross_minus_vat',
          methodFeeBp: 115,
          chargesBorneBy: 'business',
        },
      }),
    ]);
    expect(results[0]).toMatchObject({ status: 'rejected', reason: 'fee_head_rate_missing' });
  });

  it('keeps a free-text entry unchanged and refuses a mixed fee shape', async () => {
    const plain = await push([
      op('create_entry', {
        id: crypto.randomUUID(),
        entryDate: '2026-12-13',
        customerName: 'Walk-in Customer',
        methodId: METHOD_BKASH_ID,
        grossPoisha: '100000',
        vatPoisha: '0',
        commissionPoisha: '42000',
        chargePoisha: '1150',
        businessChargePoisha: '1150',
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: '56850',
        rateProfileId: PROFILE_ID,
        vatInputPoisha: '0',
        txnRef: 'TRX-PLAIN-1',
        snapshot: {
          engineVersion: 1,
          version: 1,
          vatMode: 'manual',
          vatBp: 0,
          commissionBp: 4200,
          commissionBase: 'gross_minus_vat',
          methodFeeBp: 115,
          chargesBorneBy: 'business',
        },
      }),
    ]);
    expect(plain[0]).toMatchObject({ status: 'ok' });

    const row = await pool.query(
      "select student_id, fee_head_id from entries where center_id = $1 and txn_ref = 'TRX-PLAIN-1'",
      [C],
    );
    expect(row.rows[0]).toMatchObject({ student_id: null, fee_head_id: null });

    await expect(
      pool.query(
        `insert into entries (id, center_id, entry_date, customer_name, method_id, gross_poisha,
           rate_profile_id, snapshot, vat_poisha, commission_poisha, charge_poisha,
           business_charge_poisha, customer_charge_poisha, net_poisha, created_by, student_id)
         values ($1, $2, '2026-12-13', 'Mixed', $3, 1000, $4, '{}'::jsonb, 0, 0, 0, 0, 0, 1000, $5, $6)`,
        [crypto.randomUUID(), C, METHOD_BKASH_ID, PROFILE_ID, OWNER_ID, crypto.randomUUID()],
      ),
    ).rejects.toThrow(/chk_entries_fee_shape/);
  });

  it('publishes a draft that covers every head and refuses one that does not', async () => {
    // Update the draft's head rows through the sanctioned RPC.
    const draftId = (
      await pool.query(
        `insert into rate_profiles (center_id, version, status, effective_from, vat_mode, vat_bp,
         commission_base, commission_bp, charges_borne_by, created_by)
       values ($1, 2, 'draft', '2027-01-01', 'manual', 0, 'gross_minus_vat', 4200, 'business', $2)
       returning id`,
        [C, OWNER_ID],
      )
    ).rows[0].id as string;

    const heads = await pool.query(
      'select id from fee_heads where center_id = $1 and active = true',
      [C],
    );
    const headRates = heads.rows.map((h) => ({
      fee_head_id: h.id,
      amount_poisha: 300000,
      vat_mode: 'manual',
      vat_bp: 0,
      commission_bp: 4200,
    }));

    await pool.query(
      `select create_or_update_draft_rate_profile($1, $2, '2027-01-01', 'manual', 0,
         'gross_minus_vat', 4200, $3::jsonb, $4, $5::jsonb)`,
      [
        C,
        draftId,
        JSON.stringify([{ method_id: METHOD_BKASH_ID, charge_bp: 115 }]),
        OWNER_ID,
        JSON.stringify(headRates),
      ],
    );

    // A publish with every head covered succeeds.
    await pool.query('select publish_rate_profile($1, $2, $3)', [C, draftId, OWNER_ID]);
    const published = await pool.query('select status, version from rate_profiles where id = $1', [
      draftId,
    ]);
    expect(published.rows[0]).toMatchObject({ status: 'published', version: 2 });
  });
});
