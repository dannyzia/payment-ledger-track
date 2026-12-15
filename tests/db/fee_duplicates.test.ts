import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Pool } = pg;

/**
 * Plan 024 §8.3, CLT-D-044: the database refuses a second admission fee and a second
 * active charge for the same student, head and period. The guard is
 * `fn_entries_fee_guard` (migration 19), with a partial unique index as the backstop.
 *
 * The suite owns its own centre, so it cannot collide with the other DB fixtures.
 */
describe('Fee duplicate guard', () => {
  let pool: pg.Pool;

  const C = '00000000-0000-0000-0000-0000000000c2';
  const OWNER_ID = '22222222-2222-2222-2222-2222222222c1';
  const METHOD_ID = '20000000-0000-0000-0000-0000000000c2';
  const PROFILE_ID = '30000000-0000-0000-0000-0000000000c2';
  const STUDENT_ID = '40000000-0000-0000-0000-0000000000c2';
  const DEVICE_A = 'e0000000-0000-0000-0000-0000000000c2';
  const DEVICE_B = 'e0000000-0000-0000-0000-0000000000c3';

  const mulBp = (amount: bigint, bp: bigint): bigint => (amount * bp + 5000n) / 10000n;

  async function push(deviceId: string, ops: unknown[]): Promise<Record<string, unknown>[]> {
    const res = await pool.query('select rpc_push_sync_op($1, $2, $3, $4, $5::jsonb) as out', [
      C,
      deviceId,
      OWNER_ID,
      'owner',
      JSON.stringify(ops),
    ]);
    return res.rows[0].out.results as Record<string, unknown>[];
  }

  async function head(code: string): Promise<{ id: string; kind: string; amount: string }> {
    const res = await pool.query(
      `select fh.id, fh.kind, fr.amount_poisha as amount
       from fee_heads fh
       join fee_head_rates fr on fr.fee_head_id = fh.id and fr.rate_profile_id = $2
       where fh.center_id = $1 and fh.code = $3`,
      [C, PROFILE_ID, code],
    );
    return res.rows[0] as { id: string; kind: string; amount: string };
  }

  async function feeOp(options: {
    headCode: string;
    periodMonth?: string | null;
    txnRef: string;
    entryDate?: string;
  }): Promise<Record<string, unknown>> {
    const h = await head(options.headCode);
    const gross = BigInt(h.amount);
    const commission = mulBp(gross, 4200n);
    const charge = mulBp(gross, 115n);
    const net = gross - commission - charge;

    return {
      opId: crypto.randomUUID(),
      type: 'create_entry',
      payload: {
        id: crypto.randomUUID(),
        entryDate: options.entryDate ?? '2026-12-14',
        customerName: 'Dup Student',
        methodId: METHOD_ID,
        grossPoisha: gross.toString(),
        vatPoisha: '0',
        commissionPoisha: commission.toString(),
        chargePoisha: charge.toString(),
        businessChargePoisha: charge.toString(),
        customerChargePoisha: '0',
        netAfterDeductionsPoisha: net.toString(),
        rateProfileId: PROFILE_ID,
        vatInputPoisha: '0',
        txnRef: options.txnRef,
        studentId: STUDENT_ID,
        feeHeadId: h.id,
        ...(options.periodMonth ? { periodMonth: options.periodMonth } : {}),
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
      },
      clientCreatedAt: new Date().toISOString(),
      maxKnownRateVersion: 1,
    };
  }

  async function entryIdFor(txnRef: string): Promise<string> {
    const res = await pool.query('select id from entries where center_id = $1 and txn_ref = $2', [
      C,
      txnRef,
    ]);
    return res.rows[0].id as string;
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    pool = new Pool({ connectionString: testDatabaseUrl() });

    await pool.query(`
      insert into centers (id, code, name, legal_entity_name, address, phone, franchise_code)
      values ('${C}', 'DUP', 'Duplicate Test Center', 'Duplicate Test Center Ltd', 'Dhaka', '01700000010', 'DUPS2')
      on conflict (id) do update set franchise_code = 'DUPS2';

      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id = '${C}';
      alter table entries enable trigger trg_entries_immutability;
      delete from fee_head_rates where center_id = '${C}';
      delete from roll_counters where center_id = '${C}';
      delete from students where center_id = '${C}';
      delete from fee_heads where center_id = '${C}';

      insert into auth.users (id, email) values
        ('${OWNER_ID}', 'dup-owner@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER_ID}', '${C}', 'Dup Owner', 'owner', true)
      on conflict (id) do update set role = excluded.role, active = excluded.active, center_id = excluded.center_id;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
      values ('${C}', '${METHOD_ID}', 'bkash', 'bKash', true, false, 1)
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
      values ('${C}', '${PROFILE_ID}', '${METHOD_ID}', 115);

      select fn_seed_fee_heads('${C}');

      insert into fee_head_rates (center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, commission_bp)
      select '${C}', '${PROFILE_ID}', id, 250000, 'manual', 0, 4200
      from fee_heads where center_id = '${C}';

      update fee_head_rates set amount_poisha = 500000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'ADMISSION');

      update fee_head_rates set amount_poisha = 110000
      where center_id = '${C}' and fee_head_id in (select id from fee_heads where center_id = '${C}' and kind = 'half');

      update rate_profiles set status = 'published' where id = '${PROFILE_ID}';
      update payment_methods set active = true where center_id = '${C}';

      insert into devices (id, center_id, device_id, user_id, device_name, last_rate_version, revoked, last_seen_at)
      values
        ('${DEVICE_A}', '${C}', '${DEVICE_A}', '${OWNER_ID}', 'Device A', 1, false, now()),
        ('${DEVICE_B}', '${C}', '${DEVICE_B}', '${OWNER_ID}', 'Device B', 1, false, now())
      on conflict (center_id, device_id, user_id) do update set revoked = false;

      insert into students (id, center_id, roll_no, name, guardian_name, guardian_phone_1, enrolled_on, created_by)
      values ('${STUDENT_ID}', '${C}', 'DUPS2261214999', 'Dup Student', 'Dup Guardian', '01711000009', '2026-12-01', '${OWNER_ID}')
      on conflict (id) do nothing;
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('takes one admission fee per student', async () => {
    const first = await push(DEVICE_A, [
      await feeOp({ headCode: 'ADMISSION', txnRef: 'DUP-ADM-1' }),
    ]);
    expect(first[0]).toMatchObject({ status: 'ok' });

    const second = await push(DEVICE_A, [
      await feeOp({ headCode: 'ADMISSION', txnRef: 'DUP-ADM-2' }),
    ]);
    expect(second[0]).toMatchObject({ status: 'rejected', reason: 'admission_already_charged' });
  });

  it('takes one monthly charge per student, head and month', async () => {
    const first = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_1', periodMonth: '2026-12-01', txnRef: 'DUP-MON-1' }),
    ]);
    expect(first[0]).toMatchObject({ status: 'ok' });

    const second = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_1', periodMonth: '2026-12-01', txnRef: 'DUP-MON-2' }),
    ]);
    expect(second[0]).toMatchObject({ status: 'rejected', reason: 'duplicate_fee_entry' });

    const nextMonth = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_1', periodMonth: '2027-01-01', txnRef: 'DUP-MON-3' }),
    ]);
    expect(nextMonth[0]).toMatchObject({ status: 'ok' });
  });

  it('treats the two halves of a month as different periods', async () => {
    const firstHalf = await push(DEVICE_A, [
      await feeOp({ headCode: 'HALF_1', periodMonth: '2026-12-01', txnRef: 'DUP-HALF-1' }),
    ]);
    expect(firstHalf[0]).toMatchObject({ status: 'ok' });

    const again = await push(DEVICE_A, [
      await feeOp({ headCode: 'HALF_1', periodMonth: '2026-12-01', txnRef: 'DUP-HALF-2' }),
    ]);
    expect(again[0]).toMatchObject({ status: 'rejected', reason: 'duplicate_fee_entry' });

    const secondHalf = await push(DEVICE_A, [
      await feeOp({ headCode: 'HALF_1', periodMonth: '2026-12-16', txnRef: 'DUP-HALF-3' }),
    ]);
    expect(secondHalf[0]).toMatchObject({ status: 'ok' });
  });

  it('refuses a duplicate from a second device', async () => {
    const first = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_2', periodMonth: '2027-02-01', txnRef: 'DUP-XDEV-1' }),
    ]);
    expect(first[0]).toMatchObject({ status: 'ok' });

    const second = await push(DEVICE_B, [
      await feeOp({ headCode: 'TUITION_2', periodMonth: '2027-02-01', txnRef: 'DUP-XDEV-2' }),
    ]);
    expect(second[0]).toMatchObject({ status: 'rejected', reason: 'duplicate_fee_entry' });
  });

  it('refuses one of two concurrent submissions', async () => {
    const [a, b] = await Promise.all([
      push(DEVICE_A, [
        await feeOp({ headCode: 'TUITION_2', periodMonth: '2027-03-01', txnRef: 'DUP-RACE-1' }),
      ]),
      push(DEVICE_B, [
        await feeOp({ headCode: 'TUITION_2', periodMonth: '2027-03-01', txnRef: 'DUP-RACE-2' }),
      ]),
    ]);

    const statuses = [a[0]!.status, b[0]!.status].sort();
    expect(statuses).toEqual(['ok', 'rejected']);
    const rejected = [a[0], b[0]].find((row) => row!.status === 'rejected');
    expect(rejected).toMatchObject({ reason: 'duplicate_fee_entry' });
  });

  it('allows a monthly charge again after the first was voided', async () => {
    const entryId = await entryIdFor('DUP-MON-1');
    const voided = await push(DEVICE_A, [
      {
        opId: crypto.randomUUID(),
        type: 'void_entry',
        payload: { entryId, reason: 'test void' },
        clientCreatedAt: new Date().toISOString(),
        maxKnownRateVersion: 1,
      },
    ]);
    expect(voided[0]).toMatchObject({ status: 'ok' });

    const again = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_1', periodMonth: '2026-12-01', txnRef: 'DUP-MON-4' }),
    ]);
    expect(again[0]).toMatchObject({ status: 'ok' });
  });

  it('keeps an admission fee one-time after a void', async () => {
    const entryId = await entryIdFor('DUP-ADM-1');
    const voided = await push(DEVICE_A, [
      {
        opId: crypto.randomUUID(),
        type: 'void_entry',
        payload: { entryId, reason: 'test void' },
        clientCreatedAt: new Date().toISOString(),
        maxKnownRateVersion: 1,
      },
    ]);
    expect(voided[0]).toMatchObject({ status: 'ok' });

    const again = await push(DEVICE_A, [
      await feeOp({ headCode: 'ADMISSION', txnRef: 'DUP-ADM-3' }),
    ]);
    expect(again[0]).toMatchObject({ status: 'rejected', reason: 'admission_already_charged' });
  });

  it('keeps the fee link through a supersede and still refuses a second charge', async () => {
    const entryId = await entryIdFor('DUP-XDEV-1');
    const original = (
      await pool.query(
        `select to_char(entry_date, 'YYYY-MM-DD') as entry_date, customer_name, sub_qty,
                sub_description, txn_ref, method_id, gross_poisha, rate_profile_id, snapshot,
                vat_poisha, commission_poisha, charge_poisha, business_charge_poisha,
                customer_charge_poisha, net_poisha, vat_input_poisha
         from entries where id = $1`,
        [entryId],
      )
    ).rows[0];

    const replacement = {
      entryDate: original.entry_date,
      customerName: original.customer_name,
      subQty: original.sub_qty,
      subDescription: original.sub_description,
      txnRef: original.txn_ref,
      methodId: original.method_id,
      grossPoisha: original.gross_poisha,
      vatPoisha: original.vat_poisha,
      commissionPoisha: original.commission_poisha,
      chargePoisha: original.charge_poisha,
      businessChargePoisha: original.business_charge_poisha,
      customerChargePoisha: original.customer_charge_poisha,
      netAfterDeductionsPoisha: original.net_poisha,
      rateProfileId: original.rate_profile_id,
      snapshot: original.snapshot,
      vatInputPoisha: original.vat_input_poisha,
    };

    await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4)', [
      C,
      entryId,
      JSON.stringify(replacement),
      OWNER_ID,
    ]);

    const copy = await pool.query(
      `select student_id, fee_head_id, to_char(period_month, 'YYYY-MM-DD') as period_month
       from entries where center_id = $1 and supersedes_id = $2`,
      [C, entryId],
    );
    expect(copy.rows[0]).toMatchObject({
      student_id: STUDENT_ID,
      period_month: '2027-02-01',
    });

    const again = await push(DEVICE_A, [
      await feeOp({ headCode: 'TUITION_2', periodMonth: '2027-02-01', txnRef: 'DUP-XDEV-3' }),
    ]);
    expect(again[0]).toMatchObject({ status: 'rejected', reason: 'duplicate_fee_entry' });
  });

  it('returns the same roll number when a student registration is retried', async () => {
    const studentId = crypto.randomUUID();
    const studentOp = () => ({
      opId: crypto.randomUUID(),
      type: 'create_student',
      payload: {
        id: studentId,
        name: 'Retry Student',
        guardianName: 'Retry Guardian',
        guardianPhone1: '01711000011',
        enrolledOn: '2026-12-14',
      },
      clientCreatedAt: new Date().toISOString(),
      maxKnownRateVersion: 1,
    });

    const first = await push(DEVICE_A, [studentOp()]);
    expect(first[0]).toMatchObject({ status: 'ok' });

    // A retry reuses the student id, so the server answers `duplicate` with the same roll.
    const second = await push(DEVICE_A, [studentOp()]);
    expect(second[0]).toMatchObject({ status: 'duplicate', studentId });
    expect(second[0]!.roll_no).toBe(first[0]!.roll_no);

    const count = await pool.query('select count(*)::int as n from students where id = $1', [
      studentId,
    ]);
    expect(count.rows[0].n).toBe(1);
  });

  it('copies the published head rates into a draft from an old client', async () => {
    const draft = await pool.query(
      `select create_or_update_draft_rate_profile(
         $1, null, current_date + 1, 'manual', 0, 'gross_minus_vat', 4200, $2::jsonb, $3
       ) as id`,
      [C, JSON.stringify([{ method_id: METHOD_ID, charge_bp: 115 }]), OWNER_ID],
    );
    const draftId = draft.rows[0].id as string;

    const copied = await pool.query(
      `select fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp
       from fee_head_rates where rate_profile_id = $1 order by fee_head_id`,
      [draftId],
    );
    const published = await pool.query(
      `select fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp
       from fee_head_rates where rate_profile_id = $1 order by fee_head_id`,
      [PROFILE_ID],
    );

    expect(copied.rows).toHaveLength(5);
    expect(copied.rows).toEqual(published.rows);

    // The completeness gate still decides: the copied rows cover every active head.
    await expect(
      pool.query('select publish_rate_profile($1, $2, $3)', [C, draftId, OWNER_ID]),
    ).resolves.toBeDefined();
  });

  it('still accepts explicit head rates from a new client', async () => {
    const tuition = await head('TUITION_1');
    const draft = await pool.query(
      `select create_or_update_draft_rate_profile(
         $1, null, current_date + 2, 'manual', 0, 'gross_minus_vat', 4200, $2::jsonb, $3, $4::jsonb
       ) as id`,
      [
        C,
        JSON.stringify([{ method_id: METHOD_ID, charge_bp: 115 }]),
        OWNER_ID,
        JSON.stringify([
          {
            fee_head_id: tuition.id,
            amount_poisha: 260000,
            vat_mode: 'manual',
            vat_bp: 0,
            vat_poisha: 0,
            commission_bp: 4200,
          },
        ]),
      ],
    );
    const draftId = draft.rows[0].id as string;

    const stored = await pool.query(
      'select amount_poisha from fee_head_rates where rate_profile_id = $1 and fee_head_id = $2',
      [draftId, tuition.id],
    );
    expect(stored.rows[0].amount_poisha).toBe('260000');
  });
});
