import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Pool } = pg;

/**
 * Plan 026 Step 1 (CLT-T-128): expense heads, immutable expense entries,
 * BRAC Kumon commission payable, fiscal_year_mode, and the settlement / month
 * close integration for the commission stream.
 *
 * The suite owns its own centers so it cannot collide with other DB fixtures.
 */
describe('Expenses, commission payable and fiscal year mode', () => {
  let pool: pg.Pool;

  const C = '00000000-0000-0000-0000-00000000e001';
  const A = '00000000-0000-0000-0000-00000000e002';
  const N = '00000000-0000-0000-0000-00000000e003';

  const OWNER = '33333333-3333-3333-3333-33333333e001';
  const ADMIN = '33333333-3333-3333-3333-33333333e002';
  const STAFF = '33333333-3333-3333-3333-33333333e003';
  const SUPER = '33333333-3333-3333-3333-33333333e004';
  const OWNER_A = '33333333-3333-3333-3333-33333333e005';

  const METHOD_CASH = '44444444-4444-4444-4444-44444444e001';
  const METHOD_BKASH = '44444444-4444-4444-4444-44444444e002';
  const PROFILE = '55555555-5555-5555-5555-55555555e001';

  const ENTRY_ID = '77777777-7777-7777-7777-77777777e001';
  const PAYABLE_VAT = '44444444-4444-4444-4444-44444444e010';
  const PAYABLE_BKASH = '44444444-4444-4444-4444-44444444e011';

  interface ExpenseJson {
    id: string;
    expense_number: string;
    amount_poisha: string;
    vat_poisha: string;
    charge_bp: number;
    charge_poisha: string;
    total_outflow_poisha: string;
    remark: string;
    txn_ref: string | null;
    status: string;
    created_by: string;
    void_requested_by: string | null;
    void_request_reason: string | null;
    voided_by: string | null;
    void_reason: string | null;
    supersedes_id: string | null;
    superseded_at: string | null;
  }

  interface ExpenseResult {
    duplicate?: boolean;
    expense?: ExpenseJson;
    original?: ExpenseJson;
    replacement?: ExpenseJson;
  }

  async function headId(code: string): Promise<string> {
    const res = await pool.query<{ id: string }>(
      'select id from expense_heads where center_id = $1 and code = $2',
      [C, code],
    );
    return res.rows[0]!.id;
  }

  async function createExpense(options: {
    id?: string;
    actor?: string;
    head?: string;
    center?: string;
    date?: string;
    amount?: string;
    vat?: string;
    method?: string;
    remark?: string | null;
    txnRef?: string | null;
  }): Promise<ExpenseResult> {
    const res = await pool.query<{ out: ExpenseResult }>(
      `select rpc_create_expense(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date,
         $6::bigint, $7::bigint, $8::uuid, $9::text, $10::text
       ) as out`,
      [
        options.center ?? C,
        options.actor ?? OWNER,
        options.id ?? crypto.randomUUID(),
        options.head ?? (await headId('rent')),
        options.date ?? '2027-01-10',
        options.amount ?? '100000',
        options.vat ?? '0',
        options.method ?? METHOD_BKASH,
        options.remark === undefined ? 'January rent' : options.remark,
        options.txnRef === undefined ? 'EXP-TXN-1' : options.txnRef,
      ],
    );
    return res.rows[0]!.out;
  }

  async function supersedeExpense(options: {
    original: string;
    newId?: string;
    actor?: string;
    head?: string;
    date?: string;
    amount?: string;
    vat?: string;
    method?: string;
    remark?: string | null;
    txnRef?: string | null;
  }): Promise<ExpenseResult> {
    const res = await pool.query<{ out: ExpenseResult }>(
      `select rpc_supersede_expense(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
         $6::date, $7::bigint, $8::bigint, $9::uuid, $10::text, $11::text
       ) as out`,
      [
        C,
        options.actor ?? OWNER,
        options.original,
        options.newId ?? crypto.randomUUID(),
        options.head ?? (await headId('rent')),
        options.date ?? '2027-05-05',
        options.amount ?? '25000',
        options.vat ?? '0',
        options.method ?? METHOD_CASH,
        options.remark ?? 'Corrected expense',
        options.txnRef ?? null,
      ],
    );
    return res.rows[0]!.out;
  }

  async function manageHead(
    actor: string,
    action: string,
    fields: {
      headId?: string | null;
      code?: string | null;
      name?: string | null;
      sortOrder?: number | null;
      active?: boolean | null;
    } = {},
  ): Promise<Record<string, unknown>> {
    const res = await pool.query<{ out: Record<string, unknown> }>(
      `select admin_manage_expense_head(
         $1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::text, $7::int, $8::boolean
       ) as out`,
      [
        actor,
        C,
        action,
        fields.headId ?? null,
        fields.code ?? null,
        fields.name ?? null,
        fields.sortOrder ?? null,
        fields.active === undefined ? null : fields.active,
      ],
    );
    return res.rows[0]!.out;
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

      delete from statement_lines where center_id in ('${C}', '${A}');
      delete from statement_payables where center_id in ('${C}', '${A}');
      delete from statements where center_id in ('${C}', '${A}');
      alter table settlement_payments disable trigger trg_settlement_payments_immutable;
      delete from settlement_payments where center_id in ('${C}', '${A}');
      alter table settlement_payments enable trigger trg_settlement_payments_immutable;
      delete from settlements where center_id in ('${C}', '${A}');
      delete from entry_reconciliation_exceptions where center_id in ('${C}', '${A}');
      delete from month_close_events where center_id in ('${C}', '${A}');
      delete from month_closes where center_id in ('${C}', '${A}');
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id in ('${C}', '${A}');
      alter table entries enable trigger trg_entries_immutability;
      alter table expense_entries disable trigger user;
      delete from expense_entries where center_id in ('${C}', '${A}');
      alter table expense_entries enable trigger user;
      delete from expense_heads where center_id in ('${C}', '${A}');
      delete from payables where center_id in ('${C}', '${A}');
      delete from devices where center_id in ('${C}', '${A}');
      delete from fee_dues where center_id in ('${C}', '${A}');
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id in ('${C}', '${A}');
      delete from rate_profiles where center_id in ('${C}', '${A}');
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from payment_methods where center_id in ('${C}', '${A}');
      delete from app_settings where center_id in ('${C}', '${A}');
      delete from center_counters where center_id in ('${C}', '${A}');

      insert into centers (id, code, name, legal_entity_name, address, phone, status)
      values
        ('${C}', 'EXP1', 'Expense Test Center', 'Expense Test Center Ltd', 'Dhaka', '01700000031', 'active'),
        ('${A}', 'EXPA', 'Archived Expense Center', 'Archived Expense Center Ltd', 'Dhaka', '01700000032', 'active')
      on conflict (id) do update set status = 'active';

      select fn_seed_expense_heads('${C}');
      select fn_seed_expense_heads('${A}');
      select fn_seed_commission_payable('${C}');
      select fn_seed_commission_payable('${A}');

      insert into auth.users (id, email) values
        ('${OWNER}', 'exp-owner@cosmo.local'),
        ('${ADMIN}', 'exp-admin@cosmo.local'),
        ('${STAFF}', 'exp-staff@cosmo.local'),
        ('${SUPER}', 'exp-super@cosmo.local'),
        ('${OWNER_A}', 'exp-owner-a@cosmo.local')
      on conflict (id) do nothing;

      insert into profiles (id, center_id, full_name, role, active) values
        ('${OWNER}', '${C}', 'Expense Owner', 'owner', true),
        ('${ADMIN}', '${C}', 'Expense Admin', 'admin', true),
        ('${STAFF}', '${C}', 'Expense Staff', 'staff', true),
        ('${SUPER}', null, 'Platform Seat', 'super_admin', true),
        ('${OWNER_A}', '${A}', 'Archived Owner', 'owner', true)
      on conflict (id) do update set
        center_id = excluded.center_id, role = excluded.role, active = excluded.active;

      insert into payment_methods (center_id, id, code, name, requires_txn_ref, active, sort_order)
      values
        ('${C}', '${METHOD_CASH}', 'cash', 'Cash', false, false, 1),
        ('${C}', '${METHOD_BKASH}', 'bkash', 'bKash', true, false, 2)
      on conflict (id) do update set active = false;

      insert into rate_profiles (center_id, id, version, effective_from, status, vat_mode, vat_bp,
        commission_base, commission_bp, charges_borne_by, created_by)
      values ('${C}', '${PROFILE}', 1, '2026-01-01', 'draft', 'manual', 0,
        'gross_minus_vat', 4200, 'business', '${OWNER}');

      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values
        ('${C}', '${PROFILE}', '${METHOD_CASH}', 0),
        ('${C}', '${PROFILE}', '${METHOD_BKASH}', 115);

      update rate_profiles set status = 'published' where id = '${PROFILE}';
      update payment_methods set active = true where center_id = '${C}';

      insert into payables (id, center_id, code, name, kind, method_id, due_day, remind_days_before, active)
      values
        ('${PAYABLE_VAT}', '${C}', 'vat_payable', 'Government VAT', 'vat', null, 15, 3, true),
        ('${PAYABLE_BKASH}', '${C}', 'bkash_charge_payable', 'bKash Charges', 'method_charge', '${METHOD_BKASH}', 10, 3, true)
      on conflict (center_id, code) do nothing;

      insert into app_settings (center_id, reconcile_tolerance_poisha, net_label, fiscal_year_mode)
      values ('${C}', 100, 'Net after deductions', 'calendar')
      on conflict (center_id) do update set
        reconcile_tolerance_poisha = 100,
        fiscal_year_mode = 'calendar';

      insert into month_closes (center_id, month, status, closed_by, closed_at)
      values ('${C}', '2027-02-01', 'closed', '${OWNER}', now())
      on conflict (center_id, month) do update set status = 'closed';
    `);
  }, 180_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`
      delete from statement_lines where center_id in ('${C}', '${A}');
      delete from statement_payables where center_id in ('${C}', '${A}');
      delete from statements where center_id in ('${C}', '${A}');
      alter table settlement_payments disable trigger trg_settlement_payments_immutable;
      delete from settlement_payments where center_id in ('${C}', '${A}');
      alter table settlement_payments enable trigger trg_settlement_payments_immutable;
      delete from settlements where center_id in ('${C}', '${A}');
      delete from entry_reconciliation_exceptions where center_id in ('${C}', '${A}');
      delete from month_close_events where center_id in ('${C}', '${A}');
      delete from month_closes where center_id in ('${C}', '${A}');
      alter table entries disable trigger trg_entries_immutability;
      delete from entries where center_id in ('${C}', '${A}');
      alter table entries enable trigger trg_entries_immutability;
      alter table expense_entries disable trigger user;
      delete from expense_entries where center_id in ('${C}', '${A}');
      alter table expense_entries enable trigger user;
      delete from expense_heads where center_id in ('${C}', '${A}');
      delete from payables where center_id in ('${C}', '${A}');
      delete from devices where center_id in ('${C}', '${A}');
      delete from fee_dues where center_id in ('${C}', '${A}');
      alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles disable trigger trg_rate_profiles_draft_publish_lock;
      delete from method_rates where center_id in ('${C}', '${A}');
      delete from rate_profiles where center_id in ('${C}', '${A}');
      alter table method_rates enable trigger trg_method_rates_draft_publish_lock;
      alter table rate_profiles enable trigger trg_rate_profiles_draft_publish_lock;
      delete from payment_methods where center_id in ('${C}', '${A}');
      delete from app_settings where center_id in ('${C}', '${A}');
      delete from center_counters where center_id in ('${C}', '${A}');

      alter table profiles disable trigger trg_prevent_zero_owners;
      update profiles set role = 'staff'
      where id in ('${OWNER}', '${ADMIN}', '${STAFF}', '${OWNER_A}');
      alter table profiles enable trigger trg_prevent_zero_owners;
    `);
    await pool.end();
  });

  it('seeds starter heads and the commission payable for new centers and archived centers cleanly', async () => {
    // New center: the AFTER INSERT triggers seed the four starter heads and the
    // canonical commission payable (rolled back so the fixture does not linger).
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `insert into centers (id, code, name, legal_entity_name, address, phone)
         values ($1, 'EXPN', 'New Expense Center', 'New Expense Center Ltd', 'Dhaka', '01700000033')`,
        [N],
      );
      const heads = await client.query<{ code: string; name: string; sort_order: number }>(
        `select code, name, sort_order from expense_heads where center_id = $1 order by sort_order`,
        [N],
      );
      expect(heads.rows).toEqual([
        { code: 'rent', name: 'Rent', sort_order: 10 },
        { code: 'electricity', name: 'Electricity Bill', sort_order: 20 },
        { code: 'wasa', name: 'WASA Bill', sort_order: 30 },
        { code: 'misc', name: 'Misc', sort_order: 90 },
      ]);
      const payables = await client.query<{
        code: string;
        kind: string;
        due_day: number;
        remind_days_before: number;
        active: boolean;
      }>(
        `select code, kind, due_day, remind_days_before, active from payables
         where center_id = $1 and kind = 'commission'`,
        [N],
      );
      expect(payables.rows).toHaveLength(1);
      expect(payables.rows[0]).toMatchObject({
        code: 'commission_payable',
        kind: 'commission',
        due_day: 15,
        remind_days_before: 3,
        active: true,
      });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    // Existing center A keeps its seeded rows; once archived, writes are refused
    // with 403 center_archived while the seeded rows remain readable.
    const headsA = await pool.query<{ n: number }>(
      'select count(*)::int as n from expense_heads where center_id = $1',
      [A],
    );
    expect(headsA.rows[0]!.n).toBe(4);
    const commissionA = await pool.query<{ n: number }>(
      `select count(*)::int as n from payables where center_id = $1 and code = 'commission_payable'`,
      [A],
    );
    expect(commissionA.rows[0]!.n).toBe(1);

    await pool.query(`update centers set status = 'archived' where id = $1`, [A]);
    await expect(
      pool.query(`update expense_heads set name = 'Blocked' where center_id = $1`, [A]),
    ).rejects.toThrow(/403 center_archived/);
    await expect(
      pool.query(`update payables set name = name where center_id = $1`, [A]),
    ).rejects.toThrow(/403 center_archived/);
  });

  it('manages expense heads with role gates, duplicate guards and audit rows', async () => {
    const marketing = await manageHead(OWNER, 'create', {
      code: 'marketing',
      name: 'Marketing',
      sortOrder: 50,
    });
    expect(marketing).toMatchObject({
      code: 'marketing',
      name: 'Marketing',
      sort_order: 50,
      active: true,
    });

    const repair = await manageHead(ADMIN, 'create', {
      code: 'repair',
      name: 'Repair & Maintenance',
      sortOrder: 60,
    });
    expect(repair).toMatchObject({ code: 'repair', active: true });

    const transport = await manageHead(SUPER, 'create', {
      code: 'transport',
      name: 'Transport',
      sortOrder: 70,
    });
    expect(transport).toMatchObject({ code: 'transport', active: true });

    await expect(manageHead(STAFF, 'create', { code: 'blocked', name: 'Blocked' })).rejects.toThrow(
      /403 unauthorized/,
    );

    // Duplicate code and duplicate case-insensitive name are refused.
    await expect(
      manageHead(OWNER, 'create', { code: 'rent', name: 'Another Rent' }),
    ).rejects.toThrow(/409 expense_head_exists/);
    await expect(manageHead(OWNER, 'create', { code: 'rent_2', name: '  RENT  ' })).rejects.toThrow(
      /409 expense_head_exists/,
    );

    const marketingId = String(marketing.id);
    const updated = await manageHead(OWNER, 'update', {
      headId: marketingId,
      name: 'Marketing & Ads',
      sortOrder: 55,
      active: true,
    });
    expect(updated).toMatchObject({ name: 'Marketing & Ads', sort_order: 55 });

    await expect(
      manageHead(OWNER, 'update', { headId: marketingId, name: 'Rent', sortOrder: 55 }),
    ).rejects.toThrow(/409 expense_head_exists/);

    const toggled = await manageHead(ADMIN, 'toggle', { headId: marketingId });
    expect(toggled).toMatchObject({ id: marketingId, active: false });

    await expect(manageHead(OWNER, 'create', { code: '', name: 'Empty Code' })).rejects.toThrow(
      /422 invalid_expense_head_code/,
    );
    await expect(manageHead(OWNER, 'create', { code: 'noname', name: '   ' })).rejects.toThrow(
      /422 invalid_expense_head_name/,
    );
    await expect(
      manageHead(OWNER, 'update', { headId: crypto.randomUUID(), name: 'Missing' }),
    ).rejects.toThrow(/404 expense_head_not_found/);
    await expect(manageHead(OWNER, 'bogus', {})).rejects.toThrow(/400 invalid_action/);

    for (const action of ['expense_head.create', 'expense_head.update', 'expense_head.toggle']) {
      const audit = await pool.query<{ n: number }>(
        `select count(*)::int as n from audit_log where center_id = $1 and action = $2`,
        [C, action],
      );
      expect(audit.rows[0]!.n).toBeGreaterThan(0);
    }
  });

  it('creates expenses with rate-profile charges, sequence numbers, idempotency and guards', async () => {
    const first = await createExpense({ id: ENTRY_ID });
    expect(first.duplicate).toBe(false);
    expect(first.expense).toMatchObject({
      id: ENTRY_ID,
      expense_number: '1',
      amount_poisha: '100000',
      vat_poisha: '0',
      charge_bp: 115,
      charge_poisha: '1150',
      total_outflow_poisha: '101150',
      remark: 'January rent',
      txn_ref: 'EXP-TXN-1',
      status: 'active',
      created_by: OWNER,
    });

    const replay = await createExpense({ id: ENTRY_ID });
    expect(replay.duplicate).toBe(true);
    expect(replay.expense?.expense_number).toBe('1');
    const count = await pool.query<{ n: number }>(
      'select count(*)::int as n from expense_entries where center_id = $1 and id = $2',
      [C, ENTRY_ID],
    );
    expect(count.rows[0]!.n).toBe(1);

    // Half-up rounding on a small bKash amount: 1000 * 115 bp rounds to 12 poisha.
    const second = await createExpense({
      date: '2027-01-11',
      amount: '1000',
      method: METHOD_BKASH,
      txnRef: 'EXP-TXN-2',
      remark: 'Stationery',
    });
    expect(second.expense).toMatchObject({
      expense_number: '2',
      charge_bp: 115,
      charge_poisha: '12',
      total_outflow_poisha: '1012',
    });

    // Cash has 0 bp.
    const third = await createExpense({
      date: '2027-01-12',
      amount: '5000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'Cleaning',
    });
    expect(third.expense).toMatchObject({
      expense_number: '3',
      charge_bp: 0,
      charge_poisha: '0',
      total_outflow_poisha: '5000',
    });

    // Super admin seat can create an expense (creator FK admits platform profile).
    const bySuper = await createExpense({
      actor: SUPER,
      date: '2027-08-10',
      amount: '2000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'Platform correction',
    });
    expect(bySuper.expense).toMatchObject({ status: 'active', created_by: SUPER });

    await expect(
      createExpense({ date: '2027-01-13', method: METHOD_BKASH, txnRef: null }),
    ).rejects.toThrow(/422 missing_txn_ref/);
    await expect(
      createExpense({ date: '2027-01-13', method: METHOD_CASH, remark: '   ' }),
    ).rejects.toThrow(/422 remark_required/);
    await expect(
      createExpense({ date: '2027-01-13', method: METHOD_CASH, amount: '0' }),
    ).rejects.toThrow(/422 invalid_amount/);
    await expect(
      createExpense({
        date: '2027-01-13',
        method: METHOD_CASH,
        amount: '1000',
        vat: '1001',
      }),
    ).rejects.toThrow(/422 invalid_vat/);
    await expect(
      createExpense({
        head: crypto.randomUUID(),
        date: '2027-01-13',
        method: METHOD_CASH,
      }),
    ).rejects.toThrow(/422 invalid_expense_head/);
    await expect(
      createExpense({
        method: crypto.randomUUID(),
        date: '2027-01-13',
      }),
    ).rejects.toThrow(/422 invalid_payment_method/);
    await expect(createExpense({ date: '2025-12-31', method: METHOD_CASH })).rejects.toThrow(
      /422 no_rate_profile_for_date/,
    );

    // Closed month (2027-02 closed in setup).
    await expect(createExpense({ date: '2027-02-15', method: METHOD_CASH })).rejects.toThrow(
      /409 month_closed/,
    );

    // Suspended center refuses writes.
    await pool.query(`update centers set status = 'suspended' where id = $1`, [C]);
    try {
      await expect(createExpense({ date: '2027-03-01', method: METHOD_CASH })).rejects.toThrow(
        /403 center_suspended/,
      );
    } finally {
      await pool.query(`update centers set status = 'active' where id = $1`, [C]);
    }

    // Archived center refuses writes (owner A is a valid active owner of A).
    await expect(
      createExpense({
        center: A,
        actor: OWNER_A,
        date: '2027-03-01',
        method: METHOD_CASH,
        remark: 'Archived',
      }),
    ).rejects.toThrow(/403 center_archived/);

    const audit = await pool.query<{ n: number }>(
      `select count(*)::int as n from audit_log where center_id = $1 and action = 'expense.create'`,
      [C],
    );
    expect(audit.rows[0]!.n).toBeGreaterThanOrEqual(4);
  });

  it('enforces immutability, request-void, void and cross-month supersede with role gates', async () => {
    // Staff creates an expense of their own.
    const staffExpense = await createExpense({
      actor: STAFF,
      date: '2027-03-10',
      amount: '50000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'Staff expense',
    });
    const staffExpenseId = staffExpense.expense!.id;

    // Direct mutation and deletion are refused.
    await expect(
      pool.query(`update expense_entries set amount_poisha = 1 where id = $1`, [staffExpenseId]),
    ).rejects.toThrow(/403 expense_entries_are_immutable/);
    await expect(
      pool.query(`update expense_entries set remark = 'Changed' where id = $1`, [staffExpenseId]),
    ).rejects.toThrow(/403 expense_entries_are_immutable/);
    await expect(
      pool.query(`delete from expense_entries where id = $1`, [staffExpenseId]),
    ).rejects.toThrow(/403 expense_entries_are_immutable/);

    // Staff may request void on their own row, but not on someone else's.
    await expect(
      pool.query(`select rpc_request_void_expense($1, $2, $3, $4)`, [
        C,
        STAFF,
        staffExpenseId,
        '   ',
      ]),
    ).rejects.toThrow(/422 reason_required/);

    await expect(
      pool.query(`select rpc_request_void_expense($1, $2, $3, $4)`, [
        C,
        STAFF,
        ENTRY_ID,
        'Not mine',
      ]),
    ).rejects.toThrow(/403 unauthorized/);

    const requested = await pool.query<{ out: ExpenseResult }>(
      `select rpc_request_void_expense($1, $2, $3, $4) as out`,
      [C, STAFF, staffExpenseId, 'Keyed twice'],
    );
    expect(requested.rows[0]!.out.expense).toMatchObject({
      status: 'active',
      void_requested_by: STAFF,
      void_request_reason: 'Keyed twice',
    });

    // Staff cannot void or supersede.
    await expect(
      pool.query(`select rpc_void_expense($1, $2, $3, $4)`, [
        C,
        STAFF,
        staffExpenseId,
        'Approve duplicate',
      ]),
    ).rejects.toThrow(/403 unauthorized/);
    await expect(
      supersedeExpense({
        actor: STAFF,
        original: staffExpenseId,
        date: '2027-05-05',
        method: METHOD_CASH,
      }),
    ).rejects.toThrow(/403 unauthorized/);

    // Admin voids the row.
    const voided = await pool.query<{ out: ExpenseResult }>(
      `select rpc_void_expense($1, $2, $3, $4) as out`,
      [C, ADMIN, staffExpenseId, 'Approved duplicate'],
    );
    expect(voided.rows[0]!.out.expense).toMatchObject({
      status: 'voided',
      voided_by: ADMIN,
      void_reason: 'Approved duplicate',
    });
    await expect(
      pool.query(`select rpc_void_expense($1, $2, $3, $4)`, [C, OWNER, staffExpenseId, 'Again']),
    ).rejects.toThrow(/409 expense_not_active/);

    // Cross-month supersede by owner.
    const original = await createExpense({
      date: '2027-04-10',
      amount: '20000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'April expense',
    });
    const originalId = original.expense!.id;
    const replacementId = crypto.randomUUID();
    const superseded = await supersedeExpense({
      original: originalId,
      newId: replacementId,
      date: '2027-05-05',
      amount: '25000',
      method: METHOD_CASH,
      remark: 'Corrected April expense',
    });
    expect(superseded.original).toMatchObject({ status: 'superseded', id: originalId });
    expect(superseded.original?.superseded_at).not.toBeNull();
    expect(superseded.replacement).toMatchObject({
      id: replacementId,
      status: 'active',
      supersedes_id: originalId,
      amount_poisha: '25000',
    });
    expect(Number(superseded.replacement?.expense_number)).toBeGreaterThan(
      Number(original.expense?.expense_number),
    );

    // Superseding a non-active original is refused.
    await expect(
      supersedeExpense({ original: originalId, date: '2027-05-06', method: METHOD_CASH }),
    ).rejects.toThrow(/409 expense_not_active/);

    // Cross-month supersede refuses a closed target month.
    await expect(
      supersedeExpense({
        original: replacementId,
        date: '2027-02-05',
        method: METHOD_CASH,
      }),
    ).rejects.toThrow(/409 month_closed/);

    // Super admin can void an active row.
    const forSuper = await createExpense({
      date: '2027-07-10',
      amount: '3000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'Super void target',
    });
    const superVoid = await pool.query<{ out: ExpenseResult }>(
      `select rpc_void_expense($1, $2, $3, $4) as out`,
      [C, SUPER, forSuper.expense!.id, 'Platform void'],
    );
    expect(superVoid.rows[0]!.out.expense).toMatchObject({
      status: 'voided',
      voided_by: SUPER,
    });

    // Closed-month request-void and void are refused (2027-06 is closed here).
    const forClosed = await createExpense({
      date: '2027-06-10',
      amount: '4000',
      method: METHOD_CASH,
      txnRef: null,
      remark: 'Closed month target',
    });
    await pool.query(
      `insert into month_closes (center_id, month, status, closed_by, closed_at)
       values ($1, '2027-06-01', 'closed', $2, now())
       on conflict (center_id, month) do update set status = 'closed'`,
      [C, OWNER],
    );
    await expect(
      pool.query(`select rpc_request_void_expense($1, $2, $3, $4)`, [
        C,
        OWNER,
        forClosed.expense!.id,
        'Closed month request',
      ]),
    ).rejects.toThrow(/409 month_closed/);
    await expect(
      pool.query(`select rpc_void_expense($1, $2, $3, $4)`, [
        C,
        OWNER,
        forClosed.expense!.id,
        'Closed month void',
      ]),
    ).rejects.toThrow(/409 month_closed/);

    for (const action of ['expense.request_void', 'expense.void', 'expense.supersede']) {
      const audit = await pool.query<{ n: number }>(
        `select count(*)::int as n from audit_log where center_id = $1 and action = $2`,
        [C, action],
      );
      expect(audit.rows[0]!.n).toBeGreaterThan(0);
    }
  });

  it('includes commission payable in settlements, reconciliation and month close', async () => {
    // A fee entry with commission 42000, VAT 10000 and bKash business charge 1150.
    await pool.query(`
      insert into entries (
        id, center_id, server_seq, entry_date, customer_name, method_id, gross_poisha,
        rate_profile_id, snapshot, vat_input_poisha, vat_poisha, commission_poisha,
        charge_poisha, business_charge_poisha, customer_charge_poisha, net_poisha, created_by
      ) values (
        '${ENTRY_ID}', '${C}', nextval('entry_seq'), '2026-10-15', 'Fee Customer',
        '${METHOD_BKASH}', 100000, '${PROFILE}',
        '{"vat": {"mode": "manual"}}'::jsonb, 10000, 10000, 42000,
        1150, 1150, 0, 46850, '${OWNER}'
      )
    `);

    await pool.query('select generate_monthly_settlements($1::uuid, $2::date)', [C, '2026-10-01']);

    const commission = await pool.query<{
      id: string;
      expected_poisha: string;
      status: string;
    }>(
      `select s.id, s.expected_poisha::text as expected_poisha, s.status
       from settlements s
       join payables p on p.id = s.payable_id and p.center_id = s.center_id
       where s.center_id = $1 and s.month = '2026-10-01' and p.kind = 'commission'`,
      [C],
    );
    expect(commission.rows).toHaveLength(1);
    expect(commission.rows[0]!.expected_poisha).toBe('42000');
    expect(commission.rows[0]!.status).toBe('due');

    // Reconcile VAT and method charge first, leaving commission unreconciled.
    for (const [payableId, total] of [
      [PAYABLE_VAT, '10000'],
      [PAYABLE_BKASH, '1150'],
    ] as const) {
      const stmt = await pool.query<{ id: string }>(
        `select create_statement($1::uuid, 'single_payable', '2026-10-01', 'manual_total',
           null, null, $2::bigint, array[$3::uuid], '[]'::jsonb, $4::uuid) as id`,
        [C, total, payableId, OWNER],
      );
      await pool.query('select reconcile_statement($1::uuid, $2::uuid, $3::text, $4::uuid)', [
        C,
        stmt.rows[0]!.id,
        null,
        OWNER,
      ]);
    }

    await expect(
      pool.query('select close_month($1::uuid, $2::date, $3::uuid)', [C, '2026-10-01', OWNER]),
    ).rejects.toThrow(/422 unreconciled_payables_exist/);

    // Cover the commission payable with its own reconciled statement.
    const commissionPayable = await pool.query<{ payable_id: string }>(
      `select s.payable_id from settlements s
       join payables p on p.id = s.payable_id and p.center_id = s.center_id
       where s.center_id = $1 and s.month = '2026-10-01' and p.kind = 'commission'`,
      [C],
    );
    const commissionStmt = await pool.query<{ id: string }>(
      `select create_statement($1::uuid, 'single_payable', '2026-10-01', 'manual_total',
         null, null, $2::bigint, array[$3::uuid], '[]'::jsonb, $4::uuid) as id`,
      [C, '42000', commissionPayable.rows[0]!.payable_id, OWNER],
    );
    await pool.query('select reconcile_statement($1::uuid, $2::uuid, $3::text, $4::uuid)', [
      C,
      commissionStmt.rows[0]!.id,
      null,
      OWNER,
    ]);

    await pool.query('select close_month($1::uuid, $2::date, $3::uuid)', [C, '2026-10-01', OWNER]);
    const close = await pool.query<{ status: string }>(
      `select status from month_closes where center_id = $1 and month = '2026-10-01'`,
      [C],
    );
    expect(close.rows[0]!.status).toBe('closed');

    // The reconciled commission statement expected equals the commission sum.
    const reconciled = await pool.query<{ status: string; expected_poisha: string }>(
      `select status, expected_poisha::text as expected_poisha from statements where id = $1`,
      [commissionStmt.rows[0]!.id],
    );
    expect(reconciled.rows[0]).toEqual({ status: 'reconciled', expected_poisha: '42000' });
  });

  it('persists fiscal_year_mode in settings, writes an audit diff and validates mode', async () => {
    await pool.query('select admin_update_settings($1, $2::jsonb, $3, $4::text)', [
      C,
      '{}',
      OWNER,
      'bd_fiscal',
    ]);
    let row = await pool.query<{ fiscal_year_mode: string }>(
      'select fiscal_year_mode from app_settings where center_id = $1',
      [C],
    );
    expect(row.rows[0]!.fiscal_year_mode).toBe('bd_fiscal');

    const audit = await pool.query<{
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }>(
      `select before, after from audit_log
       where center_id = $1 and action = 'app_settings.update'
       order by id desc limit 1`,
      [C],
    );
    expect(audit.rows[0]!.before.fiscal_year_mode).toBe('calendar');
    expect(audit.rows[0]!.after.fiscal_year_mode).toBe('bd_fiscal');

    // The settings JSONB key is also accepted with the three-argument call.
    await pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
      C,
      JSON.stringify({ fiscal_year_mode: 'calendar' }),
      OWNER,
    ]);
    row = await pool.query<{ fiscal_year_mode: string }>(
      'select fiscal_year_mode from app_settings where center_id = $1',
      [C],
    );
    expect(row.rows[0]!.fiscal_year_mode).toBe('calendar');

    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3, $4::text)', [
        C,
        '{}',
        OWNER,
        'lunar',
      ]),
    ).rejects.toThrow(/422 invalid_fiscal_year_mode/);
    await expect(
      pool.query('select admin_update_settings($1, $2::jsonb, $3)', [
        C,
        JSON.stringify({ fiscal_year_mode: 'lunar' }),
        OWNER,
      ]),
    ).rejects.toThrow(/422 invalid_fiscal_year_mode/);

    // Existing Plan 025 validations still hold.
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
        JSON.stringify({ unknown_key: 1 }),
        OWNER,
      ]),
    ).rejects.toThrow(/400 unknown_settings_key/);

    // Platform seat is admitted.
    await pool.query('select admin_update_settings($1, $2::jsonb, $3, $4::text)', [
      C,
      '{}',
      SUPER,
      'bd_fiscal',
    ]);
    await pool.query('select admin_update_settings($1, $2::jsonb, $3, $4::text)', [
      C,
      '{}',
      OWNER,
      'calendar',
    ]);
  });
});
