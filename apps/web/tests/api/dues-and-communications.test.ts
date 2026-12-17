import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-120 — Plan 025 Step 2 API surface: dues, half-month, waive, message
 * templates, communication log, extended admin settings, and extended sync pull.
 *
 * The Supabase client, auth context and DB pool are process-boundary fakes; the
 * route handlers and Zod schemas are the shipped ones.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STUDENT_A = '44444444-4444-4444-8444-444444444444';
const STUDENT_B = '44444444-4444-4444-8444-444444444445';
const HEAD_A = '55555555-5555-4555-8555-555555555555';
const HEAD_B = '55555555-5555-4555-8555-555555555556';
const DUE_A = '66666666-6666-4666-8666-666666666666';
const DUE_B = '66666666-6666-4666-8666-666666666667';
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
let rpcError: { name: string; message: string } | null = null;
let rpcData: Record<string, unknown> = {};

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
      rows = [...rows].sort((a, b) => {
        const left = String(a[order.column] ?? '');
        const right = String(b[order.column] ?? '');
        if (left === right) return 0;
        const comparison = left < right ? -1 : 1;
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
  from: (table: string) => tableBuilder(table),
  rpc: async (name: string, args: Record<string, unknown>): Promise<RpcResult> => {
    rpcCalls.push({ name, args });
    if (rpcError && rpcError.name === name) {
      return { data: null, error: { message: rpcError.message } };
    }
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
      if (sql.includes('current_seq')) return { rows: [{ current_seq: '0' }] };
      return { rows: [] };
    },
  }),
}));

const duesRoute = await import('../../src/routes/api/v1/dues/+server');
const generateRoute = await import('../../src/routes/api/v1/dues/generate/+server');
const halfMonthRoute = await import('../../src/routes/api/v1/dues/half-month/+server');
const waiveRoute = await import('../../src/routes/api/v1/dues/[id]/waive/+server');
const templatesRoute = await import('../../src/routes/api/v1/communications/templates/+server');
const logRoute = await import('../../src/routes/api/v1/communications/log/+server');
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
    getClientAddress: () => '127.0.0.1',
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

function dueRow(overrides: Row = {}): Row {
  return {
    id: DUE_A,
    center_id: CENTER_A,
    student_id: STUDENT_A,
    fee_head_id: HEAD_A,
    period_month: '2026-12-01',
    amount_poisha: '150000',
    due_date: '2026-12-01',
    last_payment_date: '2026-12-10',
    upcoming_from: '2026-11-20',
    is_one_time_half_month: false,
    status: 'pending',
    paid_entry_id: null,
    paid_at: null,
    waived_by: null,
    waive_reason: null,
    waived_at: null,
    created_by: USER_ID,
    created_at: '2026-11-20T00:00:00.000Z',
    updated_at: '2026-11-20T00:00:00.000Z',
    ...overrides,
  };
}

function baseTables(): Record<string, Row[]> {
  return {
    app_settings: [
      {
        center_id: CENTER_A,
        net_label: 'Net',
        reconcile_tolerance_poisha: 100,
        fee_upcoming_notice_day: 20,
        fee_last_payment_day: 10,
      },
    ],
    fee_dues: [],
    students: [],
    fee_heads: [],
    communication_log: [],
    message_templates: [],
    devices: [{ revoked: false }],
    rate_profiles: [],
    payment_methods: [],
    payables: [],
    month_closes: [],
    fee_head_rates: [],
    profiles: [],
    settlements: [],
    statements: [],
    statement_payables: [],
    sync_ops: [],
  };
}

