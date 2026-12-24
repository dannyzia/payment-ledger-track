import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-129 — Plan 026 Step 2 API surface: expense heads, expenses,
 * request-void/void/supersede, extended payables/settings/sync pull.
 *
 * The Supabase client, auth context and DB pool are process-boundary fakes; the
 * route handlers, Zod schemas, assurance and serializers are the shipped ones.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HEAD_A = '55555555-5555-4555-8555-555555555555';
const HEAD_B = '55555555-5555-4555-8555-555555555556';
const METHOD_ID = '77777777-7777-4777-8777-777777777777';
const METHOD_B = '77777777-7777-4777-8777-777777777778';
const EXPENSE_ID = '66666666-6666-4666-8666-666666666666';
const ORIGINAL_ID = '66666666-6666-4666-8666-666666666661';
const REPLACEMENT_ID = '66666666-6666-4666-8666-666666666662';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin';
type Row = Record<string, unknown>;
type RpcResult = { data: unknown; error: { message: string } | null };

let callerRole: Role = 'owner';
let callerCenterId: string | null = CENTER_A;
let callerActive = true;
let callerAal: 'aal1' | 'aal2' | null = 'aal2';
let tables: Record<string, Row[]> = {};
let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let rpcData: Record<string, unknown> = {};
let rpcErrors: Record<string, string | null> = {};
let dbCalls = 0;
let ipCounter = 0;

interface FakeQuery {
  select(columns?: string): FakeQuery;
  eq(column: string, value: unknown): FakeQuery;
  order(column: string, options?: { ascending?: boolean }): FakeQuery;
  limit(count: number): FakeQuery;
  maybeSingle(): Promise<{ data: Row | null; error: { message: string } | null }>;
  single(): Promise<{ data: Row | null; error: { message: string } | null }>;
  then(
    onFulfilled?: ((value: { data: Row[]; error: null }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown>;
}

function tableBuilder(table: string): FakeQuery {
  const filters: Array<(row: Row) => boolean> = [];
  const orders: Array<{ column: string; ascending: boolean }> = [];
  let limitCount: number | null = null;

  const resolveRows = (): Row[] => {
    let rows = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
    for (const order of [...orders].reverse()) {
      rows = [...rows].sort((left, right) => {
        const a = String(left[order.column] ?? '');
        const b = String(right[order.column] ?? '');
        if (a === b) return 0;
        const comparison = a < b ? -1 : 1;
        return order.ascending ? comparison : -comparison;
      });
    }
    if (limitCount !== null) rows = rows.slice(0, limitCount);
    return rows;
  };

  const chain: FakeQuery = {
    select: () => chain,
    eq: (column, value) => {
      filters.push((row) => row[column] === value);
      return chain;
    },
    order: (column, options) => {
      orders.push({ column, ascending: options?.ascending !== false });
      return chain;
    },
    limit: (count) => {
      limitCount = count;
      return chain;
    },
    maybeSingle: async () => ({ data: resolveRows()[0] ?? null, error: null }),
    single: async () => ({ data: resolveRows()[0] ?? null, error: null }),
    then: (onFulfilled, onRejected) =>
      Promise.resolve({ data: resolveRows(), error: null }).then(onFulfilled, onRejected),
  };
  return chain;
}

const fakeClient = {
  from: (table: string) => {
    dbCalls += 1;
    return tableBuilder(table);
  },
  rpc: async (name: string, args: Record<string, unknown>): Promise<RpcResult> => {
    rpcCalls.push({ name, args });
    const message = rpcErrors[name];
    if (message) return { data: null, error: { message } };
    if (name in rpcData) return { data: rpcData[name], error: null };
    return { data: null, error: null };
  },
};

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));

vi.mock('$lib/server/auth', () => ({
  getCallerContext: async () => ({
    userId: USER_ID,
    role: callerRole,
    centerId: callerCenterId,
    active: callerActive,
    capabilities: new Set<string>(),
    aal: callerAal,
  }),
  requireRole: (caller: { active: boolean; role: Role }, allowed: Role[]): void => {
    if (!caller.active) {
      throw Object.assign(new Error('user_deactivated'), {
        status: 403,
        body: { message: 'user_deactivated' },
      });
    }
    if (!allowed.includes(caller.role)) {
      throw Object.assign(new Error('unauthorized'), {
        status: 403,
        body: { message: 'unauthorized' },
      });
    }
  },
}));

vi.mock('$lib/server/db', () => ({
  getDbPool: () => ({
    query: async (sql: string) => {
      dbCalls += 1;
      if (sql.includes('current_seq')) return { rows: [{ current_seq: '0' }] };
      return { rows: [] };
    },
  }),
}));

const headsRoute = await import('../../src/routes/api/v1/admin/expense-heads/+server');
const expensesRoute = await import('../../src/routes/api/v1/expenses/+server');
const requestVoidRoute = await import('../../src/routes/api/v1/expenses/[id]/request-void/+server');
const voidRoute = await import('../../src/routes/api/v1/expenses/[id]/void/+server');
const supersedeRoute = await import('../../src/routes/api/v1/expenses/[id]/supersede/+server');
const payablesRoute = await import('../../src/routes/api/v1/admin/payables/+server');
const settingsRoute = await import('../../src/routes/api/v1/admin/settings/+server');
const pullRoute = await import('../../src/routes/api/v1/sync/pull/+server');

function apiEvent(
  path: string,
  method: string,
  options: {
    body?: unknown;
    rawBody?: string;
    params?: Record<string, string>;
  } = {},
): RequestEvent {
  ipCounter += 1;
  const ip = `10.0.0.${ipCounter}`;
  const url = new URL(`http://localhost${path}`);
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' } };
  if (options.rawBody !== undefined) {
    init.body = options.rawBody;
  } else if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }
  return {
    request: new Request(url, init),
    url,
    params: options.params ?? {},
    locals: {},
    getClientAddress: () => ip,
  } as unknown as RequestEvent;
}

