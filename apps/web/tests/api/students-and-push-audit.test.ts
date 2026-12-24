import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-113 — API audit fixes for students and sync push (plan 024 §8.3–8.4).
 *
 * Covers B1 (create_student and fee head rates in sync/push), M1 + m3 (staff PATCH and
 * photoPath removal), M3 (manual fee VAT on the push route), and m6 + m7 (draft rate
 * route role gate, JSON validation and per-head 100% deduction cap).
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const STUDENT_ID = '44444444-4444-4444-8444-444444444444';
const FEE_HEAD_ID = '55555555-5555-4555-8555-555555555555';
const TUITION_HEAD_ID = '66666666-6666-4666-8666-666666666666';
const METHOD_ID = '77777777-7777-4777-8777-777777777777';
const PROFILE_ID = '88888888-8888-4888-8888-888888888888';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin';
type Row = Record<string, unknown>;
type RpcError = { message: string } | null;

let callerRole: Role = 'owner';
let callerCenterId: string | null = CENTER_A;
let callerActive = true;
let tables: Record<string, Row[]> = {};
let tableErrors: Record<string, RpcError> = {};
let inserts: Array<{ table: string; payload: unknown }> = [];
let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let studentRpcError: RpcError = null;
let draftRpcError: RpcError = null;
let pushRpcError: RpcError = null;
let ipCounter = 0;

const baseProfile: Row = {
  id: PROFILE_ID,
  center_id: CENTER_A,
  version: 2,
  status: 'published',
  effective_from: '2026-01-01',
  vat_mode: 'percent_of_gross',
  vat_bp: 500,
  commission_base: 'gross_minus_vat',
  commission_bp: 2000,
  charges_borne_by: 'business',
  method_rates: [{ method_id: METHOD_ID, charge_bp: 115 }],
};

const baseHeadRate: Row = {
  center_id: CENTER_A,
  rate_profile_id: PROFILE_ID,
  fee_head_id: FEE_HEAD_ID,
  amount_poisha: '100000',
  vat_mode: 'manual',
  vat_bp: 0,
  vat_poisha: '5000',
  commission_bp: 1000,
};

