import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';
import { wipeLedger } from '../../scripts/demo/reset.ts';

const { Pool } = pg;

/**
 * Plan 025 Step 1 (CLT-T-119): monthly dues, message templates, communication
 * log, due schedule settings and the entries <-> fee_dues trigger.
 * The suite owns its own centres so it cannot collide with other DB fixtures.
 */
describe('Dues, message templates and communication log', () => {
  let pool: pg.Pool;

  const C = '00000000-0000-0000-0000-0000000000d1';
  const E = '00000000-0000-0000-0000-0000000000d2';
  const A = '00000000-0000-0000-0000-0000000000d3';
  const OWNER = '33333333-3333-3333-3333-3333333333d1';
  const ADMIN = '33333333-3333-3333-3333-3333333333d2';
  const STAFF = '33333333-3333-3333-3333-3333333333d3';
  const SUPER = '33333333-3333-3333-3333-3333333333d4';
  const OWNER_E = '33333333-3333-3333-3333-3333333333e1';
  const METHOD = '44444444-4444-4444-4444-4444444444d1';
  const PROFILE = '55555555-5555-5555-5555-5555555555d1';
  const DEVICE = 'd4444444-4444-4444-4444-4444444444d1';

  const STU_A1 = '66666666-6666-6666-6666-6666666666d1';
  const STU_A2 = '66666666-6666-6666-6666-6666666666d2';
  const STU_INACTIVE = '66666666-6666-6666-6666-6666666666d3';
  const STU_WITHDRAWN = '66666666-6666-6666-6666-6666666666d4';
  const STU_NOHEAD = '66666666-6666-6666-6666-6666666666d5';
  const STU_HALFHEAD = '66666666-6666-6666-6666-6666666666d6';
  const STU_E = '66666666-6666-6666-6666-6666666666e1';

  const mulBp = (amount: bigint, bp: bigint): bigint => (amount * bp + 5000n) / 10000n;

  async function head(code: string, center = C): Promise<{ id: string; kind: string }> {
    const res = await pool.query(
      'select id, kind from fee_heads where center_id = $1 and code = $2',
      [center, code],
    );
    return res.rows[0] as { id: string; kind: string };
  }

  function entryPayload(options: {
    headCode?: string;
    headId: string;
    studentId?: string;
    periodMonth?: string | null;
    txnRef?: string;
    entryDate?: string;
    gross?: bigint;
    freeText?: boolean;
  }): Record<string, unknown> {
    const gross = options.gross ?? 0n;
    const commission = mulBp(gross, 4200n);
    const charge = mulBp(gross, 115n);
    const net = gross - commission - charge;
    return {
      id: crypto.randomUUID(),
      entryDate: options.entryDate ?? '2027-01-05',
      customerName: 'Fee Student',
      methodId: METHOD,
      grossPoisha: gross.toString(),
      vatPoisha: '0',
      vatInputPoisha: '0',
      commissionPoisha: commission.toString(),
      chargePoisha: charge.toString(),
      businessChargePoisha: charge.toString(),
      customerChargePoisha: '0',
      netAfterDeductionsPoisha: net.toString(),
      rateProfileId: PROFILE,
      ...(options.txnRef ? { txnRef: options.txnRef } : {}),
      ...(options.freeText
        ? {}
        : {
            studentId: options.studentId ?? STU_A1,
            feeHeadId: options.headId,
          }),
      ...(options.periodMonth ? { periodMonth: options.periodMonth } : {}),
      snapshot: {
        version: 1,
        engineVersion: 1,
        vatMode: 'manual',
        vatBp: 0,
        commissionBp: 4200,
        commissionBase: 'gross_minus_vat',
        methodFeeBp: 115,
        chargesBorneBy: 'business',
        rateProfileId: PROFILE,
      },
    };
  }

  function op(type: string, payload: Record<string, unknown>) {
    return {
      opId: crypto.randomUUID(),
      type,
      payload,
      clientCreatedAt: new Date().toISOString(),
      maxKnownRateVersion: 1,
    };
  }

  async function push(ops: unknown[]): Promise<Record<string, unknown>[]> {
    const res = await pool.query('select rpc_push_sync_op($1, $2, $3, $4, $5::jsonb) as out', [
      C,
      DEVICE,
      OWNER,
      'owner',
      JSON.stringify(ops),
    ]);
    return res.rows[0].out.results as Record<string, unknown>[];
  }

  async function feeOp(options: {
    headCode: string;
    studentId?: string;
    periodMonth?: string | null;
    txnRef: string;
    entryDate?: string;
  }): Promise<Record<string, unknown>> {
    const h = await head(options.headCode);
    const rate = await pool.query(
      `select amount_poisha from fee_head_rates
       where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
      [C, PROFILE, h.id],
    );
    const gross = BigInt(rate.rows[0].amount_poisha);
    return entryPayload({
      headId: h.id,
      studentId: options.studentId,
      periodMonth: options.periodMonth,
      txnRef: options.txnRef,
      entryDate: options.entryDate,
      gross,
    });
  }

  async function dueFor(studentId: string, month: string, center = C) {
    const res = await pool.query(
      `select *,
              to_char(period_month, 'YYYY-MM-DD') as period_s,
              to_char(due_date, 'YYYY-MM-DD') as due_s,
              to_char(last_payment_date, 'YYYY-MM-DD') as last_s,
              to_char(upcoming_from, 'YYYY-MM-DD') as upcoming_s
       from fee_dues where center_id = $1 and student_id = $2 and period_month = $3`,
      [center, studentId, month],
    );
    return res.rows[0];
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    pool = new Pool({ connectionString: testDatabaseUrl() });

    await pool.query(`
      grant usage on schema auth to authenticated, anon;
      create or replace function auth.jwt() returns jsonb language sql stable as $$
        select nullif(current_setting('request.jwt.claims', true), '')::jsonb
      $$;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
      $$;

      insert into centers (id, code, name, legal_entity_name, address, phone, franchise_code, status)
      values
        ('${C}', 'DUE', 'Dues Test Center', 'Dues Test Center Ltd', 'Dhaka', '01700000021', 'DUES1', 'active'),
        ('${E}', 'DUO', 'Other Dues Center', 'Other Dues Center Ltd', 'Dhaka', '01700000022', null, 'active'),
        ('${A}', 'ARC', 'Archive Test Center', 'Archive Test Center Ltd', 'Dhaka', '01700000023', null, 'active')
      on conflict (id) do update set status = 'active';

      alter table communication_log disable trigger trg_communication_log_immutable;
      delete from communication_log where center_id in ('${C}', '${E}', '${A}');
      alter table communication_log enable trigger trg_communication_log_immutable;

      delete from fee_dues where center_id in ('${C}', '${E}', '${A}');
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id in ('${C}', '${E}', '${A}');
      alter table entries enable trigger trg_entries_immutability;

      delete from message_templates where center_id in ('${C}', '${E}', '${A}');
      select fn_seed_message_templates('${C}');
      select fn_seed_message_templates('${E}');
      select fn_seed_message_templates('${A}');

      delete from roll_counters where center_id in ('${C}', '${E}', '${A}');
      delete from students where center_id in ('${C}', '${E}', '${A}');
      delete from fee_head_rates where center_id in ('${C}', '${E}', '${A}');
      delete from fee_heads where center_id in ('${C}', '${E}', '${A}');

      delete from devices where center_id = '${C}';
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id = '${C}';
      delete from rate_profiles where center_id = '${C}';
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from payment_methods where center_id = '${C}';
      delete from app_settings where center_id = '${C}';

      insert into auth.users (id, email) values
        ('${OWNER}', 'dues-owner@cosmo.local'),
        ('${ADMIN}', 'dues-admin@cosmo.local'),
        ('${STAFF}', 'dues-staff@cosmo.local'),
        ('${SUPER}', 'dues-super@cosmo.local'),
        ('${OWNER_E}', 'dues-owner-e@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER}', '${C}', 'Dues Owner', 'owner', true),
        ('${ADMIN}', '${C}', 'Dues Admin', 'admin', true),
        ('${STAFF}', '${C}', 'Dues Staff', 'staff', true),
        ('${SUPER}', null, 'Platform Seat', 'super_admin', true),
        ('${OWNER_E}', '${E}', 'Other Owner', 'owner', true)
      on conflict (id) do update set
        center_id = excluded.center_id, role = excluded.role, active = excluded.active;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
      values ('${C}', '${METHOD}', 'bkash', 'bKash', true, false, 1)
      on conflict (id) do update set active = false;

      insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C}', '${PROFILE}', 1, '2026-01-01', 'draft', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${OWNER}');

      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values ('${C}', '${PROFILE}', '${METHOD}', 115);

      select fn_seed_fee_heads('${C}');
      select fn_seed_fee_heads('${E}');

      insert into fee_head_rates (center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, commission_bp)
      select '${C}', '${PROFILE}', id, 0, 'manual', 0, 4200
      from fee_heads where center_id = '${C}';

      update fee_head_rates set amount_poisha = 250000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'TUITION_1');
      update fee_head_rates set amount_poisha = 300000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'TUITION_2');
      update fee_head_rates set amount_poisha = 150000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'HALF_1');
      update fee_head_rates set amount_poisha = 170000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'HALF_2');
      update fee_head_rates set amount_poisha = 500000
      where center_id = '${C}' and fee_head_id = (select id from fee_heads where center_id = '${C}' and code = 'ADMISSION');

      update rate_profiles set status = 'published' where id = '${PROFILE}';
      update payment_methods set active = true where center_id = '${C}';

      insert into devices (id, center_id, device_id, user_id, device_name, last_rate_version, revoked, last_seen_at)
      values ('${DEVICE}', '${C}', '${DEVICE}', '${OWNER}', 'Dues Device', 1, false, now())
      on conflict (center_id, device_id, user_id) do update set revoked = false;

      insert into app_settings (center_id, reconcile_tolerance_poisha, net_label)
      values ('${C}', 100, 'Net after deductions')
      on conflict (center_id) do update set
        fee_upcoming_notice_day = 20,
        fee_last_payment_day = 10,
        reconcile_tolerance_poisha = 100,
        net_label = 'Net after deductions';

      insert into students (id, center_id, roll_no, name, guardian_name, guardian_phone_1,
        guardian_whatsapp, guardian_email, tuition_fee_head_id, enrolled_on, status,
        withdrawn_at, created_by)
      values
        ('${STU_A1}', '${C}', 'DUES2261216001', 'Student One', 'Guardian One', '01711000101',
         '01711000101', 'a1@guardian.local',
         (select id from fee_heads where center_id = '${C}' and code = 'TUITION_1'),
         '2026-12-01', 'active', null, '${OWNER}'),
        ('${STU_A2}', '${C}', 'DUES2261216002', 'Student Two', 'Guardian Two', '01711000102',
         null, 'a2@guardian.local',
         (select id from fee_heads where center_id = '${C}' and code = 'TUITION_2'),
         '2026-12-01', 'active', null, '${OWNER}'),
        ('${STU_INACTIVE}', '${C}', 'DUES2261216003', 'Inactive Student', 'Guardian Three', '01711000103',
         null, null,
         (select id from fee_heads where center_id = '${C}' and code = 'TUITION_1'),
         '2026-12-01', 'inactive', null, '${OWNER}'),
        ('${STU_WITHDRAWN}', '${C}', 'DUES2261216004', 'Withdrawn Student', 'Guardian Four', '01711000104',
         null, null,
         (select id from fee_heads where center_id = '${C}' and code = 'TUITION_1'),
         '2026-12-01', 'withdrawn', now(), '${OWNER}'),
        ('${STU_NOHEAD}', '${C}', 'DUES2261216005', 'No Head Student', 'Guardian Five', '01711000105',
         null, null, null, '2026-12-01', 'active', null, '${OWNER}'),
        ('${STU_HALFHEAD}', '${C}', 'DUES2261216006', 'Half Head Student', 'Guardian Six', '01711000106',
         null, null,
         (select id from fee_heads where center_id = '${C}' and code = 'HALF_1'),
         '2026-12-01', 'active', null, '${OWNER}'),
        ('${STU_E}', '${E}', 'DUOE2261216001', 'Other Student', 'Other Guardian', '01711000201',
         null, null,
         (select id from fee_heads where center_id = '${E}' and code = 'TUITION_1'),
         '2026-12-01', 'active', null, '${OWNER_E}');
    `);
  }, 180_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`
      alter table communication_log disable trigger trg_communication_log_immutable;
      delete from communication_log where center_id in ('${C}', '${E}', '${A}');
      alter table communication_log enable trigger trg_communication_log_immutable;

      delete from fee_dues where center_id in ('${C}', '${E}', '${A}');
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id in ('${C}', '${E}', '${A}');
      alter table entries enable trigger trg_entries_immutability;

      delete from message_templates where center_id in ('${C}', '${E}', '${A}');
      delete from roll_counters where center_id in ('${C}', '${E}', '${A}');
      delete from students where center_id in ('${C}', '${E}', '${A}');
      delete from fee_head_rates where center_id in ('${C}', '${E}', '${A}');
      delete from fee_heads where center_id in ('${C}', '${E}', '${A}');
      delete from devices where center_id = '${C}';

      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id = '${C}';
      delete from rate_profiles where center_id = '${C}';
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from payment_methods where center_id = '${C}';
      delete from app_settings where center_id = '${C}';

      alter table profiles disable trigger trg_prevent_zero_owners;
      update profiles set role = 'staff' where id in ('${OWNER}', '${ADMIN}', '${STAFF}', '${OWNER_E}');
      alter table profiles enable trigger trg_prevent_zero_owners;
    `);
    await pool.end();
  });

  it('app_settings schedule defaults, settings RPC compatibility and archived-center guard', async () => {
    const defaults = await pool.query(
      `select fee_upcoming_notice_day, fee_last_payment_day, net_label, reconcile_tolerance_poisha
       from app_settings where center_id = $1`,
      [C],
    );
    expect(defaults.rows[0]).toMatchObject({
      fee_upcoming_notice_day: 20,
      fee_last_payment_day: 10,
      net_label: 'Net after deductions',
    });

    // Backward-compatible call with only the two original keys.
    await pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
      C,
      JSON.stringify({ net_label: 'Net after tax', reconcile_tolerance_poisha: 250 }),
      OWNER,
    ]);
    let row = await pool.query(
      `select net_label, reconcile_tolerance_poisha, fee_upcoming_notice_day, fee_last_payment_day
       from app_settings where center_id = $1`,
      [C],
    );
    expect(row.rows[0]).toMatchObject({
      net_label: 'Net after tax',
      fee_upcoming_notice_day: 20,
      fee_last_payment_day: 10,
    });
    expect(Number(row.rows[0].reconcile_tolerance_poisha)).toBe(250);

    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ fee_upcoming_notice_day: 0 }),
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_due_schedule_day/);
    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ fee_upcoming_notice_day: 29 }),
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_due_schedule_day/);
    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ fee_last_payment_day: 'abc' }),
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_due_schedule_day/);
    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ fee_last_payment_day: 0 }),
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_due_schedule_day/);
    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ unknown_key: 1 }),
        OWNER,
      ]),
    ).rejects.toThrow(/400 unknown_settings_key/);

    await pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
      C,
      JSON.stringify({ fee_upcoming_notice_day: 25, fee_last_payment_day: 5 }),
      OWNER,
    ]);
    row = await pool.query(
      `select fee_upcoming_notice_day, fee_last_payment_day from app_settings where center_id = $1`,
      [C],
    );
    expect(row.rows[0]).toMatchObject({ fee_upcoming_notice_day: 25, fee_last_payment_day: 5 });

    await pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
      C,
      JSON.stringify({ fee_upcoming_notice_day: 20, fee_last_payment_day: 10 }),
      OWNER,
    ]);

    // Archived center keeps its backfilled templates and now refuses writes.
    const archivedTemplates = await pool.query(
      'select count(*)::int as n from message_templates where center_id = $1',
      [A],
    );
    expect(archivedTemplates.rows[0].n).toBe(6);

    await pool.query(`update centers set status = 'archived' where id = $1`, [A]);
    await expect(
      pool.query(
        `insert into message_templates (center_id, channel, language, body)
         values ($1, 'sms', 'bn', 'blocked')`,
        [A],
      ),
    ).rejects.toThrow(/403 center_archived/);
    await expect(
      pool.query(`update message_templates set body = 'blocked' where center_id = $1`, [A]),
    ).rejects.toThrow(/403 center_archived/);
  });

  it('seeds EN/BN templates for existing and new centers and validates template upserts', async () => {
    const templates = await pool.query(
      'select channel, language, subject, body from message_templates where center_id = $1',
      [C],
    );
    expect(templates.rows).toHaveLength(6);
    const combos = templates.rows.map((r) => `${r.channel}:${r.language}`).sort();
    expect(combos).toEqual([
      'email:bn',
      'email:en',
      'sms:bn',
      'sms:en',
      'whatsapp:bn',
      'whatsapp:en',
    ]);
    for (const row of templates.rows) {
      expect(String(row.body)).toContain('{student}');
      expect(String(row.body)).toContain('{amount}');
      expect(String(row.body)).toContain('{center}');
      if (row.channel === 'email') {
        expect(String(row.subject ?? '').trim().length).toBeGreaterThan(0);
      }
    }

    const N = '00000000-0000-0000-0000-0000000000d4';
    await pool.query('delete from message_templates where center_id = $1', [N]);
    await pool.query('delete from centers where id = $1', [N]);
    await pool.query(
      `insert into centers (id, code, name, legal_entity_name, address, phone)
       values ('${N}', 'NEW', 'New Center', 'New Center Ltd', 'Dhaka', '01700000024')`,
    );
    const newTemplates = await pool.query(
      'select count(*)::int as n from message_templates where center_id = $1',
      [N],
    );
    expect(newTemplates.rows[0].n).toBe(6);
    // The centers AFTER INSERT triggers seed Plan 026 default rows too, so they
    // are removed before the fixture center can be deleted.
    await pool.query('delete from message_templates where center_id = $1', [N]);
    await pool.query('delete from expense_heads where center_id = $1', [N]);
    await pool.query('delete from payables where center_id = $1', [N]);
    await pool.query('delete from centers where id = $1', [N]);

    await expect(
      pool.query('select rpc_upsert_message_template($1,$2,$3,$4,$5,$6)', [
        C,
        'sms',
        'en',
        null,
        'Updated body {student}',
        STAFF,
      ]),
    ).rejects.toThrow(/403 unauthorized/);

    const updated = await pool.query(
      'select * from rpc_upsert_message_template($1,$2,$3,$4,$5,$6)',
      [C, 'sms', 'en', null, 'Updated body {student} {amount}', ADMIN],
    );
    expect(updated.rows[0]).toMatchObject({ channel: 'sms', language: 'en' });
    expect(updated.rows[0].body).toBe('Updated body {student} {amount}');

    await expect(
      pool.query('select rpc_upsert_message_template($1,$2,$3,$4,$5,$6)', [
        C,
        'email',
        'en',
        null,
        'Body',
        OWNER,
      ]),
    ).rejects.toThrow(/422 template_subject_required/);
    await expect(
      pool.query('select rpc_upsert_message_template($1,$2,$3,$4,$5,$6)', [
        C,
        'sms',
        'bn',
        null,
        '   ',
        OWNER,
      ]),
    ).rejects.toThrow(/422 template_body_required/);
    await expect(
      pool.query('select rpc_upsert_message_template($1,$2,$3,$4,$5,$6)', [
        C,
        'fax',
        'en',
        null,
        'Body',
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_channel/);
    await expect(
      pool.query('select rpc_upsert_message_template($1,$2,$3,$4,$5,$6)', [
        C,
        'sms',
        'fr',
        null,
        'Body',
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_language/);

    const audit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'message_template.upsert'`,
      [C],
    );
    expect(audit.rows[0].n).toBeGreaterThan(0);
  });

  it('generates monthly dues with lifecycle dates, skips, idempotency and suspended refusal', async () => {
    const res = await pool.query('select rpc_generate_monthly_dues($1, $2::date, $3) as out', [
      C,
      '2027-01-01',
      STAFF,
    ]);
    expect(res.rows[0].out).toMatchObject({
      createdCount: 2,
      skippedCount: 0,
      periodMonth: '2027-01',
    });

    const due1 = await dueFor(STU_A1, '2027-01-01');
    const due2 = await dueFor(STU_A2, '2027-01-01');
    expect(due1).toBeDefined();
    expect(due2).toBeDefined();
    for (const due of [due1, due2]) {
      expect(due.status).toBe('pending');
      expect(due.is_one_time_half_month).toBe(false);
      expect(due.due_s).toBe('2027-01-01');
      expect(due.last_s).toBe('2027-01-10');
      expect(due.upcoming_s).toBe('2026-12-20');
    }
    expect(String(due1.amount_poisha)).toBe('250000');
    expect(String(due2.amount_poisha)).toBe('300000');

    for (const skipped of [STU_INACTIVE, STU_WITHDRAWN, STU_NOHEAD, STU_HALFHEAD]) {
      expect(await dueFor(skipped, '2027-01-01')).toBeUndefined();
    }

    const second = await pool.query('select rpc_generate_monthly_dues($1, $2::date, $3) as out', [
      C,
      '2027-01-01',
      STAFF,
    ]);
    expect(second.rows[0].out).toMatchObject({ createdCount: 0, skippedCount: 2 });

    const count = await pool.query(
      'select count(*)::int as n from fee_dues where center_id = $1 and period_month = $2',
      [C, '2027-01-01'],
    );
    expect(count.rows[0].n).toBe(2);

    await pool.query(`update centers set status = 'suspended' where id = $1`, [C]);
    try {
      await expect(
        pool.query('select rpc_generate_monthly_dues($1, $2::date, $3)', [C, '2027-04-01', OWNER]),
      ).rejects.toThrow(/403 center_suspended/);
    } finally {
      await pool.query(`update centers set status = 'active' where id = $1`, [C]);
    }

    await expect(
      pool.query('select rpc_generate_monthly_dues($1, $2::date, $3)', [C, '2027-02-15', OWNER]),
    ).rejects.toThrow(/422 invalid_period_month/);

    const audit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'fee_dues.generate'`,
      [C],
    );
    expect(audit.rows[0].n).toBeGreaterThan(0);
  });

  it('keeps fee_dues in sync with entries: pay, early pay, void, supersede, ignore free-text/admission', async () => {
    // Pay the pending January due.
    const paid = await push([
      op(
        'create_entry',
        await feeOp({ headCode: 'TUITION_1', periodMonth: '2027-01-01', txnRef: 'DUE-PAY-1' }),
      ),
    ]);
    expect(paid[0]).toMatchObject({ status: 'ok' });

    const entry1 = await pool.query(
      `select id from entries where center_id = $1 and txn_ref = 'DUE-PAY-1'`,
      [C],
    );
    let due = await dueFor(STU_A1, '2027-01-01');
    expect(due.status).toBe('paid');
    expect(due.paid_entry_id).toBe(entry1.rows[0].id);
    expect(due.paid_at).not.toBeNull();

    // Early payment with no due yet auto-creates a paid due.
    const early = await push([
      op(
        'create_entry',
        await feeOp({
          headCode: 'TUITION_2',
          studentId: STU_A2,
          periodMonth: '2027-03-01',
          txnRef: 'DUE-EARLY-3',
          entryDate: '2027-03-02',
        }),
      ),
    ]);
    expect(early[0]).toMatchObject({ status: 'ok' });
    const earlyEntry = await pool.query(
      `select id from entries where center_id = $1 and txn_ref = 'DUE-EARLY-3'`,
      [C],
    );
    const earlyDue = await dueFor(STU_A2, '2027-03-01');
    expect(earlyDue).toBeDefined();
    expect(earlyDue.status).toBe('paid');
    expect(earlyDue.paid_entry_id).toBe(earlyEntry.rows[0].id);
    expect(earlyDue.is_one_time_half_month).toBe(false);
    expect(earlyDue.upcoming_s).toBe('2027-02-20');

    // Void reopens the due when no other active fee entry exists for that month.
    const voided = await push([
      op('void_entry', { entryId: entry1.rows[0].id, reason: 'Entered by mistake' }),
    ]);
    expect(voided[0]).toMatchObject({ status: 'ok' });
    due = await dueFor(STU_A1, '2027-01-01');
    expect(due.status).toBe('pending');
    expect(due.paid_entry_id).toBeNull();
    expect(due.paid_at).toBeNull();

    // Re-pay, then supersede: paid_entry_id transfers to the replacement.
    const repaid = await push([
      op(
        'create_entry',
        await feeOp({ headCode: 'TUITION_1', periodMonth: '2027-01-01', txnRef: 'DUE-PAY-2' }),
      ),
    ]);
    expect(repaid[0]).toMatchObject({ status: 'ok' });
    const entry2 = await pool.query(
      `select id, entry_date from entries where center_id = $1 and txn_ref = 'DUE-PAY-2'`,
      [C],
    );
    const h1 = await head('TUITION_1');
    const replacementId = crypto.randomUUID();
    const replacement = entryPayload({
      headId: h1.id,
      txnRef: 'DUE-PAY-2R',
      entryDate: '2027-01-05',
      gross: 250000n,
    });
    replacement.id = replacementId;
    const superseded = await pool.query('select rpc_supersede_entry($1, $2, $3::jsonb, $4) as r', [
      C,
      entry2.rows[0].id,
      JSON.stringify(replacement),
      OWNER,
    ]);
    expect(superseded.rows[0].r).toMatchObject({ status: 'ok', replacementEntryId: replacementId });
    due = await dueFor(STU_A1, '2027-01-01');
    expect(due.status).toBe('paid');
    expect(due.paid_entry_id).toBe(replacementId);

    // Free-text entry never touches fee_dues.
    const beforeFree = await pool.query(
      'select count(*)::int as n from fee_dues where center_id = $1',
      [C],
    );
    const free = await push([
      op(
        'create_entry',
        entryPayload({
          headId: '00000000-0000-0000-0000-000000000000',
          freeText: true,
          txnRef: 'DUE-FREE-1',
          entryDate: '2027-04-15',
          gross: 100000n,
        }),
      ),
    ]);
    expect(free[0]).toMatchObject({ status: 'ok' });
    const afterFree = await pool.query(
      'select count(*)::int as n from fee_dues where center_id = $1',
      [C],
    );
    expect(afterFree.rows[0].n).toBe(beforeFree.rows[0].n);

    // Admission entry (period_month null) never touches fee_dues.
    const beforeAdm = afterFree.rows[0].n as number;
    const admission = await push([
      op(
        'create_entry',
        await feeOp({ headCode: 'ADMISSION', studentId: STU_A2, txnRef: 'DUE-ADM-1' }),
      ),
    ]);
    expect(admission[0]).toMatchObject({ status: 'ok' });
    const afterAdm = await pool.query(
      'select count(*)::int as n from fee_dues where center_id = $1',
      [C],
    );
    expect(afterAdm.rows[0].n).toBe(beforeAdm);
    expect((await dueFor(STU_A2, '2027-01-01')).status).toBe('pending');
  });

  it('creates one-time half-month dues and keeps later generation on the regular head', async () => {
    const hHalf = await head('HALF_1');
    const hTuition2 = await head('TUITION_2');

    const half = await pool.query(
      `select r.*, to_char(r.due_date, 'YYYY-MM-DD') as due_s,
              to_char(r.last_payment_date, 'YYYY-MM-DD') as last_s,
              to_char(r.upcoming_from, 'YYYY-MM-DD') as upcoming_s
       from rpc_create_half_month_due($1, $2, $3, $4::date, $5) r`,
      [C, STU_A2, hHalf.id, '2027-05-01', OWNER],
    );
    expect(half.rows[0]).toMatchObject({
      student_id: STU_A2,
      fee_head_id: hHalf.id,
      status: 'pending',
      is_one_time_half_month: true,
    });
    expect(String(half.rows[0].amount_poisha)).toBe('150000');
    expect(half.rows[0].due_s).toBe('2027-05-01');
    expect(half.rows[0].last_s).toBe('2027-05-10');
    expect(half.rows[0].upcoming_s).toBe('2027-04-20');

    await expect(
      pool.query('select * from rpc_create_half_month_due($1, $2, $3, $4::date, $5)', [
        C,
        STU_A2,
        hHalf.id,
        '2027-05-01',
        OWNER,
      ]),
    ).rejects.toThrow(/409 fee_due_already_exists/);

    await expect(
      pool.query('select * from rpc_create_half_month_due($1, $2, $3, $4::date, $5)', [
        C,
        STU_A2,
        hTuition2.id,
        '2027-07-01',
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_half_month_head/);

    await expect(
      pool.query('select * from rpc_create_half_month_due($1, $2, $3, $4::date, $5)', [
        C,
        STU_INACTIVE,
        hHalf.id,
        '2027-05-01',
        OWNER,
      ]),
    ).rejects.toThrow(/422 student_not_active/);

    // May generation skips the student who already has a half-month due.
    const may = await pool.query('select rpc_generate_monthly_dues($1, $2::date, $3) as out', [
      C,
      '2027-05-01',
      OWNER,
    ]);
    expect(may.rows[0].out).toMatchObject({ createdCount: 1, skippedCount: 1 });
    expect((await dueFor(STU_A2, '2027-05-01')).fee_head_id).toBe(hHalf.id);

    // June generation uses the student's regular tuition head, not HALF_1.
    await pool.query('select rpc_generate_monthly_dues($1, $2::date, $3)', [
      C,
      '2027-06-01',
      OWNER,
    ]);
    const june = await dueFor(STU_A2, '2027-06-01');
    expect(june.fee_head_id).toBe(hTuition2.id);
    expect(june.is_one_time_half_month).toBe(false);

    const audit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'fee_due.create_half_month'`,
      [C],
    );
    expect(audit.rows[0].n).toBeGreaterThan(0);
  });

  it('waives dues with admin/owner only, reason validation and audit', async () => {
    const janA1 = await dueFor(STU_A1, '2027-01-01');
    const mayA1 = await dueFor(STU_A1, '2027-05-01');
    const juneA2 = await dueFor(STU_A2, '2027-06-01');
    const paidDue = await dueFor(STU_A2, '2027-03-01');

    await expect(
      pool.query('select rpc_waive_fee_due($1, $2, $3, $4)', [C, mayA1.id, 'Scholarship', STAFF]),
    ).rejects.toThrow(/403 unauthorized/);

    await expect(
      pool.query('select rpc_waive_fee_due($1, $2, $3, $4)', [C, mayA1.id, 'abcd', OWNER]),
    ).rejects.toThrow(/422 waive_reason_required/);

    await expect(
      pool.query('select rpc_waive_fee_due($1, $2, $3, $4)', [
        C,
        crypto.randomUUID(),
        'Scholarship approved',
        OWNER,
      ]),
    ).rejects.toThrow(/404 due_not_found/);

    await expect(
      pool.query('select rpc_waive_fee_due($1, $2, $3, $4)', [
        C,
        paidDue.id,
        'Scholarship approved',
        OWNER,
      ]),
    ).rejects.toThrow(/422 cannot_waive_paid_due/);

    const waived = await pool.query('select * from rpc_waive_fee_due($1, $2, $3, $4)', [
      C,
      mayA1.id,
      'Scholarship approved',
      OWNER,
    ]);
    expect(waived.rows[0]).toMatchObject({
      status: 'waived',
      waived_by: OWNER,
      waive_reason: 'Scholarship approved',
    });
    expect(waived.rows[0].waived_at).not.toBeNull();

    await expect(
      pool.query('select rpc_waive_fee_due($1, $2, $3, $4)', [
        C,
        mayA1.id,
        'Scholarship approved again',
        ADMIN,
      ]),
    ).rejects.toThrow(/422 due_already_waived/);

    const adminWaive = await pool.query('select * from rpc_waive_fee_due($1, $2, $3, $4)', [
      C,
      juneA2.id,
      'Hardship case approved',
      ADMIN,
    ]);
    expect(adminWaive.rows[0].status).toBe('waived');

    const audit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'fee_due.waive' and target_id = $2`,
      [C, janA1.id],
    );
    expect(audit.rows[0].n).toBe(0);
    const waiveAudit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'fee_due.waive' and target_id = $2`,
      [C, mayA1.id],
    );
    expect(waiveAudit.rows[0].n).toBeGreaterThan(0);
  });

  it('logs communications with server-derived recipients and refuses mutation', async () => {
    const dueA1 = await dueFor(STU_A1, '2027-01-01');

    const call = await pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
      C,
      STU_A1,
      dueA1.id,
      'call',
      'en',
      STAFF,
    ]);
    expect(call.rows[0]).toMatchObject({
      student_id: STU_A1,
      due_id: dueA1.id,
      channel: 'call',
      language: 'en',
      recipient: '01711000101',
      sent_by: STAFF,
    });

    const wa = await pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
      C,
      STU_A1,
      dueA1.id,
      'whatsapp',
      'bn',
      OWNER,
    ]);
    expect(wa.rows[0].recipient).toBe('01711000101');

    const email = await pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
      C,
      STU_A1,
      dueA1.id,
      'email',
      'en',
      ADMIN,
    ]);
    expect(email.rows[0].recipient).toBe('a1@guardian.local');

    await expect(
      pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
        C,
        STU_A2,
        null,
        'whatsapp',
        'en',
        OWNER,
      ]),
    ).rejects.toThrow(/422 missing_recipient_contact/);

    await expect(
      pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
        C,
        STU_A2,
        dueA1.id,
        'call',
        'en',
        OWNER,
      ]),
    ).rejects.toThrow(/422 due_student_mismatch/);

    await expect(
      pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
        C,
        crypto.randomUUID(),
        null,
        'call',
        'en',
        OWNER,
      ]),
    ).rejects.toThrow(/404 student_not_found/);

    await expect(
      pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
        C,
        STU_A1,
        null,
        'fax',
        'en',
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_channel/);

    const audit = await pool.query(
      `select count(*)::int as n from audit_log
       where center_id = $1 and action = 'communication.log'`,
      [C],
    );
    expect(audit.rows[0].n).toBeGreaterThan(0);

    await expect(
      pool.query('update communication_log set recipient = $1 where id = $2', [
        '01799999999',
        call.rows[0].id,
      ]),
    ).rejects.toThrow(/403 communication_log_immutable/);
    await expect(
      pool.query('delete from communication_log where id = $1', [call.rows[0].id]),
    ).rejects.toThrow(/403 communication_log_immutable/);
  });

  it('reopens a paid due and keeps its communication log when an entry is purged', async () => {
    const paid = await push([
      op(
        'create_entry',
        await feeOp({
          headCode: 'TUITION_1',
          periodMonth: '2027-08-01',
          txnRef: 'DUE-PURGE-1',
          entryDate: '2027-08-05',
        }),
      ),
    ]);
    expect(paid[0]).toMatchObject({ status: 'ok' });

    const entry = await pool.query(
      `select id from entries where center_id = $1 and txn_ref = 'DUE-PURGE-1'`,
      [C],
    );
    const entryId = entry.rows[0].id as string;
    const due = await dueFor(STU_A1, '2027-08-01');
    expect(due.status).toBe('paid');
    expect(due.paid_entry_id).toBe(entryId);

    const log = await pool.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
      C,
      STU_A1,
      due.id,
      'call',
      'en',
      STAFF,
    ]);
    const logId = log.rows[0].id as string;

    // Normal DELETE stays blocked by immutability (trigger ordering).
    await expect(
      pool.query('delete from entries where id = $1 and center_id = $2', [entryId, C]),
    ).rejects.toThrow(/403 entries_are_immutable/);

    const purged = await pool.query(
      'select maintenance_purge_entries($1, $2::uuid[], $3, $4) as out',
      [C, [entryId], 'Regression purge test for CLT-T-123', OWNER],
    );
    expect(purged.rows[0].out).toMatchObject({ deleted: 1 });

    const reopened = await dueFor(STU_A1, '2027-08-01');
    expect(reopened.status).toBe('pending');
    expect(reopened.paid_entry_id).toBeNull();
    expect(reopened.paid_at).toBeNull();

    const survivingLog = await pool.query(
      'select id, due_id from communication_log where id = $1',
      [logId],
    );
    expect(survivingLog.rows).toHaveLength(1);
    expect(survivingLog.rows[0].due_id).toBe(due.id);
  });

  it('enforces RLS and tenant isolation on the three new tables', async () => {
    await pool.query('select rpc_generate_monthly_dues($1, $2::date, $3)', [
      E,
      '2027-01-01',
      OWNER_E,
    ]);
    const dueE = await pool.query(
      'select id from fee_dues where center_id = $1 and student_id = $2',
      [E, STU_E],
    );

    const client = await pool.connect();
    try {
      // Own center reads only see own rows.
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(
        `SET LOCAL request.jwt.claims = '{"sub":"${OWNER}","role":"authenticated","app_metadata":{"role":"owner","center_id":"${C}"}}'`,
      );

      const dues = await client.query('select center_id from fee_dues');
      expect(dues.rows.length).toBeGreaterThan(0);
      expect(dues.rows.every((r) => r.center_id === C)).toBe(true);

      const templates = await client.query('select center_id from message_templates');
      expect(templates.rows).toHaveLength(6);
      expect(templates.rows.every((r) => r.center_id === C)).toBe(true);

      const logs = await client.query('select center_id from communication_log');
      expect(logs.rows.length).toBeGreaterThan(0);
      expect(logs.rows.every((r) => r.center_id === C)).toBe(true);
      await client.query('ROLLBACK');

      // Other center sees only its own rows.
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(
        `SET LOCAL request.jwt.claims = '{"sub":"${OWNER_E}","role":"authenticated","app_metadata":{"role":"owner","center_id":"${E}"}}'`,
      );
      const duesE = await client.query('select center_id from fee_dues');
      expect(duesE.rows.length).toBeGreaterThan(0);
      expect(duesE.rows.every((r) => r.center_id === E)).toBe(true);
      const logsE = await client.query('select center_id from communication_log');
      expect(logsE.rows.every((r) => r.center_id === E)).toBe(true);
      await client.query('ROLLBACK');

      // Authenticated writes are denied.
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(
        `SET LOCAL request.jwt.claims = '{"sub":"${OWNER}","role":"authenticated","app_metadata":{"role":"owner","center_id":"${C}"}}'`,
      );
      await expect(
        client.query(
          `insert into message_templates (center_id, channel, language, body)
           values ($1, 'sms', 'en', 'hacked')`,
          [C],
        ),
      ).rejects.toThrow(/permission denied|row-level security/i);
      await client.query('ROLLBACK');

      // Anon reads are denied.
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE anon');
      await expect(client.query('select * from fee_dues')).rejects.toThrow(
        /permission denied|row-level security/i,
      );
      await client.query('ROLLBACK');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }

    expect(dueE.rows.length).toBe(1);

    // Insert a communication row for center E so isolation covers all tables.
    await pool.query(
      `insert into communication_log (center_id, student_id, due_id, channel, language, recipient, sent_by)
       values ($1, $2, $3, 'call', 'en', '01711000201', $4)`,
      [E, STU_E, dueE.rows[0].id, OWNER_E],
    );

    const verifyClient = await pool.connect();
    try {
      await verifyClient.query('BEGIN');
      await verifyClient.query('SET LOCAL ROLE authenticated');
      await verifyClient.query(
        `SET LOCAL request.jwt.claims = '{"sub":"${OWNER}","role":"authenticated","app_metadata":{"role":"owner","center_id":"${C}"}}'`,
      );
      const logs = await verifyClient.query('select center_id from communication_log');
      expect(logs.rows.every((r) => r.center_id === C)).toBe(true);
      await verifyClient.query('ROLLBACK');
    } finally {
      await verifyClient.query('ROLLBACK').catch(() => undefined);
      verifyClient.release();
    }
  });

  it('wipeLedger deletes Plan 024/025 child tables in FK-safe order, re-enables triggers, and allows template reseed', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Dues for C, then a paid fee entry so fee_dues references entries.
      await client.query('select rpc_generate_monthly_dues($1, $2::date, $3)', [
        C,
        '2027-09-01',
        OWNER,
      ]);
      const headRow = await client.query(
        `select id from fee_heads where center_id = $1 and code = 'TUITION_1'`,
        [C],
      );
      const headId = headRow.rows[0].id as string;
      const rateRow = await client.query(
        `select amount_poisha from fee_head_rates
         where center_id = $1 and rate_profile_id = $2 and fee_head_id = $3`,
        [C, PROFILE, headId],
      );
      const gross = BigInt(rateRow.rows[0].amount_poisha);
      const payload = entryPayload({
        headId,
        studentId: STU_A1,
        periodMonth: '2027-09-01',
        txnRef: 'DUE-WIPE-1',
        entryDate: '2027-09-05',
        gross,
      });
      const pushed = await client.query(
        'select rpc_push_sync_op($1, $2, $3, $4, $5::jsonb) as out',
        [C, DEVICE, OWNER, 'owner', JSON.stringify([op('create_entry', payload)])],
      );
      expect(pushed.rows[0].out.results[0]).toMatchObject({ status: 'ok' });

      const dueRow = await client.query(
        `select id from fee_dues
         where center_id = $1 and student_id = $2 and period_month = '2027-09-01'`,
        [C, STU_A1],
      );
      const dueId = dueRow.rows[0].id as string;
      await client.query('select * from rpc_log_communication($1,$2,$3,$4,$5,$6)', [
        C,
        STU_A1,
        dueId,
        'sms',
        'en',
        OWNER,
      ]);
      await client.query(
        `insert into roll_counters (center_id, day, next_seq) values ($1, '2027-09-01', 5)`,
        [C],
      );

      const before = await client.query(`
        select
          (select count(*)::int from communication_log) as logs,
          (select count(*)::int from fee_dues) as dues,
          (select count(*)::int from entries) as entries,
          (select count(*)::int from students) as students,
          (select count(*)::int from roll_counters) as roll_counters,
          (select count(*)::int from message_templates) as templates
      `);
      for (const [key, value] of Object.entries(before.rows[0])) {
        expect(Number(value), `expected non-zero ${key} before wipe`).toBeGreaterThan(0);
      }

      const deleted = await wipeLedger(client);
      for (const table of [
        'communication_log',
        'fee_dues',
        'entries',
        'students',
        'roll_counters',
        'message_templates',
      ]) {
        expect(deleted[table]).toBeGreaterThan(0);
      }

      const after = await client.query(`
        select
          (select count(*)::int from communication_log) as logs,
          (select count(*)::int from fee_dues) as dues,
          (select count(*)::int from entries) as entries,
          (select count(*)::int from students) as students,
          (select count(*)::int from roll_counters) as roll_counters,
          (select count(*)::int from message_templates) as templates
      `);
      expect(after.rows[0]).toEqual({
        logs: 0,
        dues: 0,
        entries: 0,
        students: 0,
        roll_counters: 0,
        templates: 0,
      });

      // All user triggers are back on (wipeLedger asserted it internally too).
      const triggers = await client.query(
        `
        select c.relname, coalesce(bool_and(t.tgenabled = 'O'), true) as enabled
        from pg_class c
        left join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal
        where c.relname = any($1::text[]) and c.relkind = 'r'
        group by c.relname
      `,
        [
          [
            'communication_log',
            'fee_dues',
            'entries',
            'students',
            'roll_counters',
            'message_templates',
          ],
        ],
      );
      expect(triggers.rows.every((row) => row.enabled === true)).toBe(true);

      await client.query('select fn_seed_message_templates($1)', [C]);
      const reseeded = await client.query(
        'select count(*)::int as n from message_templates where center_id = $1',
        [C],
      );
      expect(reseeded.rows[0].n).toBe(6);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});