async function call(
  handler: (event: RequestEvent) => Promise<Response> | Response,
  event: RequestEvent,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  try {
    const response = await handler(event);
    let body: Record<string, unknown> | null = null;
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch (err) {
    const httpError = err as { status?: number; body?: { message?: string } };
    if (typeof httpError.status === 'number') {
      return { status: httpError.status, body: { error: httpError.body?.message } };
    }
    throw err;
  }
}

function headRow(overrides: Row = {}): Row {
  return {
    id: HEAD_A,
    center_id: CENTER_A,
    code: 'rent',
    name: 'Rent',
    sort_order: 10,
    active: true,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function expenseRow(overrides: Row = {}): Row {
  return {
    id: EXPENSE_ID,
    center_id: CENTER_A,
    expense_number: 9,
    expense_head_id: HEAD_A,
    entry_date: '2026-12-10',
    amount_poisha: '100000',
    vat_poisha: '0',
    method_id: METHOD_ID,
    rate_profile_id: 'rp-1',
    charge_bp: 115,
    charge_poisha: '1150',
    total_outflow_poisha: '101150',
    remark: 'Rent',
    txn_ref: 'TXN-1',
    status: 'active',
    void_requested_by: null,
    void_requested_at: null,
    void_request_reason: null,
    voided_by: null,
    voided_at: null,
    void_reason: null,
    supersedes_id: null,
    superseded_at: null,
    created_by: USER_ID,
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function baseTables(): Record<string, Row[]> {
  return {
    expense_heads: [],
    expense_entries: [],
    payment_methods: [],
    payables: [],
    app_settings: [
      {
        center_id: CENTER_A,
        net_label: 'Net',
        reconcile_tolerance_poisha: 100,
        fee_upcoming_notice_day: 20,
        fee_last_payment_day: 10,
        fiscal_year_mode: 'calendar',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    devices: [{ revoked: false }],
    rate_profiles: [],
    fee_heads: [],
    fee_head_rates: [],
    students: [],
    fee_dues: [],
    message_templates: [],
    communication_log: [],
    profiles: [],
    settlements: [],
    settlement_payments: [],
    statements: [],
    statement_payables: [],
    month_closes: [],
    sync_ops: [],
  };
}

beforeEach(() => {
  callerRole = 'owner';
  callerCenterId = CENTER_A;
  callerActive = true;
  callerAal = 'aal2';
  tables = baseTables();
  rpcCalls = [];
  rpcData = {};
  rpcErrors = {};
  dbCalls = 0;
});

function expectNoRawPoishaKeys(value: Record<string, unknown>): void {
  for (const key of [
    'amount_poisha',
    'vat_poisha',
    'charge_poisha',
    'total_outflow_poisha',
    'expense_number',
  ]) {
    expect(key in value).toBe(false);
  }
}

describe('GET/POST/PATCH /api/v1/admin/expense-heads', () => {
  it('GET returns center heads ordered by sort_order then name with camel fields', async () => {
    tables.expense_heads = [
      headRow({ id: 'h-z', center_id: CENTER_A, code: 'zulu', name: 'Zulu', sort_order: 20 }),
      headRow({ id: 'h-a', center_id: CENTER_A, code: 'alpha', name: 'Alpha', sort_order: 20 }),
      headRow({ id: 'h-m', center_id: CENTER_A, code: 'misc', name: 'Misc', sort_order: 10 }),
      headRow({ id: 'h-b', center_id: CENTER_B, code: 'other', name: 'Other', sort_order: 1 }),
    ];
    callerRole = 'staff';

    const result = await call(
      headsRoute.GET,
      apiEvent(`/api/v1/admin/expense-heads?centerId=${CENTER_B}`, 'GET'),
    );

    expect(result.status).toBe(200);
    const heads = result.body?.heads as Array<Record<string, unknown>>;
    expect(heads.map((head) => head.name)).toEqual(['Misc', 'Alpha', 'Zulu']);
    expect(heads[0]).toEqual({
      id: 'h-m',
      centerId: CENTER_A,
      code: 'misc',
      name: 'Misc',
      sortOrder: 10,
      active: true,
    });
    expect(JSON.stringify(result.body)).not.toContain('h-b');
    expect(JSON.stringify(result.body)).not.toContain('sort_order');
  });

  it('GET lets an aal2 super_admin read the requested center', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    tables.expense_heads = [headRow({ id: 'h-b', center_id: CENTER_B, name: 'Other Rent' })];

    const result = await call(
      headsRoute.GET,
      apiEvent(`/api/v1/admin/expense-heads?centerId=${CENTER_B}`, 'GET'),
    );

    expect(result.status).toBe(200);
    const heads = result.body?.heads as Array<Record<string, unknown>>;
    expect(heads).toHaveLength(1);
    expect(heads[0]?.centerId).toBe(CENTER_B);
  });

  it('GET requires a valid centerId for super_admin after assurance', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    const missing = await call(headsRoute.GET, apiEvent('/api/v1/admin/expense-heads', 'GET'));
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: 'missing_center_id' });

    const invalid = await call(
      headsRoute.GET,
      apiEvent('/api/v1/admin/expense-heads?centerId=bad', 'GET'),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'missing_center_id' });
  });

  it('POST creates a head as admin, ignores a body centerId for center roles and serializes the head', async () => {
    callerRole = 'admin';
    rpcData.admin_manage_expense_head = headRow({
      id: 'h-new',
      code: 'marketing',
      name: 'Marketing',
      sort_order: 50,
    });

    const result = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', {
        body: {
          code: 'marketing',
          name: 'Marketing',
          sortOrder: 50,
          active: true,
          centerId: CENTER_B,
        },
      }),
    );

    expect(result.status).toBe(201);
    expect(result.body?.head).toMatchObject({
      id: 'h-new',
      centerId: CENTER_A,
      code: 'marketing',
      name: 'Marketing',
      sortOrder: 50,
      active: true,
    });
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_expense_head',
        args: {
          p_actor_id: USER_ID,
          p_center_id: CENTER_A,
          p_action: 'create',
          p_head_id: null,
          p_code: 'marketing',
          p_name: 'Marketing',
          p_sort_order: 50,
          p_active: true,
        },
      },
    ]);
  });

  it('POST lets an aal2 super_admin create in the requested center', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    rpcData.admin_manage_expense_head = headRow({
      id: 'h-b',
      center_id: CENTER_B,
      code: 'wasa',
      name: 'WASA Bill',
    });

    const result = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', {
        body: { code: 'wasa', name: 'WASA Bill', centerId: CENTER_B },
      }),
    );

    expect(result.status).toBe(201);
    expect(rpcCalls[0]?.args.p_center_id).toBe(CENTER_B);
  });

  it('PATCH forwards update and toggle actions and maps RPC errors', async () => {
    callerRole = 'owner';
    rpcData.admin_manage_expense_head = headRow({ active: false });

    const toggled = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'toggle', headId: HEAD_A },
      }),
    );
    expect(toggled.status).toBe(200);
    expect(toggled.body?.head).toMatchObject({ id: HEAD_A, active: false, sortOrder: 10 });
    expect(rpcCalls[0]?.args).toMatchObject({
      p_action: 'toggle',
      p_head_id: HEAD_A,
      p_code: null,
      p_name: null,
      p_sort_order: null,
      p_active: null,
    });

    rpcCalls = [];
    const updated = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'update', headId: HEAD_A, name: 'Rent 2', sortOrder: 15, active: true },
      }),
    );
    expect(updated.status).toBe(200);
    expect(rpcCalls[0]?.args).toMatchObject({
      p_action: 'update',
      p_name: 'Rent 2',
      p_sort_order: 15,
      p_active: true,
    });

    rpcErrors.admin_manage_expense_head = '409 expense_head_exists';
    const conflict = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'update', headId: HEAD_A, name: 'Dup' },
      }),
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body).toEqual({ error: '409 expense_head_exists' });

    rpcErrors.admin_manage_expense_head = '404 expense_head_not_found';
    const missing = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'toggle', headId: HEAD_A },
      }),
    );
    expect(missing.status).toBe(404);
  });

  it('POST/PATCH reject malformed JSON and invalid payloads with 400', async () => {
    const badJson = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', { rawBody: '{bad' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badPayload = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', { body: { code: '', name: 'X' } }),
    );
    expect(badPayload.status).toBe(400);
    expect(badPayload.body?.error).toBe('invalid_payload');

    const badAction = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'delete', headId: HEAD_A },
      }),
    );
    expect(badAction.status).toBe(400);
    expect(badAction.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('refuses staff on head mutations with 403 and calls no RPC', async () => {
    callerRole = 'staff';
    const create = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', {
        body: { code: 'rent', name: 'Rent' },
      }),
    );
    expect(create.status).toBe(403);
    const patch = await call(
      headsRoute.PATCH,
      apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
        body: { action: 'toggle', headId: HEAD_A },
      }),
    );
    expect(patch.status).toBe(403);
    expect(rpcCalls).toEqual([]);
  });
});