interface FakeQuery {
  select(columns?: string): FakeQuery;
  eq(column: string, value: unknown): FakeQuery;
  lte(column: string, value: unknown): FakeQuery;
  order(column: string, options?: { ascending?: boolean }): FakeQuery;
  limit(count: number): FakeQuery;
  insert(payload: unknown): Promise<{ data: null; error: null }>;
  maybeSingle(): Promise<{ data: Row | null; error: RpcError }>;
  single(): Promise<{ data: Row | null; error: RpcError }>;
  then<TResult1 = { data: Row[]; error: RpcError }, TResult2 = never>(
    onFulfilled?:
      ((value: { data: Row[]; error: RpcError }) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
}

function tableBuilder(table: string): FakeQuery {
  const filters: Array<(row: Row) => boolean> = [];
  let limitCount: number | null = null;
  const resolveRows = (): Row[] => {
    let rows = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
    if (limitCount !== null) rows = rows.slice(0, limitCount);
    return rows;
  };
  const chain: FakeQuery = {
    select: () => chain,
    eq: (column, value) => {
      filters.push((row) => row[column] === value);
      return chain;
    },
    lte: (column, value) => {
      filters.push((row) => String(row[column]) <= String(value));
      return chain;
    },
    order: () => chain,
    limit: (count) => {
      limitCount = count;
      return chain;
    },
    insert: (payload) => {
      inserts.push({ table, payload });
      return Promise.resolve({ data: null, error: null });
    },
    maybeSingle: async () => {
      const error = tableErrors[table] ?? null;
      if (error) return { data: null, error };
      return { data: resolveRows()[0] ?? null, error: null };
    },
    single: async () => {
      const error = tableErrors[table] ?? null;
      if (error) return { data: null, error };
      return { data: resolveRows()[0] ?? null, error: null };
    },
    then: (onFulfilled, onRejected) =>
      Promise.resolve({ data: resolveRows(), error: null }).then(onFulfilled, onRejected),
  };
  return chain;
}

const fakeClient = {
  from: (table: string) => tableBuilder(table),
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    if (name === 'rpc_push_sync_op') {
      if (pushRpcError) return { data: null, error: pushRpcError };
      const ops =
        (args.p_ops as Array<{
          opId: string;
          type: string;
          payload?: Record<string, unknown>;
        }>) ?? [];
      const results = ops.map((op) =>
        op.type === 'create_student'
          ? {
              opId: op.opId,
              status: 'ok',
              studentId: (op.payload?.id as string | undefined) ?? null,
              roll_no: 'BANS2261215001',
            }
          : { opId: op.opId, status: 'ok' },
      );
      return { data: { results }, error: null };
    }
    if (name === 'admin_manage_student') {
      if (studentRpcError) return { data: null, error: studentRpcError };
      const action = args.p_action as string;
      if (action === 'duplicate_check') {
        return { data: { duplicate: false, duplicate_count: 0 }, error: null };
      }
      if (action === 'create') {
        const payload = (args.p_payload ?? {}) as Record<string, unknown>;
        return {
          data: {
            student_id: (payload.id as string | undefined) ?? args.p_student_id,
            roll_no: 'BANS2261215001',
            status: 'active',
          },
          error: null,
        };
      }
      const payload = (args.p_payload ?? {}) as Record<string, unknown>;
      return {
        data: {
          student_id: args.p_student_id,
          roll_no: 'BANS2261213001',
          status: 'active',
          photo_path: payload.photoPath ?? null,
        },
        error: null,
      };
    }
    if (name === 'create_or_update_draft_rate_profile') {
      if (draftRpcError) return { data: null, error: draftRpcError };
      return { data: '00000000-0000-4000-8000-000000000999', error: null };
    }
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
    aal: 'aal2',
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

const { POST: pushPost } = await import('../../src/routes/api/v1/sync/push/+server');
const { PATCH: studentPatch } = await import('../../src/routes/api/v1/students/[id]/+server');
const { POST: studentsPost } = await import('../../src/routes/api/v1/students/+server');
const { POST: draftPost } = await import('../../src/routes/api/v1/admin/rates/draft/+server');

function nextIp(): string {
  ipCounter += 1;
  return `10.0.0.${ipCounter}`;
}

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
  const init: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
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
    getClientAddress: () => nextIp(),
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

function pushRequest(ops: unknown[], centerId: string | undefined = CENTER_A): RequestEvent {
  return apiEvent('/api/v1/sync/push', 'POST', {
    body: { ...(centerId ? { centerId } : {}), deviceId: DEVICE_ID, ops },
  });
}

function pushOp(
  type: string,
  payload: Record<string, unknown>,
  maxKnownRateVersion = 2,
): Record<string, unknown> {
  return {
    opId: crypto.randomUUID(),
    type,
    payload,
    clientCreatedAt: new Date().toISOString(),
    maxKnownRateVersion,
  };
}

function headFeeEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    entryDate: '2026-12-15',
    customerName: 'Fee Student',
    methodId: METHOD_ID,
    grossPoisha: '100000',
    vatInputPoisha: '5000',
    vatPoisha: '5000',
    commissionPoisha: '9500',
    chargePoisha: '1150',
    businessChargePoisha: '1150',
    customerChargePoisha: '0',
    netAfterDeductionsPoisha: '84350',
    rateProfileId: PROFILE_ID,
    txnRef: `TX-${crypto.randomUUID()}`,
    studentId: STUDENT_ID,
    feeHeadId: FEE_HEAD_ID,
    periodMonth: '2026-12-01',
    snapshot: {
      rateProfileId: PROFILE_ID,
      engineVersion: 1,
      version: 2,
      vat: { mode: 'manual', bp: 0 },
      commission: { bp: 1000, base: 'gross_minus_vat' },
      chargeBp: 115,
      chargesBorneBy: 'business',
      rounding: 'half_up',
    },
    ...overrides,
  };
}

beforeEach(() => {
  callerRole = 'owner';
  callerCenterId = CENTER_A;
  callerActive = true;
  tables = {
    devices: [{ revoked: false }],
    rate_profiles: [{ ...baseProfile }],
    fee_head_rates: [{ ...baseHeadRate }],
    entries: [],
    sync_ops: [],
    audit_log: [],
  };
  tableErrors = {};
  inserts = [];
  rpcCalls = [];
  studentRpcError = null;
  draftRpcError = null;
  pushRpcError = null;
});

describe('POST /api/v1/sync/push — B1 and M3', () => {
  it('accepts create_student offline registration operations', async () => {
    const opId = crypto.randomUUID();
    const studentId = crypto.randomUUID();
    const op = pushOp('create_student', {
      id: studentId,
      centerId: CENTER_A,
      name: 'New Student',
      guardianName: 'Guardian',
      guardianPhone1: '01711111111',
      enrolledOn: '2026-12-15',
      photoPath: null,
    });
    op.opId = opId;

    const result = await call(pushPost, pushRequest([op]));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId, status: 'ok', studentId, roll_no: 'BANS2261215001' }],
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('rpc_push_sync_op');
  });