function setClock(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

beforeEach(() => {
  callerRole = 'owner';
  callerCenterId = CENTER_A;
  callerActive = true;
  callerAal = 'aal2';
  tables = baseTables();
  rpcCalls = [];
  rpcError = null;
  rpcData = {};
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/v1/dues', () => {
  function seedDues() {
    tables.fee_dues = [
      dueRow(),
      dueRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01',
        student_id: STUDENT_A,
        status: 'paid',
        paid_entry_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
        paid_at: '2026-12-02T00:00:00.000Z',
        amount_poisha: '9007199254740993',
      }),
      dueRow({ id: DUE_B, center_id: CENTER_B, student_id: STUDENT_B }),
    ];
    tables.students = [
      {
        id: STUDENT_A,
        center_id: CENTER_A,
        name: 'Rahim',
        roll_no: 'R-001',
        guardian_name: 'Karim',
        guardian_phone_1: '01712345678',
        guardian_phone_2: null,
        guardian_whatsapp: '01712345678',
        guardian_email: 'guardian@example.com',
        status: 'active',
      },
      {
        id: STUDENT_B,
        center_id: CENTER_B,
        name: 'Other',
        roll_no: 'B-001',
        guardian_name: 'Other Guardian',
        guardian_phone_1: '01812345678',
        guardian_phone_2: null,
        guardian_whatsapp: null,
        guardian_email: null,
        status: 'active',
      },
    ];
    tables.fee_heads = [
      { id: HEAD_A, center_id: CENTER_A, code: 'TUITION_1', name: 'Tuition 1', kind: 'tuition' },
      { id: HEAD_B, center_id: CENTER_B, code: 'TUITION_1', name: 'Tuition 1', kind: 'tuition' },
    ];
    tables.communication_log = [
      {
        id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        center_id: CENTER_A,
        due_id: DUE_A,
        channel: 'sms',
        language: 'en',
        recipient: '01712345678',
        sent_at: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
        center_id: CENTER_A,
        due_id: DUE_A,
        channel: 'call',
        language: null,
        recipient: '01712345678',
        sent_at: '2026-12-04T10:00:00.000Z',
      },
      {
        id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3',
        center_id: CENTER_B,
        due_id: DUE_B,
        channel: 'sms',
        language: 'en',
        recipient: '01812345678',
        sent_at: '2026-12-04T10:00:00.000Z',
      },
    ];
  }

  it('returns joined dues with string poisha, latest communication, display state and summary', async () => {
    setClock('2026-12-16T06:00:00.000Z');
    seedDues();

    const result = await call(duesRoute.GET, apiEvent('/api/v1/dues?centerId=' + CENTER_B, 'GET'));

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ month: '2026-12', centerId: CENTER_A });
    const dues = result.body?.dues as Array<Record<string, unknown>>;
    expect(dues).toHaveLength(2);
    expect(dues.map((row) => row.center_id)).toEqual([CENTER_A, CENTER_A]);
    expect(dues[0]?.amountPoisha).toBe('150000');
    expect(dues[1]?.amountPoisha).toBe('9007199254740993');
    expect(dues[0]?.displayState).toBe('overdue');
    expect(dues[1]?.displayState).toBe('done');
    expect(dues[0]?.student).toMatchObject({ id: STUDENT_A, name: 'Rahim' });
    expect(dues[0]?.feeHead).toMatchObject({ id: HEAD_A, code: 'TUITION_1' });
    expect(dues[0]?.latestCommunication).toMatchObject({
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      channel: 'call',
    });
    expect(result.body?.summary).toEqual({
      total: 2,
      done: 1,
      waived: 0,
      scheduled: 0,
      upcoming: 0,
      pending: 0,
      overdue: 1,
      totalPoisha: '9007199254890993',
      collectedPoisha: '9007199254740993',
      pendingPoisha: '150000',
    });
    expect(JSON.stringify(result.body)).not.toContain(CENTER_B);
    expect(JSON.stringify(result.body)).not.toContain(DUE_B);

    expect(rpcCalls).toEqual([
      {
        name: 'rpc_generate_monthly_dues',
        args: {
          p_center_id: CENTER_A,
          p_period_month: '2026-12-01',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('skips generation when autoGenerate=0 or when the month is outside the window', async () => {
    setClock('2026-12-16T06:00:00.000Z');

    const off = await call(duesRoute.GET, apiEvent('/api/v1/dues?autoGenerate=0', 'GET'));
    expect(off.status).toBe(200);
    expect(rpcCalls).toEqual([]);

    const past = await call(duesRoute.GET, apiEvent('/api/v1/dues?month=2026-09', 'GET'));
    expect(past.status).toBe(200);
    expect(rpcCalls).toEqual([]);
  });

  it('auto-generates the next month only from the upcoming-notice day onward', async () => {
    setClock('2026-12-19T06:00:00.000Z');
    await call(duesRoute.GET, apiEvent('/api/v1/dues?month=2027-01', 'GET'));
    expect(rpcCalls).toEqual([]);

    setClock('2026-12-21T06:00:00.000Z');
    await call(duesRoute.GET, apiEvent('/api/v1/dues?month=2027-01', 'GET'));
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_generate_monthly_dues',
        args: {
          p_center_id: CENTER_A,
          p_period_month: '2027-01-01',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('rejects a malformed month with 400 invalid_month', async () => {
    const result = await call(duesRoute.GET, apiEvent('/api/v1/dues?month=2026-13', 'GET'));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'invalid_month' });
    expect(rpcCalls).toEqual([]);
  });

  it('pins non-super callers to their center and requires centerId for super_admin', async () => {
    callerCenterId = null;
    const staffMissing = await call(duesRoute.GET, apiEvent('/api/v1/dues', 'GET'));
    expect(staffMissing.status).toBe(400);
    expect(staffMissing.body).toEqual({ error: 'missing_center_id' });

    callerRole = 'super_admin';
    callerCenterId = null;
    const superMissing = await call(duesRoute.GET, apiEvent('/api/v1/dues', 'GET'));
    expect(superMissing.status).toBe(400);
    expect(superMissing.body).toEqual({ error: 'missing_center_id' });

    const superInvalid = await call(
      duesRoute.GET,
      apiEvent('/api/v1/dues?centerId=not-a-uuid', 'GET'),
    );
    expect(superInvalid.status).toBe(400);
    expect(superInvalid.body).toEqual({ error: 'missing_center_id' });
  });

  it('lets super_admin read a requested center', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    tables.fee_dues = [
      dueRow({
        id: DUE_B,
        center_id: CENTER_B,
        student_id: STUDENT_B,
        period_month: '2027-03-01',
      }),
    ];
    tables.students = [
      {
        id: STUDENT_B,
        center_id: CENTER_B,
        name: 'Other',
        roll_no: 'B-001',
        guardian_name: 'G',
        guardian_phone_1: '01812345678',
        guardian_phone_2: null,
        guardian_whatsapp: null,
        guardian_email: null,
        status: 'active',
      },
    ];
    tables.fee_heads = [
      { id: HEAD_B, center_id: CENTER_B, code: 'TUITION_1', name: 'Tuition 1', kind: 'tuition' },
    ];
    tables.app_settings = [];

    const result = await call(
      duesRoute.GET,
      apiEvent(`/api/v1/dues?centerId=${CENTER_B}&month=2027-03&autoGenerate=0`, 'GET'),
    );

    expect(result.status).toBe(200);
    expect(result.body?.centerId).toBe(CENTER_B);
    const dues = result.body?.dues as Array<Record<string, unknown>>;
    expect(dues.map((row) => row.id)).toEqual([DUE_B]);
  });

  it('allows staff to read dues', async () => {
    callerRole = 'staff';
    setClock('2026-12-16T06:00:00.000Z');
    const result = await call(duesRoute.GET, apiEvent('/api/v1/dues?autoGenerate=0', 'GET'));
    expect(result.status).toBe(200);
  });
});

describe('POST /api/v1/dues/generate', () => {
  it('refuses staff with 403 and calls no RPC', async () => {
    callerRole = 'staff';
    const result = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { body: { month: '2027-01' } }),
    );
    expect(result.status).toBe(403);
    expect(rpcCalls).toEqual([]);
  });

  it('generates dues for the caller center and ignores a different body centerId', async () => {
    rpcData.rpc_generate_monthly_dues = {
      createdCount: 2,
      skippedCount: 1,
      periodMonth: '2027-01',
    };
    const result = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', {
        body: { month: '2027-01', centerId: CENTER_B },
      }),
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      generated: { createdCount: 2, skippedCount: 1, periodMonth: '2027-01' },
    });
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_generate_monthly_dues',
        args: {
          p_center_id: CENTER_A,
          p_period_month: '2027-01-01',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('requires a centerId for super_admin and uses it when supplied', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    const missing = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { body: { month: '2027-01' } }),
    );
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: 'missing_center_id' });

    const ok = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', {
        body: { month: '2027-01', centerId: CENTER_B },
      }),
    );
    expect(ok.status).toBe(200);
    expect(rpcCalls[0]?.args.p_center_id).toBe(CENTER_B);
  });

  it('returns 400 for malformed JSON and invalid payloads', async () => {
    const badJson = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { rawBody: '{bad' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badPayload = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { body: { month: '2027-1' } }),
    );
    expect(badPayload.status).toBe(400);
    expect(badPayload.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('maps RPC errors to 403 and 422', async () => {
    callerRole = 'admin';
    rpcError = { name: 'rpc_generate_monthly_dues', message: '403 center_suspended' };
    const forbidden = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { body: { month: '2027-01' } }),
    );
    expect(forbidden.status).toBe(403);

    rpcError = { name: 'rpc_generate_monthly_dues', message: '422 center_not_found' };
    const invalid = await call(
      generateRoute.POST,
      apiEvent('/api/v1/dues/generate', 'POST', { body: { month: '2027-01' } }),
    );
    expect(invalid.status).toBe(422);
  });
});

