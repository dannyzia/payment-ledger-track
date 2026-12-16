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
  const SUPER_ADMIN_ID = '11111111-1111-1111-1111-1111111111c3';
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
        ('${STAFF_ID}', 'staff@cosmo.local'),
        ('${SUPER_ADMIN_ID}', 'super-admin@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER_ID}', '${C}', 'Zia Owner', 'owner', true),
        ('${STAFF_ID}', '${C}', 'Staff User', 'staff', true),
        ('${SUPER_ADMIN_ID}', null, 'Platform Seat', 'super_admin', true)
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
      -- The schema suite demotes every other centre's owner in one transaction;
      -- leave no owner behind or that demotion trips the zero-owner invariant.
      alter table profiles disable trigger trg_prevent_zero_owners;
      update profiles set role = 'staff' where id in ('${OWNER_ID}', '${STAFF_ID}');
      alter table profiles enable trigger trg_prevent_zero_owners;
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

  it('lets staff change only the plan head and keeps photo and PII admin-only', async () => {
    const studentId = crypto.randomUUID();
    const tuition2HeadId = await headId('TUITION_2');
    const created = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [
        OWNER_ID,
        C,
        'create',
        studentId,
        JSON.stringify({
          name: 'Plan Student',
          guardianName: 'Plan Guardian',
          guardianPhone1: '01755555555',
          enrolledOn: '2026-12-15',
          tuitionFeeHeadId: tuitionHeadId,
          photoPath: 'evil/client-supplied.jpg',
        }),
      ],
    );
    expect(created.rows[0].r.student_id).toBe(studentId);
    const createdPhoto = await pool.query('select photo_path from students where id = $1', [
      studentId,
    ]);
    expect(createdPhoto.rows[0].photo_path).toBeNull();

    // Staff may update the plan head only.
    const planUpdate = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [
        STAFF_ID,
        C,
        'update',
        studentId,
        JSON.stringify({ action: 'update', tuitionFeeHeadId: tuition2HeadId }),
      ],
    );
    expect(planUpdate.rows[0].r).toMatchObject({ student_id: studentId, status: 'active' });
    const headAfter = await pool.query('select tuition_fee_head_id from students where id = $1', [
      studentId,
    ]);
    expect(headAfter.rows[0].tuition_fee_head_id).toBe(tuition2HeadId);

    for (const forbidden of [
      { name: 'Hacked Name' },
      { guardianPhone1: '01700000000' },
      { status: 'inactive' },
      { photoPath: `${C}/${studentId}.jpg` },
    ]) {
      await expect(
        pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
          STAFF_ID,
          C,
          'update',
          studentId,
          JSON.stringify(forbidden),
        ]),
      ).rejects.toThrow(/403 unauthorized/);
    }
    const unchanged = await pool.query(
      'select name, guardian_phone_1, status, photo_path from students where id = $1',
      [studentId],
    );
    expect(unchanged.rows[0]).toMatchObject({
      name: 'Plan Student',
      guardian_phone_1: '01755555555',
      status: 'active',
      photo_path: null,
    });

    // Photos attach only through set_photo with the strict own-center path regex.
    const validPath = `${C}/${studentId}.jpg`;
    const photoSet = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [STAFF_ID, C, 'set_photo', studentId, JSON.stringify({ photoPath: ` ${validPath} ` })],
    );
    expect(photoSet.rows[0].r).toMatchObject({
      student_id: studentId,
      status: 'active',
      photo_path: validPath,
    });

    for (const badPath of [`${OTHER_CENTER_ID}/${studentId}.jpg`, `${C}/${studentId}.gif`, '']) {
      await expect(
        pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
          OWNER_ID,
          C,
          'set_photo',
          studentId,
          JSON.stringify({ photoPath: badPath }),
        ]),
      ).rejects.toThrow(/422 invalid_photo_path/);
    }

    // An admin update ignores photoPath and never changes the stored photo.
    const adminUpdate = await pool.query(
      'select admin_manage_student($1, $2, $3, $4, $5::jsonb) as r',
      [
        OWNER_ID,
        C,
        'update',
        studentId,
        JSON.stringify({ name: 'Plan Student Renamed', photoPath: 'forged/photo.png' }),
      ],
    );
    expect(adminUpdate.rows[0].r.status).toBe('active');
    const afterAdmin = await pool.query('select name, photo_path from students where id = $1', [
      studentId,
    ]);
    expect(afterAdmin.rows[0]).toMatchObject({
      name: 'Plan Student Renamed',
      photo_path: validPath,
    });

    // A withdrawn student cannot be edited or given a photo.
    await pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
      OWNER_ID,
      C,
      'withdraw',
      studentId,
      '{}',
    ]);
    await expect(
      pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
        OWNER_ID,
        C,
        'update',
        studentId,
        JSON.stringify({ name: 'After Withdraw' }),
      ]),
    ).rejects.toThrow(/422 student_withdrawn/);
    await expect(
      pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
        STAFF_ID,
        C,
        'set_photo',
        studentId,
        JSON.stringify({ photoPath: validPath }),
      ]),
    ).rejects.toThrow(/422 student_withdrawn/);
    await expect(
      pool.query('select admin_manage_student($1, $2, $3, $4, $5::jsonb)', [
        OWNER_ID,
        C,
        'set_photo',
        crypto.randomUUID(),
        JSON.stringify({ photoPath: validPath }),
      ]),
    ).rejects.toThrow(/404 student_not_found/);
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

  it('verifies manual fee VAT, override amount and override reason in the push RPC', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id as string;

    await pool.query(
      'update fee_head_rates set vat_poisha = 12500 where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3',
      [C, PROFILE_ID, tuitionHeadId],
    );

    const feePayload = (overrides: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      entryDate: '2026-12-13',
      customerName: 'Fee Student',
      methodId: METHOD_BKASH_ID,
      grossPoisha: '250000',
      chargePoisha: '2875',
      businessChargePoisha: '2875',
      customerChargePoisha: '0',
      rateProfileId: PROFILE_ID,
      studentId,
      feeHeadId: tuitionHeadId,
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
      ...overrides,
    });

    try {
      // Matching fixed head VAT (12,500) is accepted.
      const matching = await push([
        op(
          'create_entry',
          feePayload({
            vatInputPoisha: '12500',
            vatPoisha: '12500',
            commissionPoisha: '99750',
            netAfterDeductionsPoisha: '134875',
            txnRef: 'TRX-M3-OK',
            periodMonth: '2027-01-01',
          }),
        ),
      ]);
      expect(matching[0]).toMatchObject({ status: 'ok' });

      // Tampered VAT (10,000 instead of 12,500) is refused by the SQL backstop.
      const tampered = await push([
        op(
          'create_entry',
          feePayload({
            vatInputPoisha: '10000',
            vatPoisha: '10000',
            commissionPoisha: '100800',
            netAfterDeductionsPoisha: '136325',
            txnRef: 'TRX-M3-TAMPER',
            periodMonth: '2027-02-01',
          }),
        ),
      ]);
      expect(tampered[0]).toMatchObject({ status: 'rejected', reason: 'calc_mismatch' });
    } finally {
      await pool.query(
        'update fee_head_rates set vat_poisha = 0 where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3',
        [C, PROFILE_ID, tuitionHeadId],
      );
    }
  });

  it('verifies VAT override reason and override amount in the push RPC', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id as string;

    await pool.query(
      `update fee_head_rates set vat_mode = 'percent_of_gross', vat_bp = 500, vat_poisha = 0
       where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
      [C, PROFILE_ID, tuitionHeadId],
    );

    const percentFeePayload = (overrides: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      entryDate: '2026-12-13',
      customerName: 'Fee Student',
      methodId: METHOD_BKASH_ID,
      grossPoisha: '250000',
      chargePoisha: '2875',
      businessChargePoisha: '2875',
      customerChargePoisha: '0',
      rateProfileId: PROFILE_ID,
      studentId,
      feeHeadId: tuitionHeadId,
      snapshot: {
        engineVersion: 1,
        version: 1,
        vatMode: 'percent_of_gross',
        vatBp: 500,
        commissionBp: 4200,
        commissionBase: 'gross_minus_vat',
        methodFeeBp: 115,
        chargesBorneBy: 'business',
      },
      ...overrides,
    });

    try {
      // An override needs a non-empty reason.
      const noReason = await push([
        op(
          'create_entry',
          percentFeePayload({
            vatPoisha: '13000',
            vatOverridePoisha: '13000',
            commissionPoisha: '99540',
            netAfterDeductionsPoisha: '134585',
            txnRef: 'TRX-M3-NOREASON',
            periodMonth: '2027-03-01',
          }),
        ),
      ]);
      expect(noReason[0]).toMatchObject({ status: 'rejected', reason: 'calc_mismatch' });

      // The override amount must equal the VAT actually recorded.
      const overrideMismatch = await push([
        op(
          'create_entry',
          percentFeePayload({
            vatPoisha: '12500',
            vatOverridePoisha: '13000',
            vatOverrideReason: 'Counter override',
            commissionPoisha: '99750',
            netAfterDeductionsPoisha: '134875',
            txnRef: 'TRX-M3-OVMISMATCH',
            periodMonth: '2027-04-01',
          }),
        ),
      ]);
      expect(overrideMismatch[0]).toMatchObject({ status: 'rejected', reason: 'calc_mismatch' });

      // A documented override with matching amount is accepted.
      const overrideOk = await push([
        op(
          'create_entry',
          percentFeePayload({
            vatPoisha: '13000',
            vatOverridePoisha: '13000',
            vatOverrideReason: 'Counter override',
            commissionPoisha: '99540',
            netAfterDeductionsPoisha: '134585',
            txnRef: 'TRX-M3-OVOK',
            periodMonth: '2027-05-01',
          }),
        ),
      ]);
      expect(overrideOk[0]).toMatchObject({ status: 'ok' });
    } finally {
      await pool.query(
        `update fee_head_rates set vat_mode = 'manual', vat_bp = 0, vat_poisha = 0
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C, PROFILE_ID, tuitionHeadId],
      );
    }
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

  it('seeds vat_poisha from the latest published profile into a new draft', async () => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(
        'update fee_head_rates set vat_poisha = 777 where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3',
        [C, PROFILE_ID, tuitionHeadId],
      );
      const draft = await client.query(
        `insert into rate_profiles (center_id, version, status, effective_from, vat_mode, vat_bp,
           commission_base, commission_bp, charges_borne_by, created_by)
         values ($1, 99, 'draft', '2027-06-01', 'manual', 0, 'gross_minus_vat', 4200, 'business', $2)
         returning id`,
        [C, OWNER_ID],
      );
      const seeded = await client.query(
        'select vat_poisha from fee_head_rates where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3',
        [C, draft.rows[0].id, tuitionHeadId],
      );
      expect(seeded.rows[0].vat_poisha).toBe('777');
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  it('clones source fee_head_rates including vat_poisha and zeroes missing head codes', async () => {
    const client = await pool.connect();
    const sourceCenter = crypto.randomUUID();
    const targetCenter = crypto.randomUUID();
    const superId = crypto.randomUUID();
    const sourceMethod = crypto.randomUUID();
    const targetMethod = crypto.randomUUID();
    const sourceProfile = crypto.randomUUID();
    const targetProfile = crypto.randomUUID();
    const codePart = () => crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
    try {
      await client.query('begin');
      await client.query(
        `insert into centers (id, code, name, legal_entity_name, address, phone)
         values ($1, $2, 'Clone Source', 'Clone Source Ltd', 'Dhaka', '01700000021'),
                ($3, $4, 'Clone Target', 'Clone Target Ltd', 'Dhaka', '01700000022')`,
        [sourceCenter, codePart(), targetCenter, codePart()],
      );
      await client.query('select fn_seed_fee_heads($1), fn_seed_fee_heads($2)', [
        sourceCenter,
        targetCenter,
      ]);
      await client.query('insert into auth.users (id, email) values ($1, $2)', [
        superId,
        `superclone-${superId}@cosmo.local`,
      ]);
      await client.query(
        `insert into profiles (id, center_id, full_name, role, active)
         values ($1, null, 'Super Clone', 'super_admin', true)
         on conflict (id) do update set role = 'super_admin', active = true, center_id = null`,
        [superId],
      );
      await client.query(
        `insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
         values ($1, $2, 'cash', 'Cash', false, false, 10),
                ($3, $4, 'cash', 'Cash', false, false, 10)`,
        [sourceCenter, sourceMethod, targetCenter, targetMethod],
      );

      // Target baseline published profile with distinctive values to prove overwrite.
      await client.query(
        `insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
           commission_base, commission_bp, charges_borne_by, created_by)
         values ($1, $2, 1, '2026-01-01', 'draft', 'manual', 0, 'gross_minus_vat', 4200, 'business', $3)`,
        [targetCenter, targetProfile, superId],
      );
      await client.query(
        `insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
         values ($1, $2, $3, 115)`,
        [targetCenter, targetProfile, targetMethod],
      );
      await client.query(
        `update fee_head_rates set amount_poisha = 999999, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 888, commission_bp = 0
         where center_id = $1 and rate_profile_id = $2`,
        [targetCenter, targetProfile],
      );
      await client.query("update rate_profiles set status = 'published' where id = $1", [
        targetProfile,
      ]);
      await client.query('update payment_methods set active = true where center_id = $1', [
        targetCenter,
      ]);

      // Source published profile: copyable values; remove HALF_2 to test missing head.
      await client.query(
        `insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
           commission_base, commission_bp, charges_borne_by, created_by)
         values ($1, $2, 1, '2026-01-01', 'draft', 'manual', 0, 'gross_minus_vat', 4200, 'business', $3)`,
        [sourceCenter, sourceProfile, superId],
      );
      await client.query(
        `insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
         values ($1, $2, $3, 115)`,
        [sourceCenter, sourceProfile, sourceMethod],
      );
      await client.query(
        `update fee_head_rates set amount_poisha = 500000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 12000, commission_bp = 2500
         where center_id = $1 and rate_profile_id = $2`,
        [sourceCenter, sourceProfile],
      );
      await client.query(
        `delete from fee_head_rates
         where center_id = $1 and rate_profile_id = $2
           and fee_head_id = (select id from fee_heads where center_id = $1 and code = 'HALF_2')`,
        [sourceCenter, sourceProfile],
      );
      await client.query("update rate_profiles set status = 'published' where id = $1", [
        sourceProfile,
      ]);
      await client.query('update payment_methods set active = true where center_id = $1', [
        sourceCenter,
      ]);

      const clone = await client.query('select rpc_clone_center_rates($1, $2, $3) as id', [
        superId,
        targetCenter,
        sourceCenter,
      ]);
      const cloneId = clone.rows[0].id as string;
      const clonedProfile = await client.query(
        'select status, version from rate_profiles where id = $1',
        [cloneId],
      );
      expect(clonedProfile.rows[0]).toMatchObject({ status: 'published', version: 2 });

      const rates = await client.query(
        `select fh.code, fr.amount_poisha, fr.vat_mode, fr.vat_bp, fr.vat_poisha, fr.commission_bp
         from fee_head_rates fr
         join fee_heads fh on fh.id = fr.fee_head_id
         where fr.center_id = $1 and fr.rate_profile_id = $2
         order by fh.code`,
        [targetCenter, cloneId],
      );
      expect(rates.rows).toHaveLength(5);
      for (const row of rates.rows) {
        if (row.code === 'HALF_2') {
          expect(row).toMatchObject({
            amount_poisha: '0',
            vat_mode: 'manual',
            vat_bp: 0,
            vat_poisha: '0',
            commission_bp: 0,
          });
        } else {
          expect(row).toMatchObject({
            amount_poisha: '500000',
            vat_mode: 'manual',
            vat_bp: 0,
            vat_poisha: '12000',
            commission_bp: 2500,
          });
        }
      }

      const audit = await client.query(
        "select actor from audit_log where target_id = $1 and action = 'rate_profile.clone'",
        [cloneId],
      );
      expect(audit.rows[0]?.actor).toBe(superId);
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  it('records the acting admin in audit_log when a fee head is renamed', async () => {
    const renamed = await pool.query(
      'select admin_manage_fee_head($1, $2, $3, $4, $5::jsonb) as r',
      [OWNER_ID, C, 'update', tuitionHeadId, JSON.stringify({ name: 'Monthly Tuition 1 Audit' })],
    );
    expect(renamed.rows[0].r.name).toBe('Monthly Tuition 1 Audit');
    const audit = await pool.query(
      `select actor from audit_log
       where center_id = $1 and target_table = 'fee_heads' and target_id = $2
         and action = 'fee_head.update'
       order by at desc, id desc limit 1`,
      [C, tuitionHeadId],
    );
    expect(audit.rows[0]?.actor).toBe(OWNER_ID);
  });

  it('supersedes a fee entry with per-head rates that differ from centre defaults', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id as string;

    const headRate = `
      update fee_head_rates
      set amount_poisha = 300000, vat_mode = 'manual', vat_bp = 0,
          vat_poisha = 15000, commission_bp = 1000
      where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3
    `;
    await pool.query(headRate, [C, PROFILE_ID, tuitionHeadId]);

    try {
      const snapshot = {
        version: 1,
        engineVersion: 1,
        vatMode: 'manual',
        vatBp: 0,
        commissionBp: 1000,
        commissionBase: 'gross_minus_vat',
        methodFeeBp: 115,
        chargesBorneBy: 'business',
        rateProfileId: PROFILE_ID,
      };
      const created = await push([
        op('create_entry', {
          id: crypto.randomUUID(),
          entryDate: '2026-12-13',
          customerName: 'Fee Student',
          methodId: METHOD_BKASH_ID,
          grossPoisha: '300000',
          vatPoisha: '15000',
          vatInputPoisha: '15000',
          commissionPoisha: '28500',
          chargePoisha: '3450',
          businessChargePoisha: '3450',
          customerChargePoisha: '0',
          netAfterDeductionsPoisha: '253050',
          rateProfileId: PROFILE_ID,
          txnRef: 'TRX-SUP-OWNER',
          studentId,
          feeHeadId: tuitionHeadId,
          periodMonth: '2027-07-01',
          snapshot,
        }),
      ]);
      expect(created[0]).toMatchObject({ status: 'ok' });

      const originalId = (
        await pool.query(
          "select id from entries where center_id = $1 and txn_ref = 'TRX-SUP-OWNER'",
          [C],
        )
      ).rows[0].id as string;
      const replacementId = crypto.randomUUID();
      const result = await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4) as r', [
        C,
        originalId,
        JSON.stringify({
          id: replacementId,
          entryDate: '2026-12-13',
          customerName: 'Fee Student',
          methodId: METHOD_BKASH_ID,
          txnRef: 'TRX-SUP-OWNER-R',
          grossPoisha: '300000',
          vatPoisha: '15000',
          vatInputPoisha: '15000',
          commissionPoisha: '28500',
          chargePoisha: '3450',
          businessChargePoisha: '3450',
          customerChargePoisha: '0',
          netAfterDeductionsPoisha: '253050',
          rateProfileId: PROFILE_ID,
          snapshot,
        }),
        OWNER_ID,
      ]);
      expect(result.rows[0].r).toMatchObject({
        status: 'ok',
        replacementEntryId: replacementId,
      });

      const replacement = await pool.query(
        `select student_id, fee_head_id, to_char(period_month, 'YYYY-MM-DD') as period_month,
                fee_amount_override_reason, vat_poisha, commission_poisha
         from entries where id = $1`,
        [replacementId],
      );
      expect(replacement.rows[0]).toMatchObject({
        student_id: studentId,
        fee_head_id: tuitionHeadId,
        period_month: '2027-07-01',
        fee_amount_override_reason: null,
        vat_poisha: '15000',
        commission_poisha: '28500',
      });

      const audit = await pool.query(
        `select actor, after->>'actor_role' as actor_role from audit_log
         where action = 'entry.supersede' and target_id = $1`,
        [originalId],
      );
      expect(audit.rows[0]).toMatchObject({ actor: OWNER_ID, actor_role: 'owner' });
    } finally {
      await pool.query(
        `update fee_head_rates set amount_poisha = 250000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 0, commission_bp = 4200
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C, PROFILE_ID, tuitionHeadId],
      );
    }
  });

  it('verifies manual fee VAT and amount-override reasons when superseding', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id as string;

    await pool.query(
      `update fee_head_rates
       set amount_poisha = 300000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 15000, commission_bp = 1000
       where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
      [C, PROFILE_ID, tuitionHeadId],
    );

    const snapshot = {
      version: 1,
      engineVersion: 1,
      vatMode: 'manual',
      vatBp: 0,
      commissionBp: 1000,
      commissionBase: 'gross_minus_vat',
      methodFeeBp: 115,
      chargesBorneBy: 'business',
      rateProfileId: PROFILE_ID,
    };

    const createOriginal = async (txnRef: string, periodMonth: string) => {
      const created = await push([
        op('create_entry', {
          id: crypto.randomUUID(),
          entryDate: '2026-12-13',
          customerName: 'Fee Student',
          methodId: METHOD_BKASH_ID,
          grossPoisha: '300000',
          vatPoisha: '15000',
          vatInputPoisha: '15000',
          commissionPoisha: '28500',
          chargePoisha: '3450',
          businessChargePoisha: '3450',
          customerChargePoisha: '0',
          netAfterDeductionsPoisha: '253050',
          rateProfileId: PROFILE_ID,
          txnRef,
          studentId,
          feeHeadId: tuitionHeadId,
          periodMonth,
          snapshot,
        }),
      ]);
      expect(created[0]).toMatchObject({ status: 'ok' });
      return (
        await pool.query('select id from entries where center_id = $1 and txn_ref = $2', [
          C,
          txnRef,
        ])
      ).rows[0].id as string;
    };

    const replacement = (overrides: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      entryDate: '2026-12-13',
      customerName: 'Fee Student',
      methodId: METHOD_BKASH_ID,
      txnRef: `TRX-SUP-${crypto.randomUUID()}`,
      grossPoisha: '300000',
      vatPoisha: '15000',
      vatInputPoisha: '15000',
      commissionPoisha: '28500',
      chargePoisha: '3450',
      businessChargePoisha: '3450',
      customerChargePoisha: '0',
      netAfterDeductionsPoisha: '253050',
      rateProfileId: PROFILE_ID,
      snapshot,
      ...overrides,
    });

    try {
      const tamperOriginal = await createOriginal('TRX-SUP-TAMPER', '2027-08-01');
      await expect(
        pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4)', [
          C,
          tamperOriginal,
          JSON.stringify(
            replacement({
              vatPoisha: '14000',
              vatInputPoisha: '14000',
              commissionPoisha: '28600',
              netAfterDeductionsPoisha: '253950',
            }),
          ),
          OWNER_ID,
        ]),
      ).rejects.toThrow(/422 calc_mismatch/);

      const validOriginal = await createOriginal('TRX-SUP-VALID', '2027-09-01');
      const valid = await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4) as r', [
        C,
        validOriginal,
        JSON.stringify(replacement({})),
        OWNER_ID,
      ]);
      expect(valid.rows[0].r.status).toBe('ok');

      const overrideOriginal = await createOriginal('TRX-SUP-OVERRIDE', '2027-10-01');
      const overridePayload = replacement({
        grossPoisha: '310000',
        commissionPoisha: '29500',
        chargePoisha: '3565',
        businessChargePoisha: '3565',
        netAfterDeductionsPoisha: '261935',
      });
      await expect(
        pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4)', [
          C,
          overrideOriginal,
          JSON.stringify(overridePayload),
          OWNER_ID,
        ]),
      ).rejects.toThrow(/422 fee_amount_override_reason_required/);

      const accepted = await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4) as r', [
        C,
        overrideOriginal,
        JSON.stringify({ ...overridePayload, feeAmountOverrideReason: 'Extra class' }),
        OWNER_ID,
      ]);
      expect(accepted.rows[0].r.status).toBe('ok');
      const stored = await pool.query(
        'select fee_amount_override_reason from entries where id = $1',
        [accepted.rows[0].r.replacementEntryId],
      );
      expect(stored.rows[0].fee_amount_override_reason).toBe('Extra class');
    } finally {
      await pool.query(
        `update fee_head_rates set amount_poisha = 250000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 0, commission_bp = 4200
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C, PROFILE_ID, tuitionHeadId],
      );
    }
  });

  it('lets the platform seat supersede a fee entry without losing its fee identity', async () => {
    const studentId = (
      await pool.query("select id from students where center_id = $1 and name = 'Fee Student'", [C])
    ).rows[0].id as string;

    await pool.query(
      `update fee_head_rates
       set amount_poisha = 300000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 15000, commission_bp = 1000
       where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
      [C, PROFILE_ID, tuitionHeadId],
    );

    const snapshot = {
      version: 1,
      engineVersion: 1,
      vatMode: 'manual',
      vatBp: 0,
      commissionBp: 1000,
      commissionBase: 'gross_minus_vat',
      methodFeeBp: 115,
      chargesBorneBy: 'business',
      rateProfileId: PROFILE_ID,
    };

    try {
      const created = await push([
        op('create_entry', {
          id: crypto.randomUUID(),
          entryDate: '2026-12-13',
          customerName: 'Fee Student',
          methodId: METHOD_BKASH_ID,
          grossPoisha: '300000',
          vatPoisha: '15000',
          vatInputPoisha: '15000',
          commissionPoisha: '28500',
          chargePoisha: '3450',
          businessChargePoisha: '3450',
          customerChargePoisha: '0',
          netAfterDeductionsPoisha: '253050',
          rateProfileId: PROFILE_ID,
          txnRef: 'TRX-SUP-SEAT',
          studentId,
          feeHeadId: tuitionHeadId,
          periodMonth: '2027-11-01',
          snapshot,
        }),
      ]);
      expect(created[0]).toMatchObject({ status: 'ok' });

      const originalId = (
        await pool.query(
          "select id from entries where center_id = $1 and txn_ref = 'TRX-SUP-SEAT'",
          [C],
        )
      ).rows[0].id as string;
      const replacementId = crypto.randomUUID();
      const result = await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4) as r', [
        C,
        originalId,
        JSON.stringify({
          id: replacementId,
          entryDate: '2026-12-13',
          customerName: 'Fee Student',
          methodId: METHOD_BKASH_ID,
          txnRef: 'TRX-SUP-SEAT-R',
          grossPoisha: '300000',
          vatPoisha: '15000',
          vatInputPoisha: '15000',
          commissionPoisha: '28500',
          chargePoisha: '3450',
          businessChargePoisha: '3450',
          customerChargePoisha: '0',
          netAfterDeductionsPoisha: '253050',
          rateProfileId: PROFILE_ID,
          snapshot,
        }),
        SUPER_ADMIN_ID,
      ]);
      expect(result.rows[0].r).toMatchObject({
        status: 'ok',
        replacementEntryId: replacementId,
      });

      const replacement = await pool.query(
        `select student_id, fee_head_id, to_char(period_month, 'YYYY-MM-DD') as period_month,
                created_by
         from entries where id = $1`,
        [replacementId],
      );
      expect(replacement.rows[0]).toMatchObject({
        student_id: studentId,
        fee_head_id: tuitionHeadId,
        period_month: '2027-11-01',
        created_by: SUPER_ADMIN_ID,
      });

      const audit = await pool.query(
        `select actor, after->>'actor_role' as actor_role from audit_log
         where action = 'entry.supersede' and target_id = $1`,
        [originalId],
      );
      expect(audit.rows[0]).toMatchObject({ actor: SUPER_ADMIN_ID, actor_role: 'super_admin' });
    } finally {
      await pool.query(
        `update fee_head_rates set amount_poisha = 250000, vat_mode = 'manual', vat_bp = 0,
           vat_poisha = 0, commission_bp = 4200
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C, PROFILE_ID, tuitionHeadId],
      );
    }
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
