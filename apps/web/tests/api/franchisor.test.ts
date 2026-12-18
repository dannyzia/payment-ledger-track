import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-137 — Plan 027 Step 2 API surface: franchisor reads/export and the
 * seat-only franchisor accounts/grants routes.
 *
 * Only the process boundaries are faked: the Supabase service client and the SQL
 * pool. The shipped `getCallerContext`, `requireRole`, `requireAssurance` and CSV
 * helpers run for real, and tokens carry real `aal` claims.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';
const FRANCHISOR_USER = 'user-franchisor';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const GRANT_ID = '55555555-5555-4555-8555-555555555555';
const HEAD_ID = '66666666-6666-4666-8666-666666666666';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin' | 'franchisor';
type Row = Record<string, unknown>;
type RpcResult = { data: unknown; error: { message: string } | null };

let callerRole: Role = 'franchisor';
let callerAal: 'aal1' | 'aal2' | null = 'aal2';
let callerActive = true;
let callerCenterOverride: string | null | undefined = undefined;
let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let rpcData: Record<string, unknown> = {};
let rpcErrors: Record<string, string | null> = {};
let accessLogRows: Row[] = [];
let accessLogReads = 0;
let poolAccounts: Row[] = [];
let poolGrants: Row[] = [];
let mfaFactors: Array<{ id: string; factor_type: string; status: string }> = [];
let mfaMetadata: Record<string, Record<string, unknown>> = {};
let mfaDeletedFactorIds: string[] = [];