describe('GET/POST /api/v1/expenses', () => {
  it('GET lists center expenses with string poisha, joined names and month/date filters', async () => {
    tables.expense_heads = [
      headRow(),
      headRow({ id: HEAD_B, center_id: CENTER_B, code: 'other', name: 'Other' }),
    ];
    tables.payment_methods = [
      { id: METHOD_ID, center_id: CENTER_A, code: 'bkash', name: 'bKash' },
      { id: METHOD_B, center_id: CENTER_B, code: 'cash', name: 'Cash' },
    ];
    tables.expense_entries = [
      expenseRow({
        id: 'exp-dec',
        amount_poisha: '9007199254740993',
        vat_poisha: '5000',
        charge_bp: 115,
        charge_poisha: '1150',
        total_outflow_poisha: '9007199254742143',
        expense_number: 12,
      }),
      expenseRow({
        id: 'exp-nov',
        entry_date: '2026-11-05',
        amount_poisha: 20000,
        expense_number: 11,
        remark: 'November rent',
      }),
      expenseRow({
        id: 'exp-b',
        center_id: CENTER_B,
        amount_poisha: '100',
        expense_number: 1,
      }),
    ];
    callerRole = 'staff';

    const result = await call(
      expensesRoute.GET,
      apiEvent(`/api/v1/expenses?month=2026-12&centerId=${CENTER_B}`, 'GET'),
    );

    expect(result.status).toBe(200);
    const expenses = result.body?.expenses as Array<Record<string, unknown>>;
    expect(expenses).toHaveLength(1);
    const row = expenses[0]!;
    expectNoRawPoishaKeys(row);
    expect(row).toMatchObject({
      id: 'exp-dec',
      centerId: CENTER_A,
      expenseNumber: '12',
      amountPoisha: '9007199254740993',
      vatPoisha: '5000',
      chargeBp: 115,
      chargePoisha: '1150',
      totalOutflowPoisha: '9007199254742143',
      expenseHeadName: 'Rent',
      expenseHeadCode: 'rent',
      methodName: 'bKash',
      methodCode: 'bkash',
    });
    expect(typeof row.amountPoisha).toBe('string');
    expect(typeof row.expenseNumber).toBe('string');
    expect(JSON.stringify(result.body)).not.toContain('exp-b');

    const fromTo = await call(
      expensesRoute.GET,
      apiEvent('/api/v1/expenses?from=2026-11-01&to=2026-11-30', 'GET'),
    );
    expect(fromTo.status).toBe(200);
    const novRows = fromTo.body?.expenses as Array<Record<string, unknown>>;
    expect(novRows.map((entry) => entry.id)).toEqual(['exp-nov']);
    expect(novRows[0]?.amountPoisha).toBe('20000');
    expect(typeof novRows[0]?.amountPoisha).toBe('string');
  });

  it('GET rejects malformed filters and requires centerId for super_admin after assurance', async () => {
    const invalidMonth = await call(
      expensesRoute.GET,
      apiEvent('/api/v1/expenses?month=2026-13', 'GET'),
    );
    expect(invalidMonth.status).toBe(400);
    expect(invalidMonth.body).toEqual({ error: 'invalid_month' });

    const invalidDate = await call(
      expensesRoute.GET,
      apiEvent('/api/v1/expenses?from=2026-1-1', 'GET'),
    );
    expect(invalidDate.status).toBe(400);
    expect(invalidDate.body).toEqual({ error: 'invalid_date' });

    const invalidRange = await call(
      expensesRoute.GET,
      apiEvent('/api/v1/expenses?from=2026-12-10&to=2026-12-01', 'GET'),
    );
    expect(invalidRange.status).toBe(400);
    expect(invalidRange.body).toEqual({ error: 'invalid_date_range' });

    callerRole = 'super_admin';
    callerCenterId = null;
    const missing = await call(expensesRoute.GET, apiEvent('/api/v1/expenses', 'GET'));
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: 'missing_center_id' });
  });

  it('GET lets an aal2 super_admin read the requested center', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    tables.expense_entries = [
      expenseRow({ id: 'exp-b', center_id: CENTER_B, amount_poisha: '500' }),
    ];

    const result = await call(
      expensesRoute.GET,
      apiEvent(`/api/v1/expenses?centerId=${CENTER_B}`, 'GET'),
    );

    expect(result.status).toBe(200);
    const expenses = result.body?.expenses as Array<Record<string, unknown>>;
    expect(expenses.map((entry) => entry.id)).toEqual(['exp-b']);
    expect(expenses[0]?.amountPoisha).toBe('500');
  });

  it('POST creates an expense as staff, serializes poisha and expense_number as strings', async () => {
    callerRole = 'staff';
    rpcData.rpc_create_expense = {
      duplicate: false,
      expense: expenseRow({
        id: EXPENSE_ID,
        expense_number: 9,
        amount_poisha: 100000,
        charge_poisha: '1150',
        total_outflow_poisha: '101150',
        remark: 'Rent',
        txn_ref: 'TXN-1',
      }),
    };

    const result = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', {
        body: {
          id: EXPENSE_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-10',
          amountPoisha: '100000',
          methodId: METHOD_ID,
          remark: '  Rent  ',
          txnRef: ' txn-1 ',
          centerId: CENTER_B,
        },
      }),
    );

    expect(result.status).toBe(201);
    expect(result.body?.duplicate).toBe(false);
    const expense = result.body?.expense as Record<string, unknown>;
    expectNoRawPoishaKeys(expense);
    expect(expense).toMatchObject({
      id: EXPENSE_ID,
      centerId: CENTER_A,
      expenseNumber: '9',
      amountPoisha: '100000',
      vatPoisha: '0',
      chargeBp: 115,
      chargePoisha: '1150',
      totalOutflowPoisha: '101150',
      remark: 'Rent',
      txnRef: 'TXN-1',
    });
    expect(typeof expense.amountPoisha).toBe('string');
    expect(typeof expense.expenseNumber).toBe('string');

    expect(rpcCalls).toEqual([
      {
        name: 'rpc_create_expense',
        args: {
          p_center_id: CENTER_A,
          p_actor_id: USER_ID,
          p_id: EXPENSE_ID,
          p_expense_head_id: HEAD_A,
          p_entry_date: '2026-12-10',
          p_amount_poisha: '100000',
          p_vat_poisha: '0',
          p_method_id: METHOD_ID,
          p_remark: 'Rent',
          p_txn_ref: 'txn-1',
        },
      },
    ]);
  });

  it('POST returns 200 with duplicate true for an idempotent replay and forwards vat/txnRef null', async () => {
    rpcData.rpc_create_expense = {
      duplicate: true,
      expense: expenseRow({ id: EXPENSE_ID, expense_number: 3 }),
    };

    const result = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', {
        body: {
          id: EXPENSE_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-10',
          amountPoisha: '100000',
          vatPoisha: '5000',
          methodId: METHOD_ID,
          remark: 'Rent',
        },
      }),
    );

    expect(result.status).toBe(200);
    expect(result.body?.duplicate).toBe(true);
    expect(rpcCalls[0]?.args).toMatchObject({
      p_vat_poisha: '5000',
      p_txn_ref: null,
    });
  });

  it('POST lets an aal2 super_admin create in the requested center', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    rpcData.rpc_create_expense = { duplicate: false, expense: expenseRow({ center_id: CENTER_B }) };

    const result = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', {
        body: {
          id: EXPENSE_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-10',
          amountPoisha: '100000',
          methodId: METHOD_ID,
          remark: 'Rent',
          centerId: CENTER_B,
        },
      }),
    );

    expect(result.status).toBe(201);
    expect(rpcCalls[0]?.args.p_center_id).toBe(CENTER_B);
  });

  it('POST guards malformed JSON, poisha strings, payload fields and RPC errors', async () => {
    const badJson = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', { rawBody: '{nope' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badAmount = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', {
        body: {
          id: EXPENSE_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-10',
          amountPoisha: '12.34',
          methodId: METHOD_ID,
          remark: 'Rent',
        },
      }),
    );
    expect(badAmount.status).toBe(400);
    expect(badAmount.body?.error).toBe('invalid_payload');

    const emptyRemark = await call(
      expensesRoute.POST,
      apiEvent('/api/v1/expenses', 'POST', {
        body: {
          id: EXPENSE_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-10',
          amountPoisha: '100000',
          methodId: METHOD_ID,
          remark: '   ',
        },
      }),
    );
    expect(emptyRemark.status).toBe(400);

    const cases: Array<[string, number]> = [
      ['409 month_closed', 409],
      ['422 invalid_expense_head', 422],
      ['422 missing_txn_ref', 422],
      ['403 center_archived', 403],
      ['404 something_missing', 404],
    ];
    for (const [message, status] of cases) {
      rpcErrors.rpc_create_expense = message;
      const result = await call(
        expensesRoute.POST,
        apiEvent('/api/v1/expenses', 'POST', {
          body: {
            id: EXPENSE_ID,
            expenseHeadId: HEAD_A,
            entryDate: '2026-12-10',
            amountPoisha: '100000',
            methodId: METHOD_ID,
            remark: 'Rent',
          },
        }),
      );
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: message });
    }
  });
});