  it('validates a fee entry snapshot against fee_head_rates, not centre defaults', async () => {
    const op = pushOp('create_entry', headFeeEntry());
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ results: [{ opId: op.opId, status: 'ok' }] });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('rpc_push_sync_op');
    expect(inserts.filter((entry) => entry.table === 'sync_ops')).toEqual([]);
  });

  it('rejects a fee entry snapshot that uses centre defaults instead of the fee head rate', async () => {
    const op = pushOp(
      'create_entry',
      headFeeEntry({
        commissionPoisha: '19000',
        netAfterDeductionsPoisha: '74850',
        snapshot: {
          rateProfileId: PROFILE_ID,
          engineVersion: 1,
          version: 2,
          vat: { mode: 'manual', bp: 0 },
          commission: { bp: 2000, base: 'gross_minus_vat' },
          chargeBp: 115,
          chargesBorneBy: 'business',
          rounding: 'half_up',
        },
      }),
    );

    const result = await call(pushPost, pushRequest([op]));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId: op.opId, status: 'rejected', reason: 'rate_profile_date_mismatch' }],
    });
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a fee entry when its fee head rate is missing', async () => {
    tables.fee_head_rates = [];
    const op = pushOp('create_entry', headFeeEntry());
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId: op.opId, status: 'rejected', reason: 'fee_head_rate_missing' }],
    });
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a fee entry when the fee head rate query fails', async () => {
    tableErrors.fee_head_rates = { message: 'fee_head_rates unavailable' };
    const op = pushOp('create_entry', headFeeEntry());
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId: op.opId, status: 'rejected', reason: 'fee_head_rate_missing' }],
    });
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a manual fee entry whose VAT input differs from the fee head fixed VAT', async () => {
    const op = pushOp(
      'create_entry',
      headFeeEntry({
        vatInputPoisha: '4000',
        vatPoisha: '4000',
        commissionPoisha: '9600',
        netAfterDeductionsPoisha: '85250',
      }),
    );
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId: op.opId, status: 'rejected', reason: 'calc_mismatch' }],
    });
    expect(rpcCalls).toEqual([]);
    expect(
      inserts.some(
        (entry) =>
          entry.table === 'sync_ops' &&
          (entry.payload as { reason?: string }).reason === 'calc_mismatch',
      ),
    ).toBe(true);
    expect(
      inserts.some(
        (entry) =>
          entry.table === 'audit_log' &&
          (entry.payload as { action?: string }).action === 'sync.calc_mismatch',
      ),
    ).toBe(true);
  });

  it('rejects a manual fee entry with no VAT input at all', async () => {
    const payload = headFeeEntry();
    delete payload.vatInputPoisha;
    const op = pushOp('create_entry', payload);
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      results: [{ opId: op.opId, status: 'rejected', reason: 'calc_mismatch' }],
    });
    expect(rpcCalls).toEqual([]);
  });

  it('accepts supersede_entry with an explicit replacement feeHeadId', async () => {
    const originalEntryId = crypto.randomUUID();
    const op = pushOp('supersede_entry', {
      originalEntryId,
      replacement: headFeeEntry(),
    });
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ results: [{ opId: op.opId, status: 'ok' }] });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('rpc_push_sync_op');
  });

  it('resolves a supersede_entry feeHeadId from originalEntryId when the replacement omits it', async () => {
    const originalEntryId = crypto.randomUUID();
    tables.entries = [{ id: originalEntryId, center_id: CENTER_A, fee_head_id: FEE_HEAD_ID }];
    const replacement = headFeeEntry();
    delete replacement.feeHeadId;

    tables.fee_head_rates = [];
    const missingOp = pushOp('supersede_entry', { originalEntryId, replacement });
    const missing = await call(pushPost, pushRequest([missingOp]));
    expect(missing.status).toBe(200);
    expect(missing.body).toEqual({
      results: [{ opId: missingOp.opId, status: 'rejected', reason: 'fee_head_rate_missing' }],
    });

    tables.fee_head_rates = [{ ...baseHeadRate }];
    const op = pushOp('supersede_entry', { originalEntryId, replacement });
    const result = await call(pushPost, pushRequest([op]));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ results: [{ opId: op.opId, status: 'ok' }] });
  });

  it('keeps free-text entries working without a fee head rate lookup', async () => {
    tables.fee_head_rates = [];
    const op = pushOp('create_entry', {
      id: crypto.randomUUID(),
      entryDate: '2026-12-15',
      customerName: 'Walk-in Customer',
      methodId: METHOD_ID,
      grossPoisha: '100000',
      vatPoisha: '5000',
      commissionPoisha: '19000',
      chargePoisha: '1150',
      businessChargePoisha: '1150',
      customerChargePoisha: '0',
      netAfterDeductionsPoisha: '74850',
      rateProfileId: PROFILE_ID,
      txnRef: `TX-${crypto.randomUUID()}`,
      snapshot: {
        rateProfileId: PROFILE_ID,
        engineVersion: 1,
        version: 2,
        vat: { mode: 'percent_of_gross', bp: 500 },
        commission: { bp: 2000, base: 'gross_minus_vat' },
        chargeBp: 115,
        chargesBorneBy: 'business',
        rounding: 'half_up',
      },
    });
    const result = await call(pushPost, pushRequest([op]));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ results: [{ opId: op.opId, status: 'ok' }] });
    expect(rpcCalls).toHaveLength(1);
  });
});