function centerFor(role: Role, override?: string | null): string | null {
  if (override !== undefined) return override;
  return role === 'super_admin' || role === 'franchisor' ? null : CENTER_A;
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function tokenFor(): string {
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: callerRole === 'franchisor' ? FRANCHISOR_USER : `user-${callerRole}`,
    role: callerRole,
    aal: callerAal,
    center_id: centerFor(callerRole, callerCenterOverride),
  })}.signature`;
}

function claimsOf(token: string): {
  sub: string;
  role: Role;
  center_id: string | null;
} {
  const payload = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
    sub: string;
    role: Role;
    center_id: string | null;
  };
}

interface FakeQuery {
  select(columns?: string): FakeQuery;
  eq(column: string, value: unknown): FakeQuery;
  order(column: string, options?: { ascending?: boolean }): FakeQuery;
  limit(count: number): FakeQuery;
  maybeSingle(): Promise<{ data: unknown; error: { message: string } | null }>;
  single(): Promise<{ data: unknown; error: { message: string } | null }>;
  then(
    onFulfilled?: ((value: { data: unknown; error: null }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown>;
}

function genericQuery(singleData: unknown, rows: Row[] = []): FakeQuery {
  const filters: Array<(row: Row) => boolean> = [];
  let limitCount: number | null = null;

  const resolve = (): Row[] => {
    let result = rows.filter((row) => filters.every((filter) => filter(row)));
    if (limitCount !== null) result = result.slice(0, limitCount);
    return result;
  };

  const chain: FakeQuery = {
    select: () => chain,
    eq: (column, value) => {
      filters.push((row) => row[column] === value);
      return chain;
    },
    order: () => chain,
    limit: (count) => {
      limitCount = count;
      return chain;
    },
    maybeSingle: async () => ({ data: singleData, error: null }),
    single: async () => ({ data: singleData, error: null }),
    then: (onFulfilled, onRejected) =>
      Promise.resolve({ data: resolve(), error: null }).then(onFulfilled, onRejected),
  };
  return chain;
}

const fakeClient = {
  auth: {
    getUser: async (token: string) => {
      try {
        const claims = claimsOf(token);
        return {
          data: {
            user: {
              id: claims.sub,
              app_metadata: { role: claims.role, center_id: claims.center_id },
            },
          },
          error: null,
        };
      } catch {
        return { data: { user: null }, error: { message: 'invalid token' } };
      }
    },
    admin: {
      mfa: {
        listFactors: async () => ({ data: { factors: mfaFactors }, error: null }),
        deleteFactor: async ({ id }: { userId: string; id: string }) => {
          mfaDeletedFactorIds.push(id);
          mfaFactors = mfaFactors.filter((factor) => factor.id !== id);
          return { data: null, error: null };
        },
      },
      getUserById: async (id: string) => ({
        data: { user: { id, app_metadata: mfaMetadata[id] ?? {} } },
        error: null,
      }),
      updateUserById: async (id: string, payload: { app_metadata?: Record<string, unknown> }) => {
        mfaMetadata[id] = { ...(payload.app_metadata ?? {}) };
        return { data: { user: { id } }, error: null };
      },
    },
  },
  from: (table: string) => {
    if (table === 'profiles') {
      return genericQuery({
        role: callerRole,
        active: callerActive,
        center_id: centerFor(callerRole, callerCenterOverride),
      });
    }
    if (table === 'centers') {
      return genericQuery({ status: 'active' });
    }
    if (table === 'franchisor_access_log') {
      accessLogReads += 1;
      return genericQuery(null, accessLogRows);
    }
    return genericQuery(null);
  },
  rpc: async (name: string, args: Record<string, unknown>): Promise<RpcResult> => {
    rpcCalls.push({ name, args });
    const message = rpcErrors[name];
    if (message) return { data: null, error: { message } };
    if (name in rpcData) return { data: rpcData[name], error: null };
    return { data: name === 'fn_franchisor_log_access' ? null : [], error: null };
  },
};

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));

vi.mock('$lib/server/db', () => ({
  getDbPool: () => ({
    query: async (sql: string) => {
      if (sql.includes("p.role = 'franchisor'")) {
        return { rows: poolAccounts, rowCount: poolAccounts.length };
      }
      if (sql.includes('FROM franchisor_grants g')) {
        return { rows: poolGrants, rowCount: poolGrants.length };
      }
      return { rows: [], rowCount: 0 };
    },
  }),
}));

const { getCallerContext } = await import('../../src/lib/server/auth');
const overviewRoute = await import('../../src/routes/api/v1/franchisor/overview/+server');
const centerRoute = await import('../../src/routes/api/v1/franchisor/center/[id]/+server');
const studentsRoute = await import('../../src/routes/api/v1/franchisor/students/+server');
const commissionRoute = await import('../../src/routes/api/v1/franchisor/commission/+server');
const accessLogRoute = await import('../../src/routes/api/v1/franchisor/access-log/+server');
const exportRoute = await import('../../src/routes/api/v1/franchisor/export/+server');
const accountsRoute =
  await import('../../src/routes/api/v1/admin/super/franchisor/accounts/+server');
const grantsRoute = await import('../../src/routes/api/v1/admin/super/franchisor/grants/+server');
const securityRoute = await import('../../src/routes/api/v1/admin/super/security/+server');

function apiEvent(
  path: string,
  method = 'GET',
  options: { body?: unknown; params?: Record<string, string>; token?: string } = {},
): RequestEvent {
  const url = new URL(`http://localhost${path}`);
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${options.token ?? tokenFor()}`,
      'Content-Type': 'application/json',
    },
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return {
    request: new Request(url, init),
    url,
    params: options.params ?? {},
    locals: {},
    getClientAddress: () => '127.0.0.1',
  } as unknown as RequestEvent;
}

async function outcome(run: () => Promise<Response> | Response): Promise<{
  status: number;
  body: Record<string, unknown> | null;
  message: string;
  response?: Response;
}> {
  try {
    const response = await run();
    const clone = response.clone();
    let body: Record<string, unknown> | null = null;
    try {
      body = (await clone.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return {
      status: response.status,
      body,
      message: String(body?.error ?? body?.message ?? ''),
      response,
    };
  } catch (thrown) {
    const httpError = thrown as { status?: number; body?: { message?: string } };
    if (typeof httpError.status !== 'number') throw thrown;
    const message = httpError.body?.message ?? '';
    return { status: httpError.status, body: { error: message }, message };
  }
}

function setCaller(
  role: Role,
  options: { aal?: 'aal1' | 'aal2' | null; centerId?: string | null } = {},
): void {
  callerRole = role;
  callerAal = options.aal ?? 'aal2';
  callerActive = true;
  callerCenterOverride = options.centerId;
}

const RANGE = '?from_month=2026-01&to_month=2026-12';
const FRANCHISOR_ROUTES: Array<{
  label: string;
  run: () => Promise<Response> | Response;
}> = [
  {
    label: 'overview',
    run: () => overviewRoute.GET(apiEvent(`/api/v1/franchisor/overview${RANGE}`)),
  },
  {
    label: 'center detail',
    run: () =>
      centerRoute.GET(
        apiEvent(`/api/v1/franchisor/center/${CENTER_A}${RANGE}`, 'GET', {
          params: { id: CENTER_A },
        }),
      ),
  },
  {
    label: 'students',
    run: () =>
      studentsRoute.GET(apiEvent(`/api/v1/franchisor/students${RANGE}&center_id=${CENTER_A}`)),
  },
  {
    label: 'commission',
    run: () => commissionRoute.GET(apiEvent(`/api/v1/franchisor/commission${RANGE}`)),
  },
  {
    label: 'access log',
    run: () => accessLogRoute.GET(apiEvent('/api/v1/franchisor/access-log')),
  },
  {
    label: 'export',
    run: () =>
      exportRoute.GET(
        apiEvent(`/api/v1/franchisor/export${RANGE}&report=student_history&center_id=${CENTER_A}`),
      ),
  },
];

const OVERVIEW_ROW: Row = {
  center_id: CENTER_A,
  center_code: 'MHK',
  center_name: 'MHK Center',
  gross_poisha: '9007199254740993',
  vat_poisha: '1150',
  commission_poisha: '4200',
  net_poisha: '9007199254740000',
  entry_count: 3,
  rank: 1,
};

const DETAIL: Row = {
  center_id: CENTER_A,
  by_fee_head: [
    {
      fee_head_id: HEAD_ID,
      fee_head_name: '=SUM(A1)',
      gross_poisha: '120000',
      vat_poisha: '0',
      commission_poisha: '50400',
      net_poisha: '69600',
      entry_count: 1,
    },
  ],
  by_month: [
    {
      month: '2026-12',
      gross_poisha: '120000',
      vat_poisha: '0',
      commission_poisha: '50400',
      net_poisha: '69600',
      entry_count: 1,
    },
  ],
};

const STUDENT_ROWS: Row[] = [
  {
    roll_no: 'R-1',
    student_name: '=cmd()',
    fee_head_name: '=SUM(A1)',
    period_month: '2026-12',
    amount_poisha: '120000',
    entry_date: '2026-12-05',
    entry_number: '42',
  },
];

const COMMISSION_ROW: Row = {
  center_id: CENTER_A,
  center_name: 'MHK Center',
  month: '2026-12',
  commission_due_poisha: '50400',
  commission_paid_poisha: '20000',
};

beforeEach(() => {
  setCaller('franchisor');
  rpcCalls = [];
  rpcData = {
    franchisor_revenue_by_center: [OVERVIEW_ROW],
    franchisor_center_detail: DETAIL,
    franchisor_student_history: STUDENT_ROWS,
    franchisor_commission: [COMMISSION_ROW],
  };
  rpcErrors = {};
  accessLogReads = 0;
  accessLogRows = [
    {
      id: 'log-own',
      franchisor_profile_id: FRANCHISOR_USER,
      center_id: CENTER_A,
      report: 'student_history',
      filters: { from_month: '2026-01', to_month: '2026-12' },
      at: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'log-other',
      franchisor_profile_id: 'other-franchisor',
      center_id: CENTER_B,
      report: 'student_history',
      filters: {},
      at: '2026-12-18T11:00:00.000Z',
    },
  ];
  poolAccounts = [];
  poolGrants = [];
  mfaFactors = [];
  mfaMetadata = {};
  mfaDeletedFactorIds = [];
});

describe('franchisor read routes', () => {
  it('overview calls franchisor_revenue_by_center with the range and keeps poisha as strings', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[0].run());

    expect(result.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'franchisor_revenue_by_center',
        args: {
          p_actor_id: FRANCHISOR_USER,
          p_from_month: '2026-01',
          p_to_month: '2026-12',
        },
      },
    ]);
    const rows = result.body?.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'center_code',
      'center_id',
      'center_name',
      'commission_poisha',
      'entry_count',
      'gross_poisha',
      'net_poisha',
      'rank',
      'vat_poisha',
    ]);
    expect(rows[0]).toEqual(OVERVIEW_ROW);
    for (const key of ['gross_poisha', 'vat_poisha', 'commission_poisha', 'net_poisha']) {
      expect(typeof rows[0]![key]).toBe('string');
    }
  });

  it('center detail calls franchisor_center_detail and keeps money strings', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[1].run());

    expect(result.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'franchisor_center_detail',
        args: {
          p_actor_id: FRANCHISOR_USER,
          p_center_id: CENTER_A,
          p_from_month: '2026-01',
          p_to_month: '2026-12',
        },
      },
    ]);
    const detail = result.body?.detail as {
      center_id: string;
      by_fee_head: Array<Record<string, unknown>>;
      by_month: Array<Record<string, unknown>>;
    };
    expect(detail.center_id).toBe(CENTER_A);
    expect(Object.keys(detail.by_fee_head[0]!).sort()).toEqual([
      'commission_poisha',
      'entry_count',
      'fee_head_id',
      'fee_head_name',
      'gross_poisha',
      'net_poisha',
      'vat_poisha',
    ]);
    expect(Object.keys(detail.by_month[0]!).sort()).toEqual([
      'commission_poisha',
      'entry_count',
      'gross_poisha',
      'month',
      'net_poisha',
      'vat_poisha',
    ]);
    expect(typeof detail.by_fee_head[0]!.gross_poisha).toBe('string');
    expect(typeof detail.by_month[0]!.net_poisha).toBe('string');
  });

  it('students returns the least-data key set and no guardian or photo fields', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[2].run());

    expect(result.status).toBe(200);
    expect(rpcCalls[0]).toEqual({
      name: 'franchisor_student_history',
      args: {
        p_actor_id: FRANCHISOR_USER,
        p_center_id: CENTER_A,
        p_from_month: '2026-01',
        p_to_month: '2026-12',
      },
    });
    const rows = result.body?.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'amount_poisha',
      'entry_date',
      'entry_number',
      'fee_head_name',
      'period_month',
      'roll_no',
      'student_name',
    ]);
    expect(typeof rows[0]!.amount_poisha).toBe('string');
    expect(typeof rows[0]!.entry_number).toBe('string');
    const serialized = JSON.stringify(result.body);
    for (const forbidden of ['guardian', 'photo', 'whatsapp', 'address', 'phone', 'email']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden);
    }
  });

  it('commission calls franchisor_commission with string poisha', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[3].run());

    expect(result.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'franchisor_commission',
        args: {
          p_actor_id: FRANCHISOR_USER,
          p_from_month: '2026-01',
          p_to_month: '2026-12',
        },
      },
    ]);
    const rows = result.body?.rows as Array<Record<string, unknown>>;
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'center_id',
      'center_name',
      'commission_due_poisha',
      'commission_paid_poisha',
      'month',
    ]);
    expect(typeof rows[0]!.commission_due_poisha).toBe('string');
    expect(typeof rows[0]!.commission_paid_poisha).toBe('string');
  });

  it('access log returns only rows whose franchisor_profile_id is the caller', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[4].run());

    expect(result.status).toBe(200);
    expect(accessLogReads).toBe(1);
    expect(rpcCalls).toEqual([]);
    const rows = result.body?.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe('log-own');
    expect(rows[0]!.franchisor_profile_id).toBe(FRANCHISOR_USER);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'at',
      'center_id',
      'filters',
      'franchisor_profile_id',
      'id',
      'report',
    ]);
  });
});

describe('franchisor gating and validation', () => {
  it('refuses an aal1 franchisor on every route with 403 assurance_required and zero data calls', async () => {
    setCaller('franchisor', { aal: 'aal1' });

    for (const route of FRANCHISOR_ROUTES) {
      const result = await outcome(() => route.run());
      expect({ label: route.label, status: result.status, message: result.message }).toEqual({
        label: route.label,
        status: 403,
        message: 'assurance_required',
      });
    }
    expect(rpcCalls).toEqual([]);
    expect(accessLogReads).toBe(0);
  });

  it('refuses every non-franchisor role on every franchisor route', async () => {
    for (const role of ['owner', 'admin', 'staff', 'super_admin'] as const) {
      setCaller(role);
      for (const route of FRANCHISOR_ROUTES) {
        const result = await outcome(() => route.run());
        expect(result.status, `${role} reached ${route.label}`).toBe(403);
      }
    }
    expect(rpcCalls).toEqual([]);
    expect(accessLogReads).toBe(0);
  });

  it('validates month ranges, center ids and report names before any RPC', async () => {
    const missingMonths = await outcome(() =>
      overviewRoute.GET(apiEvent('/api/v1/franchisor/overview')),
    );
    expect({ status: missingMonths.status, body: missingMonths.body }).toEqual({
      status: 400,
      body: { error: 'invalid_month_range' },
    });

    const reversed = await outcome(() =>
      overviewRoute.GET(
        apiEvent('/api/v1/franchisor/overview?from_month=2026-12&to_month=2026-01'),
      ),
    );
    expect(reversed.status).toBe(400);
    expect(reversed.body).toEqual({ error: 'invalid_month_range' });

    const badId = await outcome(() =>
      centerRoute.GET(
        apiEvent('/api/v1/franchisor/center/not-a-uuid', 'GET', {
          params: { id: 'not-a-uuid' },
        }),
      ),
    );
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'invalid_payload' });

    const missingCenter = await outcome(() =>
      studentsRoute.GET(apiEvent(`/api/v1/franchisor/students${RANGE}`)),
    );
    expect(missingCenter.status).toBe(400);
    expect(missingCenter.body).toEqual({ error: 'invalid_payload' });

    const badCenter = await outcome(() =>
      studentsRoute.GET(apiEvent(`/api/v1/franchisor/students${RANGE}&center_id=bad`)),
    );
    expect(badCenter.status).toBe(400);
    expect(badCenter.body).toEqual({ error: 'invalid_payload' });

    const badReport = await outcome(() =>
      exportRoute.GET(apiEvent(`/api/v1/franchisor/export${RANGE}&report=nope`)),
    );
    expect(badReport.status).toBe(400);
    expect(badReport.body).toEqual({ error: 'invalid_payload' });

    const exportNoCenter = await outcome(() =>
      exportRoute.GET(apiEvent(`/api/v1/franchisor/export${RANGE}&report=student_history`)),
    );
    expect(exportNoCenter.status).toBe(400);
    expect(exportNoCenter.body).toEqual({ error: 'invalid_payload' });

    expect(rpcCalls).toEqual([]);
  });

  it('passes through the two documented 422 RPC refusals and hides unexpected failures', async () => {
    rpcErrors.franchisor_revenue_by_center = '422 franchisor_center_not_granted';
    const notGranted = await outcome(() => FRANCHISOR_ROUTES[0].run());
    expect(notGranted.status).toBe(422);
    expect(notGranted.body).toEqual({ error: '422 franchisor_center_not_granted' });

    rpcErrors.franchisor_center_detail = '422 invalid_month_range';
    const badRange = await outcome(() => FRANCHISOR_ROUTES[1].run());
    expect(badRange.status).toBe(422);
    expect(badRange.body).toEqual({ error: '422 invalid_month_range' });

    rpcErrors.franchisor_student_history = '422 franchisor_center_not_granted';
    const students = await outcome(() => FRANCHISOR_ROUTES[2].run());
    expect(students.status).toBe(422);
    expect(students.body).toEqual({ error: '422 franchisor_center_not_granted' });

    rpcErrors.franchisor_commission = 'database exploded: secret detail';
    const failed = await outcome(() => FRANCHISOR_ROUTES[3].run());
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'internal_error' });
    expect(JSON.stringify(failed.body)).not.toContain('secret');
  });
});

describe('GET /api/v1/franchisor/export', () => {
  it('writes escaped CSV through the shared helper with the fixed filename prefix', async () => {
    const result = await outcome(() => FRANCHISOR_ROUTES[5].run());

    expect(result.status).toBe(200);
    const response = result.response!;
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="franchisor-export-student_history-2026-01-2026-12.csv"',
    );

    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder('utf-8').decode(bytes.slice(3)).split('\r\n');
    expect(lines[0]).toBe(
      'Roll No,Student Name,Fee Head,Period Month,Amount (BDT),Entry Date,Entry Number',
    );
    expect(lines[1]).toBe("R-1,'=cmd(),'=SUM(A1),2026-12,1200.00,2026-12-05,42");

    expect(rpcCalls.map((call) => call.name)).toEqual([
      'franchisor_student_history',
      'fn_franchisor_log_access',
    ]);
    expect(rpcCalls[0]!.args).toEqual({
      p_actor_id: FRANCHISOR_USER,
      p_center_id: CENTER_A,
      p_from_month: '2026-01',
      p_to_month: '2026-12',
    });
    expect(rpcCalls[1]!.args).toEqual({
      p_franchisor_profile_id: FRANCHISOR_USER,
      p_center_id: CENTER_A,
      p_report: 'export',
      p_filters: {
        export_report: 'student_history',
        from_month: '2026-01',
        to_month: '2026-12',
      },
    });
  });

  it('writes one export log row per center touched for the overview export', async () => {
    const result = await outcome(() =>
      exportRoute.GET(apiEvent(`/api/v1/franchisor/export${RANGE}&report=revenue_by_center`)),
    );
    expect(result.status).toBe(200);
    expect(rpcCalls.filter((call) => call.name === 'fn_franchisor_log_access')).toHaveLength(1);
    expect(rpcCalls[1]!.args.p_report).toBe('export');
  });
});

describe('franchisor auth context (R6)', () => {
  it('lets a franchisor with NULL center through getCallerContext with only the franchisor capability', async () => {
    setCaller('franchisor', { centerId: null });
    const caller = await getCallerContext(apiEvent('/api/v1/auth/session'));
    expect(caller.role).toBe('franchisor');
    expect(caller.centerId).toBeNull();
    // CLT-T-138: Step 3 adds the franchisor-only read capability; no seat or center
    // capability is licensed to the role.
    expect([...caller.capabilities]).toEqual(['franchisor.view']);
  });

  it('still refuses a NULL-center non-seat role with 403 no center assigned', async () => {
    for (const role of ['owner', 'admin', 'staff'] as const) {
      setCaller(role, { centerId: null });
      try {
        await getCallerContext(apiEvent('/api/v1/auth/session'));
        throw new Error('expected refusal');
      } catch (thrown) {
        const httpError = thrown as { status?: number; body?: { message?: string } };
        expect(httpError.status).toBe(403);
        expect(httpError.body?.message).toBe('unauthorized: profile has no center assigned');
      }
    }
  });

  it('still lets the seat with NULL center through', async () => {
    setCaller('super_admin', { centerId: null });
    const caller = await getCallerContext(apiEvent('/api/v1/auth/session'));
    expect(caller.role).toBe('super_admin');
    expect(caller.centerId).toBeNull();
  });
});

describe('CLT-T-138r2 self-service security route', () => {
  function securityCall(method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown) {
    return outcome(() => {
      const handler = (securityRoute as Record<string, unknown>)[method] as
        ((event: RequestEvent) => Promise<Response> | Response) | undefined;
      if (!handler) throw Object.assign(new Error('method missing'), { status: 405, body: {} });
      return handler(
        apiEvent('/api/v1/admin/super/security', method, body === undefined ? {} : { body }),
      );
    });
  }

  it('admits a franchisor to read its factor state and issue/consume recovery codes', async () => {
    setCaller('franchisor', { centerId: null, aal: 'aal1' });

    const initial = await securityCall('GET');
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ factors: false, recoveryCodesRemaining: 0 });

    // The browser enrols/challenges/verifies through GoTrue's own-session MFA calls;
    // once a verified factor exists the route's POST is the server-side step.
    mfaFactors = [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }];
    const listed = await securityCall('GET');
    expect(listed.status).toBe(200);
    expect(listed.body?.factors).toBe(true);

    const issued = await securityCall('POST');
    expect(issued.status).toBe(200);
    const codes = issued.body?.codes as string[];
    expect(codes).toHaveLength(10);
    expect(mfaMetadata[FRANCHISOR_USER]?.mfa_recovery).toBeDefined();
    expect(rpcCalls.map((call) => call.name)).toContain('log_audit_event');
    const auditCall = rpcCalls.find((call) => call.name === 'log_audit_event');
    expect(auditCall?.args.p_actor_id).toBe(FRANCHISOR_USER);

    const recovered = await securityCall('PUT', { code: codes[0] });
    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual({ recovered: true, factorsCleared: 1 });
    expect(mfaDeletedFactorIds).toEqual(['factor-1']);
  });

  it('still refuses owner, admin and staff on the security route', async () => {
    for (const role of ['owner', 'admin', 'staff'] as const) {
      setCaller(role);
      for (const method of ['GET', 'POST', 'PUT'] as const) {
        const result = await securityCall(
          method,
          method === 'PUT' ? { code: 'ABCD-EFGH-JKMN' } : undefined,
        );
        expect(result.status, `${role} reached ${method} security`).toBe(403);
      }
    }
    expect(rpcCalls).toEqual([]);
  });

  it('keeps the seat security behavior unchanged', async () => {
    setCaller('super_admin', { centerId: null, aal: 'aal2' });

    const initial = await securityCall('GET');
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ factors: false, recoveryCodesRemaining: 0 });

    const withoutFactor = await securityCall('POST');
    expect(withoutFactor.status).toBe(403);
    expect(withoutFactor.message).toBe('factor_required');

    mfaFactors = [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }];
    const issued = await securityCall('POST');
    expect(issued.status).toBe(200);
    expect((issued.body?.codes as string[]).length).toBe(10);
  });
});

describe('seat-only franchisor accounts and grants routes', () => {
  it('GET accounts lists grant state and last access', async () => {
    setCaller('super_admin', { centerId: null });
    poolAccounts = [
      {
        id: PROFILE_ID,
        full_name: 'Head Office',
        email: 'head@example.com',
        active: true,
        created_at: '2026-12-01T00:00:00.000Z',
        grant_count: 2,
        granted_center_ids: [CENTER_A, CENTER_B],
        last_access_at: '2026-12-17T10:00:00.000Z',
      },
    ];

    const result = await outcome(() =>
      accountsRoute.GET(apiEvent('/api/v1/admin/super/franchisor/accounts')),
    );
    expect(result.status).toBe(200);
    expect(result.body?.accounts).toEqual([
      {
        profileId: PROFILE_ID,
        email: 'head@example.com',
        name: 'Head Office',
        active: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        grantCount: 2,
        grantedCenterIds: [CENTER_A, CENTER_B],
        lastAccessAt: '2026-12-17T10:00:00.000Z',
      },
    ]);
    expect(rpcCalls).toEqual([]);
  });

  it('POST accounts creates and deactivates through admin_manage_franchisor', async () => {
    setCaller('super_admin', { centerId: null });
    rpcData.admin_manage_franchisor = {
      profile_id: PROFILE_ID,
      email: 'head@example.com',
      name: 'Head Office',
      active: true,
    };

    const created = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: { action: 'create', email: 'head@example.com', name: 'Head Office' },
        }),
      ),
    );
    expect(created.status).toBe(201);
    expect(created.body?.account).toEqual(rpcData.admin_manage_franchisor);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_franchisor',
        args: {
          p_actor_id: 'user-super_admin',
          p_action: 'create',
          p_email: 'head@example.com',
          p_name: 'Head Office',
          p_profile_id: null,
        },
      },
    ]);

    rpcCalls = [];
    rpcData.admin_manage_franchisor = { profile_id: PROFILE_ID, active: false };
    const deactivated = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: { action: 'deactivate', profile_id: PROFILE_ID },
        }),
      ),
    );
    expect(deactivated.status).toBe(200);
    expect(deactivated.body?.account).toEqual({ profile_id: PROFILE_ID, active: false });
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_franchisor',
        args: {
          p_actor_id: 'user-super_admin',
          p_action: 'deactivate',
          p_email: '',
          p_name: '',
          p_profile_id: PROFILE_ID,
        },
      },
    ]);
  });

  it('GET grants lists grants with center names', async () => {
    setCaller('super_admin', { centerId: null });
    poolGrants = [
      {
        id: GRANT_ID,
        franchisor_profile_id: PROFILE_ID,
        center_id: CENTER_A,
        center_code: 'MHK',
        center_name: 'MHK Center',
        granted_by: 'seat-user',
        granted_at: '2026-12-10T00:00:00.000Z',
        revoked_at: null,
      },
    ];

    const result = await outcome(() =>
      grantsRoute.GET(apiEvent('/api/v1/admin/super/franchisor/grants')),
    );
    expect(result.status).toBe(200);
    expect(result.body?.grants).toEqual([
      {
        id: GRANT_ID,
        franchisorProfileId: PROFILE_ID,
        centerId: CENTER_A,
        centerCode: 'MHK',
        centerName: 'MHK Center',
        grantedBy: 'seat-user',
        grantedAt: '2026-12-10T00:00:00.000Z',
        revokedAt: null,
      },
    ]);
  });

  it('POST grants grants and revokes through admin_manage_franchisor_grant', async () => {
    setCaller('super_admin', { centerId: null });
    const grantRow = {
      id: GRANT_ID,
      franchisor_profile_id: PROFILE_ID,
      center_id: CENTER_A,
      granted_by: 'seat-user',
      granted_at: '2026-12-10T00:00:00.000Z',
      revoked_at: null,
    };
    rpcData.admin_manage_franchisor_grant = grantRow;

    const granted = await outcome(() =>
      grantsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/grants', 'POST', {
          body: { action: 'grant', profile_id: PROFILE_ID, center_id: CENTER_A },
        }),
      ),
    );
    expect(granted.status).toBe(201);
    expect(granted.body?.grant).toEqual(grantRow);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_franchisor_grant',
        args: {
          p_actor_id: 'user-super_admin',
          p_franchisor_profile_id: PROFILE_ID,
          p_center_id: CENTER_A,
          p_action: 'grant',
        },
      },
    ]);

    rpcCalls = [];
    rpcData.admin_manage_franchisor_grant = {
      ...grantRow,
      revoked_at: '2026-12-11T00:00:00.000Z',
    };
    const revoked = await outcome(() =>
      grantsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/grants', 'POST', {
          body: { action: 'revoke', profile_id: PROFILE_ID, center_id: CENTER_A },
        }),
      ),
    );
    expect(revoked.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_franchisor_grant',
        args: {
          p_actor_id: 'user-super_admin',
          p_franchisor_profile_id: PROFILE_ID,
          p_center_id: CENTER_A,
          p_action: 'revoke',
        },
      },
    ]);
  });

  it('refuses every non-seat role on accounts and grants, and an aal1 seat with assurance_required', async () => {
    const routes = [
      () => outcome(() => accountsRoute.GET(apiEvent('/api/v1/admin/super/franchisor/accounts'))),
      () =>
        outcome(() =>
          accountsRoute.POST(
            apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
              body: { action: 'create', email: 'head@example.com', name: 'Head Office' },
            }),
          ),
        ),
      () => outcome(() => grantsRoute.GET(apiEvent('/api/v1/admin/super/franchisor/grants'))),
      () =>
        outcome(() =>
          grantsRoute.POST(
            apiEvent('/api/v1/admin/super/franchisor/grants', 'POST', {
              body: { action: 'grant', profile_id: PROFILE_ID, center_id: CENTER_A },
            }),
          ),
        ),
    ];

    for (const role of ['owner', 'admin', 'staff', 'franchisor'] as const) {
      setCaller(role);
      for (const run of routes) {
        const result = await run();
        expect(result.status, `${role} reached a seat franchisor route`).toBe(403);
      }
    }
    expect(rpcCalls).toEqual([]);

    setCaller('super_admin', { centerId: null, aal: 'aal1' });
    for (const run of routes) {
      const result = await run();
      expect({ status: result.status, message: result.message }).toEqual({
        status: 403,
        message: 'assurance_required',
      });
    }
    expect(rpcCalls).toEqual([]);
  });

  it('validates POST payloads and maps RPC errors', async () => {
    setCaller('super_admin', { centerId: null });

    const badCreate = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: { action: 'create', email: 'not-an-email', name: '' },
        }),
      ),
    );
    expect(badCreate.status).toBe(400);
    expect(badCreate.body).toEqual({ error: 'invalid_payload' });

    const badGrant = await outcome(() =>
      grantsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/grants', 'POST', {
          body: { action: 'grant', profile_id: 'bad', center_id: CENTER_A },
        }),
      ),
    );
    expect(badGrant.status).toBe(400);
    expect(badGrant.body).toEqual({ error: 'invalid_payload' });

    const badJson = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: undefined,
        }),
      ),
    );
    // Empty body is invalid JSON.
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    rpcErrors.admin_manage_franchisor = '409 franchisor_account_exists';
    const conflict = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: { action: 'create', email: 'head@example.com', name: 'Head Office' },
        }),
      ),
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body).toEqual({ error: '409 franchisor_account_exists' });

    rpcErrors.admin_manage_franchisor = 'boom secret internals';
    const failed = await outcome(() =>
      accountsRoute.POST(
        apiEvent('/api/v1/admin/super/franchisor/accounts', 'POST', {
          body: { action: 'create', email: 'head@example.com', name: 'Head Office' },
        }),
      ),
    );
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'internal_error' });
    expect(JSON.stringify(failed.body)).not.toContain('secret');
  });
});