describe('POST /api/v1/dues/half-month', () => {
  const body = { studentId: STUDENT_A, feeHeadId: HEAD_A, month: '2027-01' };

  it('lets staff create a half-month due and stringifies poisha', async () => {
    callerRole = 'staff';
    rpcData.rpc_create_half_month_due = {
      ...dueRow({ id: DUE_A, is_one_time_half_month: true, amount_poisha: '75000' }),
    };
    const result = await call(
      halfMonthRoute.POST,
      apiEvent('/api/v1/dues/half-month', 'POST', { body: { ...body, centerId: CENTER_B } }),
    );

    expect(result.status).toBe(201);
    const due = result.body?.due as Record<string, unknown>;
    expect(due.amountPoisha).toBe('75000');
    expect('amount_poisha' in due).toBe(false);
    expect(due.is_one_time_half_month).toBe(true);
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_create_half_month_due',
        args: {
          p_center_id: CENTER_A,
          p_student_id: STUDENT_A,
          p_fee_head_id: HEAD_A,
          p_period_month: '2027-01-01',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('maps 409, 422 and 403 RPC reasons', async () => {
    const cases: Array<[string, number]> = [
      ['409 fee_due_already_exists', 409],
      ['422 invalid_half_month_head', 422],
      ['422 student_not_active', 422],
      ['422 invalid_period_month', 422],
      ['403 unauthorized', 403],
    ];
    for (const [message, status] of cases) {
      rpcError = { name: 'rpc_create_half_month_due', message };
      const result = await call(
        halfMonthRoute.POST,
        apiEvent('/api/v1/dues/half-month', 'POST', { body }),
      );
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: message });
    }
  });

  it('rejects malformed JSON and Zod-invalid bodies', async () => {
    const badJson = await call(
      halfMonthRoute.POST,
      apiEvent('/api/v1/dues/half-month', 'POST', { rawBody: 'nope' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badBody = await call(
      halfMonthRoute.POST,
      apiEvent('/api/v1/dues/half-month', 'POST', {
        body: { ...body, studentId: 'not-a-uuid' },
      }),
    );
    expect(badBody.status).toBe(400);
    expect(badBody.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('requires centerId for super_admin', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    const result = await call(
      halfMonthRoute.POST,
      apiEvent('/api/v1/dues/half-month', 'POST', { body }),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'missing_center_id' });
  });
});

describe('POST /api/v1/dues/[id]/waive', () => {
  function waiveEvent(body: unknown, id = DUE_A, rawBody?: string): RequestEvent {
    return apiEvent(`/api/v1/dues/${id}/waive`, 'POST', { body, params: { id }, rawBody });
  }

  it('refuses staff with 403 and calls no RPC', async () => {
    callerRole = 'staff';
    const result = await call(waiveRoute.POST, waiveEvent({ reason: 'Hardship waiver' }));
    expect(result.status).toBe(403);
    expect(rpcCalls).toEqual([]);
  });

  it('waives a due as admin and returns the due with string poisha', async () => {
    callerRole = 'admin';
    rpcData.rpc_waive_fee_due = {
      ...dueRow({ status: 'waived', waive_reason: 'Hardship waiver' }),
    };
    const result = await call(waiveRoute.POST, waiveEvent({ reason: '  Hardship waiver  ' }));

    expect(result.status).toBe(200);
    const waivedDue = result.body?.due as Record<string, unknown>;
    expect(waivedDue.amountPoisha).toBe('150000');
    expect('amount_poisha' in waivedDue).toBe(false);
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_waive_fee_due',
        args: {
          p_center_id: CENTER_A,
          p_due_id: DUE_A,
          p_reason: 'Hardship waiver',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('rejects an invalid due id, malformed JSON and a short reason', async () => {
    const badId = await call(
      waiveRoute.POST,
      waiveEvent({ reason: 'Hardship waiver' }, 'not-uuid'),
    );
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'invalid_id' });

    const badJson = await call(waiveRoute.POST, waiveEvent(undefined, DUE_A, '{oops'));
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const shortReason = await call(waiveRoute.POST, waiveEvent({ reason: ' abc ' }));
    expect(shortReason.status).toBe(400);
    expect(shortReason.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('maps 404 due_not_found and 422/403 RPC errors', async () => {
    const cases: Array<[string, number]> = [
      ['404 due_not_found', 404],
      ['422 cannot_waive_paid_due', 422],
      ['422 due_already_waived', 422],
      ['403 center_suspended', 403],
    ];
    for (const [message, status] of cases) {
      rpcError = { name: 'rpc_waive_fee_due', message };
      const result = await call(waiveRoute.POST, waiveEvent({ reason: 'Hardship waiver' }));
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: message });
    }
  });
});

describe('GET/PUT /api/v1/communications/templates', () => {
  const templateRow = (overrides: Row = {}): Row => ({
    id: 'tttttttt-tttt-4ttt-8ttt-ttttttttttt1',
    center_id: CENTER_A,
    channel: 'sms',
    language: 'en',
    subject: null,
    body: 'Hello {guardian}',
    updated_by: USER_ID,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  });

  it('GET lists only the caller center templates ordered by channel and language', async () => {
    callerRole = 'staff';
    tables.message_templates = [
      templateRow({ id: 't2', channel: 'whatsapp', language: 'en' }),
      templateRow({ id: 't1', channel: 'email', language: 'bn', subject: 'S', body: 'B' }),
      templateRow({ id: 't0', channel: 'email', language: 'en', subject: 'S', body: 'B' }),
      templateRow({ id: 'tB', center_id: CENTER_B }),
    ];

    const result = await call(
      templatesRoute.GET,
      apiEvent('/api/v1/communications/templates', 'GET'),
    );
    expect(result.status).toBe(200);
    const templates = result.body?.templates as Array<Record<string, unknown>>;
    expect(templates.map((row) => row.id)).toEqual(['t1', 't0', 't2']);
    expect(JSON.stringify(result.body)).not.toContain('tB');
  });

  it('GET requires centerId for super_admin', async () => {
    callerRole = 'super_admin';
    callerCenterId = null;
    const result = await call(
      templatesRoute.GET,
      apiEvent('/api/v1/communications/templates', 'GET'),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'missing_center_id' });
  });

  it('PUT refuses staff and succeeds for admin with null subject on sms', async () => {
    callerRole = 'staff';
    const refused = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'sms', language: 'en', body: 'Hello {guardian}' },
      }),
    );
    expect(refused.status).toBe(403);
    expect(rpcCalls).toEqual([]);

    callerRole = 'admin';
    rpcData.rpc_upsert_message_template = templateRow();
    const ok = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'sms', language: 'en', body: 'Hello {guardian}', centerId: CENTER_B },
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.body?.template).toMatchObject({ id: 'tttttttt-tttt-4ttt-8ttt-ttttttttttt1' });
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_upsert_message_template',
        args: {
          p_center_id: CENTER_A,
          p_channel: 'sms',
          p_language: 'en',
          p_subject: null,
          p_body: 'Hello {guardian}',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('PUT requires a non-empty subject for email', async () => {
    callerRole = 'owner';
    const missing = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'email', language: 'en', body: 'Body' },
      }),
    );
    expect(missing.status).toBe(400);
    expect(missing.body?.error).toBe('invalid_payload');

    const blank = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'email', language: 'en', subject: '   ', body: 'Body' },
      }),
    );
    expect(blank.status).toBe(400);

    const ok = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'email', language: 'en', subject: 'Fee notice', body: 'Body' },
      }),
    );
    expect(ok.status).toBe(200);
    expect(rpcCalls[0]?.args.p_subject).toBe('Fee notice');
  });

  it('PUT guards malformed JSON, empty body and maps RPC errors', async () => {
    const badJson = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', { rawBody: '<xml' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const emptyBody = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'sms', language: 'en', body: '   ' },
      }),
    );
    expect(emptyBody.status).toBe(400);

    rpcError = { name: 'rpc_upsert_message_template', message: '422 template_subject_required' };
    const rpcFail = await call(
      templatesRoute.PUT,
      apiEvent('/api/v1/communications/templates', 'PUT', {
        body: { channel: 'sms', language: 'en', body: 'Hello' },
      }),
    );
    expect(rpcFail.status).toBe(422);
  });
});

