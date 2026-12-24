import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-180 (CLT-D-061) — commission is franchisor-set.
 *
 * The seat clones a center's published rate profile into a draft through
 * `rpc_create_center_commission_draft` and publishes it through `publish_rate_profile`.
 * Center seats (admin, owner) are refused on both routes, and neither route writes a
 * published row: the only writes are those two RPCs, and the RPC itself appends a draft.
 *
 * Only the process boundary (the Supabase service client) is faked; `getCallerContext`,
 * `requireRole`, `requireAssurance` and `requireCapability` run for real.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '33333333-3333-4333-8333-333333333333';
const HEAD_ID = '44444444-4444-4444-8444-444444444444';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin' | 'franchisor';
type Row = Record<string, unknown>;

let callerRole: Role = 'super_admin';
let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

function centerFor(role: Role): string | null {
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
    sub: `user-${callerRole}`,
    role: callerRole,
    aal: 'aal2',
    center_id: centerFor(callerRole),
  })}.signature`;
}

function claimsOf(token: string): { sub: string; role: Role; center_id: string | null } {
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
  single(): Promise<{ data: unknown; error: null }>;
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
    single: async () => ({ data: singleData, error: null }),
    then: (onFulfilled, onRejected) =>
      Promise.resolve({ data: resolve(), error: null }).then(onFulfilled, onRejected),
  };
  return chain;
}

const profileRows: Row[] = [
  {
    id: 'profile-published',
    center_id: CENTER_A,
    version: 3,
    status: 'published',
    effective_from: '2026-12-01',
    vat_mode: 'manual',
    vat_bp: 0,
    commission_base: 'gross_minus_vat',
    commission_bp: 4200,
    created_at: '2026-12-01T00:00:00Z',
  },
  {
    id: DRAFT_ID,
    center_id: CENTER_A,
    version: 4,
    status: 'draft',
    effective_from: '2026-12-22',
    vat_mode: 'manual',
    vat_bp: 0,
    commission_base: 'gross_minus_vat',
    commission_bp: 4500,
    created_at: '2026-12-22T00:00:00Z',
  },
];

const headRates: Row[] = [
  {
    center_id: CENTER_A,
    rate_profile_id: DRAFT_ID,
    fee_head_id: HEAD_ID,
    amount_poisha: '500000',
    vat_mode: 'manual',
    vat_bp: 0,
    vat_poisha: '0',
    commission_bp: 4500,
  },
];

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
  },
  from: (table: string) => {
    if (table === 'profiles') {
      return genericQuery({ role: callerRole, active: true, center_id: centerFor(callerRole) });
    }
    if (table === 'centers') {
      return genericQuery({ status: 'active' }, [
        { id: CENTER_A, code: 'MHK', name: 'Mohakhali', status: 'active' },
      ]);
    }
    if (table === 'rate_profiles') return genericQuery(null, profileRows);
    if (table === 'fee_heads') {
      return genericQuery(null, [
        {
          id: HEAD_ID,
          center_id: CENTER_A,
          code: 'TUITION',
          name: 'Tuition',
          kind: 'tuition',
          active: true,
        },
      ]);
    }
    if (table === 'fee_head_rates') return genericQuery(null, headRates);
    return genericQuery(null);
  },
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    if (name === 'rpc_create_center_commission_draft') {
      return { data: DRAFT_ID, error: null };
    }
    return { data: null, error: null };
  },
};

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));

const draftRoute = await import('../../src/routes/api/v1/admin/super/rates/+server');
const publishRoute = await import('../../src/routes/api/v1/admin/super/rates/publish/+server');

function apiEvent(
  method: 'GET' | 'POST',
  body?: unknown,
  path = '/api/v1/admin/super/rates',
): RequestEvent {
  const url = new URL(`http://localhost${path}${method === 'GET' ? `?centerId=${CENTER_A}` : ''}`);
  return {
    request: new Request(url, {
      method,
      headers: { Authorization: `Bearer ${tokenFor()}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    url,
    params: {},
    locals: {},
    getClientAddress: () => '127.0.0.1',
  } as unknown as RequestEvent;
}

type Handler = (event: RequestEvent) => Promise<Response> | Response;

async function outcome(
  handler: Handler,
  event: RequestEvent,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  try {
    const response = await handler(event);
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null;
    return { status: response.status, body };
  } catch (error) {
    const e = error as { status?: number; body?: { message?: string } | string };
    const body =
      typeof e.body === 'string'
        ? { error: e.body }
        : ((e.body as Record<string, unknown>) ?? null);
    return { status: e.status ?? 500, body };
  }
}

beforeEach(() => {
  callerRole = 'super_admin';
  rpcCalls = [];
});

describe('POST /api/v1/admin/super/rates (platform seat sets commission)', () => {
  it('saves commission basis points as a draft through the seat RPC', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 4500 },
      }),
    );

    expect(result.status).toBe(200);
    expect(result.body?.profileId).toBe(DRAFT_ID);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('rpc_create_center_commission_draft');
    expect(rpcCalls[0]?.args).toMatchObject({
      p_center_id: CENTER_A,
      p_commission_bp: 4500,
      p_commission_mode: 'percent',
      p_commission_poisha: '0',
    });
    // Integer basis points on the wire, never a float percentage (Rule 2).
    expect(Number.isInteger(rpcCalls[0]?.args.p_commission_bp)).toBe(true);
  });

  it('saves a fixed BDT commission through the seat RPC', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'fixed', amountPoisha: '25000', base: 'gross' },
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args).toMatchObject({
      p_commission_mode: 'fixed',
      p_commission_bp: 0,
      p_commission_poisha: '25000',
      p_commission_base: 'gross',
    });
  });

  it('refuses a payload that carries both percent and fixed commission', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'fixed', rateBp: 100, amountPoisha: '25000' },
      }),
    );

    expect(result.status).toBe(400);
    expect(result.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('passes per-head commission basis points when the seat sets them', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 4500 },
        headCommissions: [{ feeHeadId: HEAD_ID, mode: 'percent', rateBp: 3000 }],
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args.p_head_commission_bps).toEqual([
      {
        fee_head_id: HEAD_ID,
        commission_mode: 'percent',
        commission_bp: 3000,
        commission_poisha: '0',
      },
    ]);
  });

  it('passes a fixed per-head commission when the seat sets one', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 4500 },
        headCommissions: [{ feeHeadId: HEAD_ID, mode: 'fixed', amountPoisha: '15000' }],
      }),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls[0]?.args.p_head_commission_bps).toEqual([
      {
        fee_head_id: HEAD_ID,
        commission_mode: 'fixed',
        commission_bp: 0,
        commission_poisha: '15000',
      },
    ]);
  });

  it('refuses a fractional percentage instead of rounding it into basis points', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 42.5 },
      }),
    );

    expect(result.status).toBe(400);
    expect(result.body?.error).toBe('invalid_payload');
    expect(rpcCalls).toEqual([]);
  });

  it('refuses basis points above 10000', async () => {
    const result = await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 10001 },
      }),
    );

    expect(result.status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });

  it.each(['admin', 'owner', 'staff', 'franchisor'] as const)(
    'refuses a %s caller and never reaches the RPC',
    async (role) => {
      callerRole = role;
      const result = await outcome(
        draftRoute.POST as Handler,
        apiEvent('POST', {
          centerId: CENTER_A,
          commission: { mode: 'percent', rateBp: 4500 },
        }),
      );

      expect(result.status).toBe(403);
      expect(rpcCalls).toEqual([]);
    },
  );
});

describe('POST /api/v1/admin/super/rates/publish', () => {
  it('publishes the seat draft through publish_rate_profile', async () => {
    const result = await outcome(
      publishRoute.POST as Handler,
      apiEvent(
        'POST',
        { centerId: CENTER_A, profileId: DRAFT_ID },
        '/api/v1/admin/super/rates/publish',
      ),
    );

    expect(result.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe('publish_rate_profile');
    expect(rpcCalls[0]?.args).toMatchObject({
      p_center_id: CENTER_A,
      p_profile_id: DRAFT_ID,
    });
  });

  it.each(['admin', 'owner'] as const)(
    'refuses a %s caller: a center seat cannot publish a commission change',
    async (role) => {
      callerRole = role;
      const result = await outcome(
        publishRoute.POST as Handler,
        apiEvent(
          'POST',
          { centerId: CENTER_A, profileId: DRAFT_ID },
          '/api/v1/admin/super/rates/publish',
        ),
      );

      expect(result.status).toBe(403);
      expect(rpcCalls).toEqual([]);
    },
  );
});

describe('seat commission routes never edit a published profile in place', () => {
  it('calls only the clone-to-draft and publish RPCs, never a direct table write', async () => {
    await outcome(
      draftRoute.POST as Handler,
      apiEvent('POST', {
        centerId: CENTER_A,
        commission: { mode: 'percent', rateBp: 4600 },
      }),
    );
    await outcome(
      publishRoute.POST as Handler,
      apiEvent(
        'POST',
        { centerId: CENTER_A, profileId: DRAFT_ID },
        '/api/v1/admin/super/rates/publish',
      ),
    );

    const names = rpcCalls.map((call) => call.name);
    // No update routine exists among them: the draft is appended, publication assigns the
    // next version, and the database refuses any UPDATE of a published row.
    expect(names).toEqual(['rpc_create_center_commission_draft', 'publish_rate_profile']);
  });
});

describe('GET /api/v1/admin/super/rates', () => {
  it('returns the published commission and the open draft for the chosen center', async () => {
    const result = await outcome(draftRoute.GET as Handler, apiEvent('GET'));

    expect(result.status).toBe(200);
    expect(result.body?.published).toMatchObject({
      commission_bp: 4200,
      commission_mode: 'percent',
      commission_poisha: '0',
      vat_poisha: '0',
    });
    expect(result.body?.draft).toMatchObject({
      id: DRAFT_ID,
      commission_bp: 4500,
      commission_mode: 'percent',
      commission_poisha: '0',
    });
    expect((result.body?.feeHeads as Row[])[0]).toMatchObject({
      fee_head_id: HEAD_ID,
      commission_bp: 4500,
      commission_mode: 'percent',
      commission_poisha: '0',
    });
  });

  it.each(['admin', 'owner', 'staff'] as const)('refuses a %s caller with 403', async (role) => {
    callerRole = role;
    const result = await outcome(draftRoute.GET as Handler, apiEvent('GET'));
    expect(result.status).toBe(403);
  });
});