describe('PATCH /api/v1/students/[id] and POST /api/v1/students — M1 and m3', () => {
  function studentPatchEvent(body: unknown): RequestEvent {
    return apiEvent(`/api/v1/students/${STUDENT_ID}`, 'PATCH', {
      body,
      params: { id: STUDENT_ID },
    });
  }

  it('refuses staff PII, status and photoPath changes with 403 unauthorized', async () => {
    callerRole = 'staff';
    for (const body of [
      { action: 'update', name: 'Changed Name' },
      { action: 'update', guardianPhone1: '01700000000' },
      { action: 'update', status: 'inactive' },
      { action: 'update', photoPath: 'forged/photo.jpg' },
      { action: 'withdraw' },
    ]) {
      const result = await call(studentPatch, studentPatchEvent(body));
      expect(result.status).toBe(403);
      expect(result.body).toEqual({ error: 'unauthorized' });
    }
    expect(rpcCalls).toEqual([]);
  });

  it('lets staff send only action update plus tuitionFeeHeadId', async () => {
    callerRole = 'staff';
    const result = await call(
      studentPatch,
      studentPatchEvent({ action: 'update', tuitionFeeHeadId: TUITION_HEAD_ID }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_student',
        args: {
          p_actor_id: USER_ID,
          p_center_id: CENTER_A,
          p_action: 'update',
          p_student_id: STUDENT_ID,
          p_payload: { tuitionFeeHeadId: TUITION_HEAD_ID },
        },
      },
    ]);
  });

  it('drops photoPath from admin PATCH payloads', async () => {
    callerRole = 'owner';
    const result = await call(
      studentPatch,
      studentPatchEvent({
        action: 'update',
        name: 'Renamed Student',
        photoPath: `${CENTER_A}/${STUDENT_ID}.jpg`,
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.args.p_payload).toEqual({ name: 'Renamed Student' });
  });

  it('drops photoPath from POST /api/v1/students create payloads', async () => {
    callerRole = 'staff';
    const studentId = crypto.randomUUID();
    const result = await call(
      studentsPost,
      apiEvent('/api/v1/students', 'POST', {
        body: {
          id: studentId,
          name: 'New Student',
          guardianName: 'Guardian',
          guardianPhone1: '01711111111',
          enrolledOn: '2026-12-15',
          photoPath: 'forged/client.jpg',
        },
      }),
    );

    expect(result.status).toBe(201);
    const createCall = rpcCalls.find(
      (call) => call.name === 'admin_manage_student' && call.args.p_action === 'create',
    );
    expect(createCall).toBeDefined();
    expect(createCall?.args.p_payload).not.toHaveProperty('photoPath');
    expect(createCall?.args.p_payload).toMatchObject({ id: studentId, name: 'New Student' });
  });
});

describe('POST /api/v1/admin/rates/draft — m6 and m7', () => {
  function draftBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      effectiveFrom: '2027-01-01',
      vat: { mode: 'manual', amountPoisha: '0' },
      commission: { mode: 'percent', rateBp: 2000, base: 'gross_minus_vat' },
      methodRates: [{ payment_method_id: METHOD_ID, fee_bp: 115, charges_borne_by: 'business' }],
      feeHeadRates: [
        {
          fee_head_id: FEE_HEAD_ID,
          amount_poisha: '300000',
          vat_mode: 'manual',
          vat_bp: 0,
          vat_poisha: '5000',
          commission_mode: 'percent',
          commission_bp: 1000,
          commission_poisha: '0',
        },
      ],
      ...overrides,
    };
  }

  function draftEvent(options: { body?: unknown; rawBody?: string } = {}): RequestEvent {
    return apiEvent('/api/v1/admin/rates/draft', 'POST', options);
  }

  it('returns 400 invalid_json on malformed JSON', async () => {
    callerRole = 'admin';
    const result = await call(draftPost, draftEvent({ rawBody: '{not-json' }));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'invalid_json' });
    expect(rpcCalls).toEqual([]);
  });

  it('refuses non-admin roles through the shared role gate', async () => {
    callerRole = 'staff';
    const result = await call(draftPost, draftEvent({ body: draftBody() }));

    expect(result.status).toBe(403);
    expect(rpcCalls).toEqual([]);
  });

  it('returns 422 when a head percent commission plus VAT exceeds 10,000 basis points', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'percent_of_gross',
              vat_bp: 6000,
              vat_poisha: '0',
              commission_mode: 'percent',
              commission_bp: 4000,
              commission_poisha: '0',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(422);
    expect(result.body).toMatchObject({ error: 'deductions_exceed_100_percent' });
    expect(rpcCalls).toEqual([]);
  });

  it('returns 422 when a fixed commission exceeds the base amount in manual VAT mode', async () => {
    callerRole = 'owner';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'fixed',
              commission_bp: 0,
              commission_poisha: '300001',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(422);
    expect(result.body).toMatchObject({ error: 'deductions_exceed_100_percent' });
    expect(rpcCalls).toEqual([]);
  });

  it('returns 422 when a fixed business method charge exceeds the head amount', async () => {
    callerRole = 'owner';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          methodRates: [
            {
              payment_method_id: METHOD_ID,
              charge_mode: 'fixed',
              fee_bp: 0,
              charge_poisha: '300001',
              charges_borne_by: 'business',
            },
          ],
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'percent',
              commission_bp: 0,
              commission_poisha: '0',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(422);
    expect(result.body).toMatchObject({ error: 'deductions_exceed_100_percent' });
    expect(rpcCalls).toEqual([]);
  });

  it('accepts a fixed customer-borne method charge larger than the head amount', async () => {
    callerRole = 'owner';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          methodRates: [
            {
              payment_method_id: METHOD_ID,
              charge_mode: 'fixed',
              fee_bp: 0,
              charge_poisha: '500000',
              charges_borne_by: 'customer',
            },
          ],
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'percent',
              commission_bp: 0,
              commission_poisha: '0',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
  });

  it('passes fee head poisha to the RPC as decimal strings, never floats', async () => {
    callerRole = 'admin';
    const result = await call(draftPost, draftEvent({ body: draftBody() }));

    expect(result.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('create_or_update_draft_rate_profile');
    const args = rpcCalls[0]?.args as {
      p_fee_head_rates?: Array<Record<string, unknown>>;
    };
    expect(args.p_fee_head_rates).toEqual([
      {
        fee_head_id: FEE_HEAD_ID,
        amount_poisha: '300000',
        vat_mode: 'manual',
        vat_bp: 0,
        vat_poisha: '5000',
        commission_mode: 'percent',
        commission_bp: 1000,
        commission_poisha: '0',
      },
    ]);
    // Method charges carry dual-mode fields and per-method bearer.
    expect(rpcCalls[0]?.args.p_method_rates).toEqual([
      {
        method_id: METHOD_ID,
        charge_bp: 115,
        charge_mode: 'percent',
        charge_poisha: '0',
        charges_borne_by: 'business',
      },
    ]);
  });

  it('lets a center edit its own commission (fixes the CLT-T-176 strip)', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          commission: { mode: 'percent', rateBp: 5000, base: 'gross' },
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'percent',
              commission_bp: 6000,
              commission_poisha: '0',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(200);
    const args = rpcCalls[0]?.args as {
      p_commission_bp?: number;
      p_commission_base?: string;
      p_commission_mode?: string;
      p_commission_poisha?: string;
      p_fee_head_rates?: Array<Record<string, unknown>>;
    };
    expect(args.p_commission_bp).toBe(5000);
    expect(args.p_commission_base).toBe('gross');
    expect(args.p_commission_mode).toBe('percent');
    expect(args.p_commission_poisha).toBe('0');
    expect(args.p_fee_head_rates?.[0]?.commission_bp).toBe(6000);
  });

  it('saves fixed BDT profile commission, head commission and method charge', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          commission: { mode: 'fixed', amountPoisha: '15000', base: 'gross' },
          methodRates: [
            {
              payment_method_id: METHOD_ID,
              charge_mode: 'fixed',
              fee_bp: 0,
              charge_poisha: '2500',
              charges_borne_by: 'customer',
            },
          ],
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'fixed',
              commission_bp: 0,
              commission_poisha: '8000',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args).toMatchObject({
      p_commission_mode: 'fixed',
      p_commission_bp: 0,
      p_commission_poisha: '15000',
      p_method_rates: [
        {
          method_id: METHOD_ID,
          charge_bp: 0,
          charge_mode: 'fixed',
          charge_poisha: '2500',
          charges_borne_by: 'customer',
        },
      ],
      p_fee_head_rates: [
        {
          fee_head_id: FEE_HEAD_ID,
          amount_poisha: '300000',
          vat_mode: 'manual',
          vat_bp: 0,
          vat_poisha: '5000',
          commission_mode: 'fixed',
          commission_bp: 0,
          commission_poisha: '8000',
        },
      ],
    });
  });

  it('rejects a profile commission that carries both percent and fixed amount', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          commission: { mode: 'fixed', rateBp: 500, amountPoisha: '15000' },
        }),
      }),
    );

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ error: 'invalid_payload' });
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a percent commission that also carries a fixed amount', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          commission: { mode: 'percent', rateBp: 500, amountPoisha: '15000' },
        }),
      }),
    );

    expect(result.status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a method charge that carries both percent and fixed amount', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          methodRates: [
            {
              payment_method_id: METHOD_ID,
              charge_mode: 'fixed',
              fee_bp: 115,
              charge_poisha: '2500',
              charges_borne_by: 'business',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a fee head that carries manual VAT with non-zero basis points', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 777,
              vat_poisha: '5000',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('rejects a fee head commission that carries both percent and fixed amount', async () => {
    callerRole = 'admin';
    const result = await call(
      draftPost,
      draftEvent({
        body: draftBody({
          feeHeadRates: [
            {
              fee_head_id: FEE_HEAD_ID,
              amount_poisha: '300000',
              vat_mode: 'manual',
              vat_bp: 0,
              vat_poisha: '5000',
              commission_mode: 'fixed',
              commission_bp: 1000,
              commission_poisha: '8000',
            },
          ],
        }),
      }),
    );

    expect(result.status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it('keeps the center isolated to the caller tenant', async () => {
    callerRole = 'owner';
    callerCenterId = CENTER_B;
    const result = await call(draftPost, draftEvent({ body: draftBody() }));
    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args.p_center_id).toBe(CENTER_B);
  });
});