describe('POST /api/v1/communications/log', () => {
  const logBody = { studentId: STUDENT_A, channel: 'sms', language: 'en' };

  it('logs an attempt as staff with null due defaults', async () => {
    callerRole = 'staff';
    rpcData.rpc_log_communication = { id: 'log-1', channel: 'sms', language: 'en' };
    const result = await call(
      logRoute.POST,
      apiEvent('/api/v1/communications/log', 'POST', {
        body: { ...logBody, centerId: CENTER_B },
      }),
    );

    expect(result.status).toBe(201);
    expect(result.body).toEqual({ log: { id: 'log-1', channel: 'sms', language: 'en' } });
    expect(rpcCalls).toEqual([
      {
        name: 'rpc_log_communication',
        args: {
          p_center_id: CENTER_A,
          p_student_id: STUDENT_A,
          p_due_id: null,
          p_channel: 'sms',
          p_language: 'en',
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('forwards dueId and a null language when omitted', async () => {
    const result = await call(
      logRoute.POST,
      apiEvent('/api/v1/communications/log', 'POST', {
        body: { studentId: STUDENT_A, dueId: DUE_A, channel: 'call' },
      }),
    );
    expect(result.status).toBe(201);
    expect(rpcCalls[0]?.args).toMatchObject({ p_due_id: DUE_A, p_language: null });
  });

  it('maps 404 and 422 RPC reasons', async () => {
    const cases: Array<[string, number]> = [
      ['404 student_not_found', 404],
      ['422 missing_recipient_contact', 422],
      ['422 due_student_mismatch', 422],
      ['403 unauthorized', 403],
    ];
    for (const [message, status] of cases) {
      rpcError = { name: 'rpc_log_communication', message };
      const result = await call(
        logRoute.POST,
        apiEvent('/api/v1/communications/log', 'POST', { body: logBody }),
      );
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: message });
    }
  });

  it('rejects malformed JSON, invalid channel and missing super_admin centerId', async () => {
    const badJson = await call(
      logRoute.POST,
      apiEvent('/api/v1/communications/log', 'POST', { rawBody: 'not json' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const badChannel = await call(
      logRoute.POST,
      apiEvent('/api/v1/communications/log', 'POST', {
        body: { ...logBody, channel: 'pigeon' },
      }),
    );
    expect(badChannel.status).toBe(400);
    expect(badChannel.body?.error).toBe('invalid_payload');

    callerRole = 'super_admin';
    callerCenterId = null;
    const missingCenter = await call(
      logRoute.POST,
      apiEvent('/api/v1/communications/log', 'POST', { body: logBody }),
    );
    expect(missingCenter.status).toBe(400);
    expect(missingCenter.body).toEqual({ error: 'missing_center_id' });
  });
});

describe('admin/settings fee schedule extension', () => {
  it('GET returns the due schedule fields with the settings row', async () => {
    const result = await call(settingsRoute.GET, apiEvent('/api/v1/admin/settings', 'GET'));
    expect(result.status).toBe(200);
    expect(result.body?.settings).toMatchObject({
      fee_upcoming_notice_day: 20,
      fee_last_payment_day: 10,
    });
  });

  it('PATCH keeps the legacy two-field payload unchanged', async () => {
    const result = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', {
        body: { net_label: 'Net', reconcile_tolerance_poisha: 100 },
      }),
    );
    expect(result.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_update_settings',
        args: {
          p_center_id: CENTER_A,
          p_settings: { net_label: 'Net', reconcile_tolerance_poisha: 100 },
          p_actor_id: USER_ID,
        },
      },
    ]);
  });

  it('PATCH forwards fee schedule fields only when present', async () => {
    const result = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', {
        body: {
          net_label: 'Net',
          reconcile_tolerance_poisha: 100,
          fee_upcoming_notice_day: 25,
          fee_last_payment_day: 15,
        },
      }),
    );
    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args.p_settings).toEqual({
      net_label: 'Net',
      reconcile_tolerance_poisha: 100,
      fee_upcoming_notice_day: 25,
      fee_last_payment_day: 15,
    });
  });

  it('PATCH guards malformed JSON and rejects out-of-range days', async () => {
    const badJson = await call(
      settingsRoute.PATCH,
      apiEvent('/api/v1/admin/settings', 'PATCH', { rawBody: '{nope' }),
    );
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    for (const day of [0, 29]) {
      const result = await call(
        settingsRoute.PATCH,
        apiEvent('/api/v1/admin/settings', 'PATCH', {
          body: {
            net_label: 'Net',
            reconcile_tolerance_poisha: 100,
            fee_upcoming_notice_day: day,
          },
        }),
      );
      expect(result.status).toBe(400);
      expect(result.body?.error).toBe('invalid_payload');
    }
    expect(rpcCalls).toEqual([]);
  });
});