describe('POST /api/v1/expenses/[id]/request-void, void and supersede', () => {
  it('request-void lets staff submit a reason and serializes the returned expense', async () => {
    callerRole = 'staff';
    rpcData.rpc_request_void_expense = {
      expense: expenseRow({
        void_requested_by: USER_ID,
        void_request_reason: 'Keyed twice',
      }),
    };

    const result = await call(
      requestVoidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/request-void`, 'POST', {
        params: { id: EXPENSE_ID },
        body: { reason: '  Keyed twice  ', centerId: CENTER_B },
      }),
    );

    expect(result.status).toBe(200);
    const expense = result.body?.expense as Record<string, unknown>;
    expectNoRawPoishaKeys(expense);
    expect(expense).toMatchObject({
      id: EXPENSE_ID,
      expenseNumber: '9',
      amountPoisha: '100000',
      voidRequestedBy: USER_ID,
      voidRequestReason: 'Keyed twice',
    });
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_request_void_expense',
        args: {
          p_center_id: CENTER_A,
          p_actor_id: USER_ID,
          p_expense_id: EXPENSE_ID,
          p_reason: 'Keyed twice',
        },
      },
    ]);
  });

  it('request-void validates id, JSON and reason and maps RPC errors', async () => {
    const badId = await call(
      requestVoidRoute.POST,
      apiEvent('/api/v1/expenses/not-a-uuid/request-void', 'POST', {
        params: { id: 'not-a-uuid' },
        body: { reason: 'Dup' },
      }),
    );
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'invalid_id' });

    const badJson = await call(
      requestVoidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/request-void`, 'POST', {
        params: { id: EXPENSE_ID },
        rawBody: '<xml',
      }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const emptyReason = await call(
      requestVoidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/request-void`, 'POST', {
        params: { id: EXPENSE_ID },
        body: { reason: '   ' },
      }),
    );
    expect(emptyReason.status).toBe(400);
    expect(emptyReason.body?.error).toBe('invalid_payload');

    const cases: Array<[string, number]> = [
      ['403 unauthorized', 403],
      ['404 expense_not_found', 404],
      ['409 month_closed', 409],
      ['409 expense_not_active', 409],
      ['422 reason_required', 422],
    ];
    for (const [message, status] of cases) {
      rpcErrors.rpc_request_void_expense = message;
      const result = await call(
        requestVoidRoute.POST,
        apiEvent(`/api/v1/expenses/${EXPENSE_ID}/request-void`, 'POST', {
          params: { id: EXPENSE_ID },
          body: { reason: 'Dup' },
        }),
      );
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: message });
    }
  });

  it('void lets admin void an expense, refuses staff and maps errors', async () => {
    callerRole = 'admin';
    rpcData.rpc_void_expense = {
      expense: expenseRow({
        status: 'voided',
        voided_by: USER_ID,
        void_reason: 'Approved duplicate',
        voided_at: '2026-12-11T00:00:00.000Z',
      }),
    };

    const result = await call(
      voidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
        params: { id: EXPENSE_ID },
        body: { reason: 'Approved duplicate' },
      }),
    );

    expect(result.status).toBe(200);
    const expense = result.body?.expense as Record<string, unknown>;
    expectNoRawPoishaKeys(expense);
    expect(expense).toMatchObject({
      id: EXPENSE_ID,
      status: 'voided',
      voidedBy: USER_ID,
      voidReason: 'Approved duplicate',
    });
    expect(rpcCalls[0]).toEqual({
      name: 'rpc_void_expense',
      args: {
        p_center_id: CENTER_A,
        p_actor_id: USER_ID,
        p_expense_id: EXPENSE_ID,
        p_reason: 'Approved duplicate',
      },
    });

    callerRole = 'staff';
    rpcCalls = [];
    const refused = await call(
      voidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
        params: { id: EXPENSE_ID },
        body: { reason: 'Approved duplicate' },
      }),
    );
    expect(refused.status).toBe(403);
    expect(rpcCalls).toEqual([]);

    callerRole = 'owner';
    const badId = await call(
      voidRoute.POST,
      apiEvent('/api/v1/expenses/nope/void', 'POST', {
        params: { id: 'nope' },
        body: { reason: 'Dup' },
      }),
    );
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'invalid_id' });

    const badJson = await call(
      voidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
        params: { id: EXPENSE_ID },
        rawBody: '{oops',
      }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const emptyReason = await call(
      voidRoute.POST,
      apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
        params: { id: EXPENSE_ID },
        body: { reason: '' },
      }),
    );
    expect(emptyReason.status).toBe(400);

    for (const [message, status] of [
      ['404 expense_not_found', 404],
      ['409 month_closed', 409],
      ['409 expense_not_active', 409],
      ['403 unauthorized', 403],
    ] as Array<[string, number]>) {
      rpcErrors.rpc_void_expense = message;
      const failed = await call(
        voidRoute.POST,
        apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
          params: { id: EXPENSE_ID },
          body: { reason: 'Dup' },
        }),
      );
      expect(failed.status).toBe(status);
      expect(failed.body).toEqual({ error: message });
    }
  });

  it('supersede lets owner replace an expense, refuses staff and returns both serialized rows', async () => {
    callerRole = 'owner';
    rpcData.rpc_supersede_expense = {
      original: expenseRow({
        id: ORIGINAL_ID,
        status: 'superseded',
        superseded_at: '2026-12-11T00:00:00.000Z',
      }),
      replacement: expenseRow({
        id: REPLACEMENT_ID,
        expense_number: 10,
        amount_poisha: 200000,
        vat_poisha: '5000',
        charge_poisha: '2300',
        total_outflow_poisha: '202300',
        remark: 'Corrected',
        txn_ref: null,
        supersedes_id: ORIGINAL_ID,
      }),
    };

    const result = await call(
      supersedeRoute.POST,
      apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
        params: { id: ORIGINAL_ID },
        body: {
          newId: REPLACEMENT_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-11',
          amountPoisha: '200000',
          vatPoisha: '5000',
          methodId: METHOD_ID,
          remark: '  Corrected  ',
          txnRef: null,
          centerId: CENTER_B,
        },
      }),
    );

    expect(result.status).toBe(200);
    const original = result.body?.original as Record<string, unknown>;
    const replacement = result.body?.replacement as Record<string, unknown>;
    expectNoRawPoishaKeys(original);
    expectNoRawPoishaKeys(replacement);
    expect(original).toMatchObject({
      id: ORIGINAL_ID,
      status: 'superseded',
      supersededAt: '2026-12-11T00:00:00.000Z',
    });
    expect(replacement).toMatchObject({
      id: REPLACEMENT_ID,
      expenseNumber: '10',
      amountPoisha: '200000',
      vatPoisha: '5000',
      chargePoisha: '2300',
      totalOutflowPoisha: '202300',
      remark: 'Corrected',
      txnRef: null,
      supersedesId: ORIGINAL_ID,
    });
    expect(rpcCalls[0]).toEqual({
      name: 'rpc_supersede_expense',
      args: {
        p_center_id: CENTER_A,
        p_actor_id: USER_ID,
        p_original_expense_id: ORIGINAL_ID,
        p_new_id: REPLACEMENT_ID,
        p_expense_head_id: HEAD_A,
        p_entry_date: '2026-12-11',
        p_amount_poisha: '200000',
        p_vat_poisha: '5000',
        p_method_id: METHOD_ID,
        p_remark: 'Corrected',
        p_txn_ref: null,
      },
    });

    callerRole = 'staff';
    rpcCalls = [];
    const refused = await call(
      supersedeRoute.POST,
      apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
        params: { id: ORIGINAL_ID },
        body: {
          newId: REPLACEMENT_ID,
          expenseHeadId: HEAD_A,
          entryDate: '2026-12-11',
          amountPoisha: '200000',
          methodId: METHOD_ID,
          remark: 'Corrected',
        },
      }),
    );
    expect(refused.status).toBe(403);
    expect(rpcCalls).toEqual([]);

    callerRole = 'admin';
    const badId = await call(
      supersedeRoute.POST,
      apiEvent('/api/v1/expenses/bad/supersede', 'POST', {
        params: { id: 'bad' },
        body: {},
      }),
    );
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'invalid_id' });

    const badJson = await call(
      supersedeRoute.POST,
      apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
        params: { id: ORIGINAL_ID },
        rawBody: '{bad',
      }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badBody = await call(
      supersedeRoute.POST,
      apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
        params: { id: ORIGINAL_ID },
        body: { expenseHeadId: HEAD_A },
      }),
    );
    expect(badBody.status).toBe(400);
    expect(badBody.body?.error).toBe('invalid_payload');

    for (const [message, status] of [
      ['404 expense_not_found', 404],
      ['409 month_closed', 409],
      ['409 expense_not_active', 409],
      ['422 invalid_expense_head', 422],
    ] as Array<[string, number]>) {
      rpcErrors.rpc_supersede_expense = message;
      const failed = await call(
        supersedeRoute.POST,
        apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
          params: { id: ORIGINAL_ID },
          body: {
            newId: REPLACEMENT_ID,
            expenseHeadId: HEAD_A,
            entryDate: '2026-12-11',
            amountPoisha: '200000',
            methodId: METHOD_ID,
            remark: 'Corrected',
          },
        }),
      );
      expect(failed.status).toBe(status);
      expect(failed.body).toEqual({ error: message });
    }
  });
});

describe('super_admin assurance and role matrix on all new handlers', () => {
  const handlers: Array<{
    name: string;
    invoke: () => Promise<{ status: number; body: Record<string, unknown> | null }>;
  }> = [
    {
      name: 'GET expense-heads',
      invoke: () =>
        call(headsRoute.GET, apiEvent(`/api/v1/admin/expense-heads?centerId=${CENTER_B}`, 'GET')),
    },
    {
      name: 'POST expense-heads',
      invoke: () =>
        call(
          headsRoute.POST,
          apiEvent('/api/v1/admin/expense-heads', 'POST', {
            body: { code: 'rent', name: 'Rent', centerId: CENTER_B },
          }),
        ),
    },
    {
      name: 'PATCH expense-heads',
      invoke: () =>
        call(
          headsRoute.PATCH,
          apiEvent('/api/v1/admin/expense-heads', 'PATCH', {
            body: { action: 'toggle', headId: HEAD_A, centerId: CENTER_B },
          }),
        ),
    },
    {
      name: 'GET expenses',
      invoke: () =>
        call(expensesRoute.GET, apiEvent(`/api/v1/expenses?centerId=${CENTER_B}`, 'GET')),
    },
    {
      name: 'POST expenses',
      invoke: () =>
        call(
          expensesRoute.POST,
          apiEvent('/api/v1/expenses', 'POST', {
            body: {
              id: EXPENSE_ID,
              expenseHeadId: HEAD_A,
              entryDate: '2026-12-10',
              amountPoisha: '100000',
              methodId: METHOD_ID,
              remark: 'Rent',
              centerId: CENTER_B,
            },
          }),
        ),
    },
    {
      name: 'POST request-void',
      invoke: () =>
        call(
          requestVoidRoute.POST,
          apiEvent(`/api/v1/expenses/${EXPENSE_ID}/request-void`, 'POST', {
            params: { id: EXPENSE_ID },
            body: { reason: 'Dup', centerId: CENTER_B },
          }),
        ),
    },
    {
      name: 'POST void',
      invoke: () =>
        call(
          voidRoute.POST,
          apiEvent(`/api/v1/expenses/${EXPENSE_ID}/void`, 'POST', {
            params: { id: EXPENSE_ID },
            body: { reason: 'Dup', centerId: CENTER_B },
          }),
        ),
    },
    {
      name: 'POST supersede',
      invoke: () =>
        call(
          supersedeRoute.POST,
          apiEvent(`/api/v1/expenses/${ORIGINAL_ID}/supersede`, 'POST', {
            params: { id: ORIGINAL_ID },
            body: {
              newId: REPLACEMENT_ID,
              expenseHeadId: HEAD_A,
              entryDate: '2026-12-11',
              amountPoisha: '200000',
              methodId: METHOD_ID,
              remark: 'Corrected',
              centerId: CENTER_B,
            },
          }),
        ),
    },
  ];

  for (const entry of handlers) {
    it(`rejects super_admin at aal1 or missing aal with 403 and zero DB/RPC calls on ${entry.name}`, async () => {
      callerRole = 'super_admin';
      callerCenterId = null;
      for (const aal of ['aal1', null] as const) {
        callerAal = aal;
        rpcCalls = [];
        dbCalls = 0;
        const result = await entry.invoke();
        expect(result.status).toBe(403);
        expect(result.body).toEqual({ error: 'assurance_required' });
        expect(rpcCalls).toEqual([]);
        expect(dbCalls).toBe(0);
      }
    });

    it(`allows super_admin at aal2 on ${entry.name}`, async () => {
      callerRole = 'super_admin';
      callerCenterId = null;
      callerAal = 'aal2';
      const result = await entry.invoke();
      expect(result.status).toBeLessThan(400);
      expect(result.status).not.toBe(403);
    });
  }

  it('allows center-scoped staff/admin/owner without aal2', async () => {
    callerRole = 'staff';
    callerAal = 'aal1';
    const read = await call(headsRoute.GET, apiEvent('/api/v1/admin/expense-heads', 'GET'));
    expect(read.status).toBe(200);
    const expenses = await call(expensesRoute.GET, apiEvent('/api/v1/expenses', 'GET'));
    expect(expenses.status).toBe(200);

    callerRole = 'admin';
    callerAal = null;
    rpcData.admin_manage_expense_head = headRow();
    const create = await call(
      headsRoute.POST,
      apiEvent('/api/v1/admin/expense-heads', 'POST', {
        body: { code: 'rent', name: 'Rent' },
      }),
    );
    expect(create.status).toBe(201);
  });
});

describe('extended admin payables, admin settings and sync pull', () => {
  it('POST /api/v1/admin/payables accepts kind commission and forces null method', async () => {
    callerRole = 'admin';
    rpcData.admin_manage_payable = 'pay-1';

    const result = await call(
      payablesRoute.POST,
      apiEvent('/api/v1/admin/payables', 'POST', {
        body: {
          code: 'commission_payable',
          name: 'BRAC Kumon Commission',
          kind: 'commission',
          method_id: METHOD_ID,
          due_day: 15,
          remind_days_before: 3,
          active: true,
        },
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls[0]).toMatchObject({
      name: 'admin_manage_payable',
      args: {
        p_center_id: CENTER_A,
        p_action: 'create',
        p_kind: 'commission',
        p_method_id: null,
        p_code: 'commission_payable',
        p_due_day: 15,
        p_remind_days_before: 3,
        p_active: true,
        p_actor_id: USER_ID,
      },
    });

    rpcCalls = [];
    const charge = await call(
      payablesRoute.POST,
      apiEvent('/api/v1/admin/payables', 'POST', {
        body: {
          code: 'bkash_charge_payable',
          name: 'bKash Charges',
          kind: 'method_charge',
          method_id: METHOD_ID,
          due_day: 10,
          active: true,
        },
      }),
    );
    expect(charge.status).toBe(200);
    expect(rpcCalls[0]?.args.p_method_id).toBe(METHOD_ID);
  });

  it('POST /api/v1/admin/payables returns 400 for malformed JSON without calling the RPC', async () => {
    callerRole = 'admin';

    const result = await call(
      payablesRoute.POST,
      apiEvent('/api/v1/admin/payables', 'POST', { rawBody: '{"name":' }),
    );

    expect(result.status).toBe(400);
    expect(result.body?.error).toBe('invalid_json');
    expect(rpcCalls).toEqual([]);
  });

  it('GET/PATCH /api/v1/admin/settings carries fiscal_year_mode', async () => {
    tables.app_settings = [
      {
        center_id: CENTER_A,
        net_label: 'Net',
        reconcile_tolerance_poisha: 100,
        fee_upcoming_notice_day: 20,
        fee_last_payment_day: 10,
        fiscal_year_mode: 'bd_fiscal',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ];

    const get = await call(settingsRoute.GET, apiEvent('/api/v1/admin/settings', 'GET'));
    expect(get.status).toBe(200);
    expect(get.body?.settings).toMatchObject({ fiscal_year_mode: 'bd_fiscal' });

    const patch = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', {
        body: {
          net_label: 'Net',
          reconcile_tolerance_poisha: 100,
          fiscal_year_mode: 'bd_fiscal',
        },
      }),
    );
    expect(patch.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_update_settings',
        args: {
          p_center_id: CENTER_A,
          p_settings: {
            net_label: 'Net',
            reconcile_tolerance_poisha: 100,
            fiscal_year_mode: 'bd_fiscal',
          },
          p_actor_id: USER_ID,
          p_fiscal_year_mode: 'bd_fiscal',
        },
      },
    ]);

    rpcCalls = [];
    const legacy = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', {
        body: { net_label: 'Net', reconcile_tolerance_poisha: 100 },
      }),
    );
    expect(legacy.status).toBe(200);
    expect(rpcCalls[0]).toEqual({
      name: 'admin_update_settings',
      args: {
        p_center_id: CENTER_A,
        p_settings: { net_label: 'Net', reconcile_tolerance_poisha: 100 },
        p_actor_id: USER_ID,
      },
    });

    rpcCalls = [];
    const invalid = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', {
        body: {
          net_label: 'Net',
          reconcile_tolerance_poisha: 100,
          fiscal_year_mode: 'lunar',
        },
      }),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('GET /api/v1/sync/pull delivers fiscal_year_mode, expenseHeads and expenseEntries scoped to the center', async () => {
    tables.expense_heads = [
      headRow(),
      headRow({ id: HEAD_B, center_id: CENTER_B, code: 'other', name: 'Other' }),
    ];
    tables.expense_entries = [
      expenseRow({
        id: 'exp-a',
        expense_number: 4,
        amount_poisha: '9007199254740993',
        vat_poisha: '100',
        charge_poisha: '1150',
        total_outflow_poisha: '9007199254741243',
      }),
      expenseRow({
        id: 'exp-b',
        center_id: CENTER_B,
        expense_number: 1,
        amount_poisha: '500',
      }),
    ];
    tables.app_settings = [
      {
        center_id: CENTER_A,
        net_label: 'Net',
        reconcile_tolerance_poisha: 100,
        fee_upcoming_notice_day: 20,
        fee_last_payment_day: 10,
        fiscal_year_mode: 'bd_fiscal',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ];

    const response = await pullRoute.GET(
      apiEvent(`/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}&includeMeta=true`, 'GET'),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    expect(body.settings).toMatchObject({ fiscal_year_mode: 'bd_fiscal' });
    const heads = body.expenseHeads as Array<Record<string, unknown>>;
    expect(heads.map((head) => head.id)).toEqual([HEAD_A]);
    const entries = body.expenseEntries as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: 'exp-a',
      expense_number: '4',
      amount_poisha: '9007199254740993',
      vat_poisha: '100',
      charge_poisha: '1150',
      total_outflow_poisha: '9007199254741243',
    });
    expect(typeof entries[0]?.expense_number).toBe('string');
    expect(typeof entries[0]?.amount_poisha).toBe('string');
    expect(JSON.stringify(body)).not.toContain('exp-b');
    expect(JSON.stringify(body)).not.toContain(HEAD_B);
  });

  it('GET /api/v1/sync/pull maps dual-mode rate fields and per-method charges_borne_by', async () => {
    tables.rate_profiles = [
      {
        id: 'rp-dual',
        center_id: CENTER_A,
        version: 1,
        status: 'published',
        effective_from: '2026-12-01',
        vat_mode: 'manual',
        vat_bp: 0,
        vat_poisha: '5000',
        commission_base: 'gross',
        commission_bp: 0,
        commission_mode: 'fixed',
        commission_poisha: '25000',
        charges_borne_by: 'business',
        note: null,
        method_rates: [
          {
            method_id: METHOD_ID,
            charge_bp: 0,
            charge_mode: 'fixed',
            charge_poisha: '2500',
            charges_borne_by: 'customer',
          },
          {
            method_id: METHOD_B,
            charge_bp: 115,
            charge_mode: 'percent',
            charge_poisha: '0',
            charges_borne_by: 'business',
          },
        ],
      },
    ];
    tables.fee_heads = [
      {
        id: HEAD_A,
        center_id: CENTER_A,
        code: 'tuition',
        name: 'Tuition',
        kind: 'tuition',
        active: true,
        sort_order: 1,
      },
    ];
    tables.fee_head_rates = [
      {
        center_id: CENTER_A,
        rate_profile_id: 'rp-dual',
        fee_head_id: HEAD_A,
        amount_poisha: '100000',
        vat_mode: 'manual',
        vat_bp: 0,
        vat_poisha: '5000',
        commission_bp: 0,
        commission_mode: 'fixed',
        commission_poisha: '8000',
      },
    ];

    const response = await pullRoute.GET(
      apiEvent(`/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}&includeMeta=true`, 'GET'),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      rateProfiles?: Array<Record<string, unknown>>;
    };
    const profile = body.rateProfiles?.[0];
    expect(profile).toMatchObject({
      id: 'rp-dual',
      vat_mode: 'manual',
      vat_bp: 0,
      vat_poisha: '5000',
      commission_mode: 'fixed',
      commission_poisha: '25000',
      commission_bp: 0,
      method_rates: {
        [METHOD_ID]: {
          fee_bp: 0,
          charge_mode: 'fixed',
          charge_poisha: '2500',
          charges_borne_by: 'customer',
        },
        [METHOD_B]: {
          fee_bp: 115,
          charge_mode: 'percent',
          charge_poisha: '0',
          charges_borne_by: 'business',
        },
      },
    });
    const headRates = profile?.fee_head_rates as Record<string, Record<string, unknown>>;
    expect(headRates[HEAD_A]).toMatchObject({
      amount_poisha: '100000',
      vat_poisha: '5000',
      commission_mode: 'fixed',
      commission_poisha: '8000',
    });
  });

  it('GET /api/v1/sync/pull delivers settlement_payments scoped to the center with string poisha', async () => {
    tables.settlement_payments = [
      {
        id: 'sp-1',
        center_id: CENTER_A,
        settlement_id: 'set-1',
        amount_poisha: '9007199254740993',
        paid_on: '2026-10-15',
        reference: 'BANK-1',
        is_reversal: false,
        reverses_payment_id: null,
        receipt_storage_path: null,
        note: 'Paid in full',
        recorded_by: USER_ID,
        created_at: '2026-10-15T00:00:00.000Z',
      },
      {
        id: 'sp-2',
        center_id: CENTER_B,
        settlement_id: 'set-2',
        amount_poisha: '100',
        paid_on: '2026-10-15',
        is_reversal: false,
      },
    ];

    const response = await pullRoute.GET(
      apiEvent(`/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}&includeMeta=true`, 'GET'),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    const payments = body.settlementPayments as Array<Record<string, unknown>>;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      id: 'sp-1',
      settlement_id: 'set-1',
      amount_poisha: '9007199254740993',
      paid_on: '2026-10-15',
      reference: 'BANK-1',
      is_reversal: false,
    });
    expect(typeof payments[0]?.amount_poisha).toBe('string');
    expect(JSON.stringify(body)).not.toContain('sp-2');
    expect(JSON.stringify(body)).not.toContain('set-2');
  });
});

describe('sync pull super_admin assurance (CLT-T-132)', () => {
  it('rejects super_admin without aal2 on GET /api/v1/sync/pull with 403 assurance_required', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    for (const aal of ['aal1', null] as const) {
      callerAal = aal;
      dbCalls = 0;
      const result = await call(
        pullRoute.GET,
        apiEvent(`/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}`, 'GET'),
      );
      expect(result.status).toBe(403);
      expect(result.body).toEqual({ error: 'assurance_required' });
      expect(dbCalls).toBe(0);
    }
  });

  it('allows center-scoped roles without aal2 on GET /api/v1/sync/pull', async () => {
    for (const role of ['staff', 'admin', 'owner'] as const) {
      callerRole = role;
      callerCenterId = CENTER_A;
      callerAal = 'aal1';
      const result = await call(
        pullRoute.GET,
        apiEvent(`/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}`, 'GET'),
      );
      expect(result.status).toBe(200);
    }
  });
});