describe('super_admin aal2 assurance on new handlers', () => {
  const handlers: Array<{
    name: string;
    invoke: () => Promise<{ status: number; body: Record<string, unknown> | null }>;
  }> = [
    {
      name: 'GET /api/v1/dues',
      invoke: () =>
        call(
          duesRoute.GET,
          apiEvent(`/api/v1/dues?centerId=${CENTER_B}&month=2027-03&autoGenerate=0`, 'GET'),
        ),
    },
    {
      name: 'POST /api/v1/dues/generate',
      invoke: () =>
        call(
          generateRoute.POST,
          apiEvent('/api/v1/dues/generate', 'POST', {
            body: { month: '2027-01', centerId: CENTER_B },
          }),
        ),
    },
    {
      name: 'POST /api/v1/dues/half-month',
      invoke: () =>
        call(
          halfMonthRoute.POST,
          apiEvent('/api/v1/dues/half-month', 'POST', {
            body: {
              studentId: STUDENT_A,
              feeHeadId: HEAD_A,
              month: '2027-01',
              centerId: CENTER_B,
            },
          }),
        ),
    },
    {
      name: 'POST /api/v1/dues/[id]/waive',
      invoke: () =>
        call(
          waiveRoute.POST,
          apiEvent(`/api/v1/dues/${DUE_A}/waive`, 'POST', {
            body: { reason: 'Hardship waiver', centerId: CENTER_B },
            params: { id: DUE_A },
          }),
        ),
    },
    {
      name: 'GET /api/v1/communications/templates',
      invoke: () =>
        call(
          templatesRoute.GET,
          apiEvent(`/api/v1/communications/templates?centerId=${CENTER_B}`, 'GET'),
        ),
    },
    {
      name: 'PUT /api/v1/communications/templates',
      invoke: () =>
        call(
          templatesRoute.PUT,
          apiEvent('/api/v1/communications/templates', 'PUT', {
            body: {
              channel: 'sms',
              language: 'en',
              body: 'Hello {guardian}',
              centerId: CENTER_B,
            },
          }),
        ),
    },
    {
      name: 'POST /api/v1/communications/log',
      invoke: () =>
        call(
          logRoute.POST,
          apiEvent('/api/v1/communications/log', 'POST', {
            body: { studentId: STUDENT_A, channel: 'sms', language: 'en', centerId: CENTER_B },
          }),
        ),
    },
  ];

  for (const entry of handlers) {
    it(`rejects super_admin without aal2 on ${entry.name}`, async () => {
      callerRole = 'super_admin';
      callerCenterId = null;
      for (const aal of ['aal1', null] as const) {
        callerAal = aal;
        rpcCalls = [];
        const result = await entry.invoke();
        expect(result.status).toBe(403);
        expect(result.body).toEqual({ error: 'assurance_required' });
        expect(rpcCalls).toEqual([]);
      }
    });
  }

  it('allows center-scoped owner/admin/staff without aal2', async () => {
    callerAal = 'aal1';
    for (const role of ['owner', 'admin', 'staff'] as const) {
      callerRole = role;
      callerCenterId = CENTER_A;
      const result = await call(duesRoute.GET, apiEvent('/api/v1/dues?autoGenerate=0', 'GET'));
      expect(result.status).toBe(200);
    }
  });
});

describe('GET /api/v1/sync/pull — Plan 025 cache hydration', () => {
  function pullEvent(): RequestEvent {
    const url = new URL(`http://localhost/api/v1/sync/pull?since=0&deviceId=${DEVICE_ID}`);
    return {
      request: new Request(url, { headers: { Authorization: 'Bearer test-token' } }),
      url,
      locals: {},
      getClientAddress: () => '127.0.0.1',
    } as unknown as RequestEvent;
  }

  it('delivers center-scoped feeDues, messageTemplates and recent communicationLogs', async () => {
    tables.fee_dues = [
      dueRow({ amount_poisha: 123400 }),
      dueRow({ id: DUE_B, center_id: CENTER_B, student_id: STUDENT_B, amount_poisha: 999 }),
    ];
    tables.message_templates = [
      {
        id: 'tmpl-a',
        center_id: CENTER_A,
        channel: 'sms',
        language: 'en',
        subject: null,
        body: 'Hi',
      },
      {
        id: 'tmpl-b',
        center_id: CENTER_B,
        channel: 'sms',
        language: 'en',
        subject: null,
        body: 'Other',
      },
    ];
    tables.communication_log = Array.from({ length: 501 }, (_, index) => ({
      id: `log-${String(index).padStart(3, '0')}`,
      center_id: CENTER_A,
      due_id: DUE_A,
      channel: 'sms',
      language: 'en',
      recipient: '01712345678',
      sent_at: new Date(Date.UTC(2026, 11, 1, 0, 0, index)).toISOString(),
    }));
    tables.communication_log.push({
      id: 'log-b',
      center_id: CENTER_B,
      due_id: DUE_B,
      channel: 'sms',
      language: 'en',
      recipient: '01812345678',
      sent_at: '2026-12-31T00:00:00.000Z',
    });

    const response = await pullRoute.GET(pullEvent());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    expect(Array.isArray(body.entries)).toBe(true);
    expect(body).toHaveProperty('settings');
    expect(body).toHaveProperty('feeHeads');
    expect(body).toHaveProperty('students');

    const feeDues = body.feeDues as Array<Record<string, unknown>>;
    expect(feeDues).toHaveLength(1);
    expect(feeDues[0]?.amount_poisha).toBe('123400');
    expect(typeof feeDues[0]?.amount_poisha).toBe('string');

    const templates = body.messageTemplates as Array<Record<string, unknown>>;
    expect(templates.map((row) => row.id)).toEqual(['tmpl-a']);

    const logs = body.communicationLogs as Array<Record<string, unknown>>;
    expect(logs).toHaveLength(500);
    expect(logs[0]?.id).toBe('log-500');
    expect(JSON.stringify(body)).not.toContain('log-b');
    expect(JSON.stringify(body)).not.toContain('tmpl-b');
  });
});
