import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Tenant isolation for the center-admin read routes (service role, so RLS is bypassed).
 *
 * The fixture holds two centers. The caller is the owner of center A. Every route under
 * test reads through `getServiceSupabase()`, which ignores RLS, so the `center_id`
 * predicate in each handler is the only thing keeping center B's rows out of the
 * response. Each assertion checks two things: the counts belong to A, and no identifier
 * belonging to B appears anywhere in the JSON body.
 *
 * This test fails on `main` (where the reads had no `center_id` filter) and passes once
 * the routes are scoped.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const A_METHOD = 'a0000000-0000-4000-8000-000000000001';
const A_METHOD_2 = 'a0000000-0000-4000-8000-000000000002';
const B_METHOD = 'b0000000-0000-4000-8000-000000000001';
const B_METHOD_2 = 'b0000000-0000-4000-8000-000000000002';
const A_PAYABLE = 'a0000000-0000-4000-8000-000000000010';
const B_PAYABLE = 'b0000000-0000-4000-8000-000000000010';
const A_RATE = 'a0000000-0000-4000-8000-000000000020';
const B_RATE = 'b0000000-0000-4000-8000-000000000020';
const A_DRAFT = 'a0000000-0000-4000-8000-000000000021';
const B_DRAFT = 'b0000000-0000-4000-8000-000000000021';
const A_ENTRY = 'a0000000-0000-4000-8000-000000000030';
const B_ENTRY = 'b0000000-0000-4000-8000-000000000030';
const A_DEVICE = 'a0000000-0000-4000-8000-000000000040';
const B_DEVICE = 'b0000000-0000-4000-8000-000000000040';
const A_USER = 'a0000000-0000-4000-8000-000000000050';
const B_USER = 'b0000000-0000-4000-8000-000000000050';

/** Every center-B identifier, so a leak can be detected with one substring scan. */
const B_IDS = [B, B_METHOD, B_METHOD_2, B_PAYABLE, B_RATE, B_DRAFT, B_ENTRY, B_DEVICE, B_USER];

const FIXTURE: Record<string, Record<string, unknown>[]> = {
  payment_methods: [
    { id: A_METHOD, center_id: A, code: 'cash', name: 'Cash', active: true, sort_order: 0 },
    { id: A_METHOD_2, center_id: A, code: 'bkash', name: 'bKash', active: true, sort_order: 1 },
    { id: B_METHOD, center_id: B, code: 'cash', name: 'Cash B', active: true, sort_order: 0 },
    { id: B_METHOD_2, center_id: B, code: 'bkash', name: 'bKash B', active: true, sort_order: 1 },
  ],
  payables: [
    {
      id: A_PAYABLE,
      center_id: A,
      code: 'vat_a',
      name: 'VAT A',
      kind: 'vat',
      due_day: 10,
      active: true,
      created_at: '2026-10-01T00:00:00.000Z',
      payment_methods: { name: null },
    },
    {
      id: B_PAYABLE,
      center_id: B,
      code: 'vat_b',
      name: 'VAT B',
      kind: 'vat',
      due_day: 10,
      active: true,
      created_at: '2026-10-02T00:00:00.000Z',
      payment_methods: { name: null },
    },
  ],
  // Center B's profiles come first on purpose: an unscoped `order by version desc limit 1`
  // (the defect this test pins) would then pick B's row and fail the assertion.
  rate_profiles: [
    {
      id: B_RATE,
      center_id: B,
      version: 1,
      status: 'published',
      effective_from: '2026-11-01',
      vat_mode: 'manual',
      vat_bp: 0,
      commission_bp: 0,
      commission_base: 'gross',
      charges_borne_by: 'business',
      created_at: '2026-11-01T00:00:00.000Z',
      method_rates: [
        { method_id: B_METHOD, charge_bp: 100, payment_methods: { code: 'cash', name: 'Cash B' } },
      ],
    },
    {
      id: B_DRAFT,
      center_id: B,
      version: 2,
      status: 'draft',
      effective_from: '2026-12-01',
      vat_mode: 'manual',
      vat_bp: 0,
      commission_bp: 0,
      commission_base: 'gross',
      created_at: '2026-11-21T00:00:00.000Z',
      method_rates: [],
    },
    {
      id: A_RATE,
      center_id: A,
      version: 1,
      status: 'published',
      effective_from: '2026-11-01',
      vat_mode: 'percent_of_gross',
      vat_bp: 500,
      commission_bp: 200,
      commission_base: 'gross_minus_vat',
      charges_borne_by: 'business',
      created_at: '2026-11-01T00:00:00.000Z',
      method_rates: [
        { method_id: A_METHOD, charge_bp: 150, payment_methods: { code: 'cash', name: 'Cash' } },
      ],
    },
    {
      id: A_DRAFT,
      center_id: A,
      version: 2,
      status: 'draft',
      effective_from: '2026-12-01',
      vat_mode: 'percent_of_gross',
      vat_bp: 500,
      commission_bp: 200,
      commission_base: 'gross_minus_vat',
      created_at: '2026-11-20T00:00:00.000Z',
      method_rates: [],
    },
  ],
  profiles: [
    {
      id: A_USER,
      center_id: A,
      role: 'owner',
      full_name: 'Owner A',
      active: true,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z',
    },
    {
      id: B_USER,
      center_id: B,
      role: 'owner',
      full_name: 'Owner B',
      active: true,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z',
    },
  ],
  devices: [
    {
      id: 'device-row-a',
      center_id: A,
      device_id: A_DEVICE,
      device_name: 'Counter A',
      last_seen_at: '2026-11-28T10:00:00.000Z',
      last_rate_version: 1,
      revoked: false,
      user_id: A_USER,
      profiles: { full_name: 'Owner A' },
    },
    {
      id: 'device-row-b',
      center_id: B,
      device_id: B_DEVICE,
      device_name: 'Counter B',
      last_seen_at: '2026-11-28T11:00:00.000Z',
      last_rate_version: 1,
      revoked: false,
      user_id: B_USER,
      profiles: { full_name: 'Owner B' },
    },
  ],
  entries: [
    {
      id: A_ENTRY,
      center_id: A,
      entry_number: 1,
      entry_date: '2026-11-10',
      gross_poisha: '1000',
      vat_poisha: '50',
      net_poisha: '900',
      device_id: A_DEVICE,
      snapshot: { version: 1 },
      created_at: '2026-11-10T10:00:00.000Z',
      stale_rates: true,
      stale_review_status: 'flagged',
    },
    {
      id: B_ENTRY,
      center_id: B,
      entry_number: 1,
      entry_date: '2026-11-11',
      gross_poisha: '2000',
      vat_poisha: '0',
      net_poisha: '2000',
      device_id: B_DEVICE,
      snapshot: { version: 1 },
      created_at: '2026-11-11T10:00:00.000Z',
      stale_rates: true,
      stale_review_status: 'flagged',
    },
  ],
  view_device_stale_rate_anomalies: [
    {
      center_id: A,
      device_id: A_DEVICE,
      actor_id: A_USER,
      stale_ops_last_hour: 7,
      latest_stale_op_at: '2026-11-10T10:30:00.000Z',
    },
    {
      center_id: B,
      device_id: B_DEVICE,
      actor_id: B_USER,
      stale_ops_last_hour: 9,
      latest_stale_op_at: '2026-11-11T10:30:00.000Z',
    },
  ],
};

type Row = Record<string, unknown>;

/**
 * A tiny PostgREST stand-in: it records the `.eq()` filters a handler applies and resolves
 * with the fixture rows that survive them. `select()` is ignored because the fixture rows
 * already carry the columns each handler reads.
 */
function builder(table: string) {
  const rows: Row[] = FIXTURE[table] ?? [];
  const filters: Array<[string, unknown]> = [];
  let limit: number | null = null;

  const resolve = (): { data: Row[] | Row | null; error: null } => {
    const filtered = rows.filter((row) =>
      filters.every(([column, value]) => row[column] === value),
    );
    const result = limit === null ? filtered : filtered.slice(0, limit);
    return { data: result, error: null };
  };

  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    in: (column: string, values: unknown[]) => {
      filters.push([column, values]);
      return chain;
    },
    order: () => chain,
    limit: (value: number) => {
      limit = value;
      return chain;
    },
    single: async () => {
      const { data } = resolve();
      return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null };
    },
    maybeSingle: async () => {
      const { data } = resolve();
      return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null };
    },
    then: (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onFulfilled),
  };
  return chain;
}

const fakeClient = {
  from: (table: string) => builder(table),
  rpc: async () => ({ data: null, error: null }),
  auth: {
    admin: {
      listUsers: async () => ({
        data: {
          users: [
            { id: A_USER, email: 'owner-a@example.com' },
            { id: B_USER, email: 'owner-b@example.com' },
          ],
        },
        error: null,
      }),
    },
  },
};

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));
vi.mock('$lib/server/auth', () => ({
  getCallerContext: async () => ({
    userId: A_USER,
    role: 'owner',
    centerId: '11111111-1111-4111-8111-111111111111',
    active: true,
    aal: 'aal2',
  }),
  requireRole: (caller: { active: boolean; role: string }, allowed: string[]): void => {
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

const methodsRoute = await import('../../src/routes/api/v1/admin/methods/+server');
const payablesRoute = await import('../../src/routes/api/v1/admin/payables/+server');
const ratesDraftRoute = await import('../../src/routes/api/v1/admin/rates/draft/+server');
const usersRoute = await import('../../src/routes/api/v1/admin/users/+server');
const devicesRoute = await import('../../src/routes/api/v1/admin/devices/+server');
const staleReviewsRoute =
  await import('../../src/routes/api/v1/admin/entries/stale-reviews/+server');
const staleAnomaliesRoute =
  await import('../../src/routes/api/v1/admin/entries/stale-anomalies/+server');

function event(path: string): RequestEvent {
  const url = new URL(`http://localhost${path}`);
  return { url, request: new Request(url), params: {}, locals: {} } as unknown as RequestEvent;
}

async function read(run: () => Promise<Response> | Response): Promise<unknown> {
  const response = await run();
  expect(response.status).toBe(200);
  return response.json();
}

/** No identifier from the other center may appear anywhere in the body. */
function expectNoCenterB(body: unknown) {
  const serialised = JSON.stringify(body);
  for (const id of B_IDS) {
    expect(serialised).not.toContain(id);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('center-admin reads are scoped to the caller’s center', () => {
  it('GET /admin/methods returns only the caller’s payment methods', async () => {
    const body = (await read(() => methodsRoute.GET(event('/api/v1/admin/methods')))) as {
      methods: Array<{ id: string; center_id: string }>;
    };

    expect(body.methods.map((row) => row.id)).toEqual([A_METHOD, A_METHOD_2]);
    expect(body.methods.every((row) => row.center_id === A)).toBe(true);
    expectNoCenterB(body);
  });

  it('GET /admin/payables returns only the caller’s payables', async () => {
    const body = (await read(() => payablesRoute.GET(event('/api/v1/admin/payables')))) as {
      payables: Array<{ id: string; center_id: string }>;
    };

    expect(body.payables.map((row) => row.id)).toEqual([A_PAYABLE]);
    expect(body.payables.every((row) => row.center_id === A)).toBe(true);
    expectNoCenterB(body);
  });

  it('GET /admin/rates/draft scopes both the published and the draft lookup', async () => {
    const body = (await read(() => ratesDraftRoute.GET(event('/api/v1/admin/rates/draft')))) as {
      published: { id: string } | null;
      draft: { id: string } | null;
    };

    expect(body.published?.id).toBe(A_RATE);
    expect(body.draft?.id).toBe(A_DRAFT);
    expectNoCenterB(body);
  });

  it('GET /admin/users returns only the caller’s staff roster', async () => {
    const body = (await read(() => usersRoute.GET(event('/api/v1/admin/users')))) as {
      users: Array<{ id: string; email: string }>;
    };

    expect(body.users.map((row) => row.id)).toEqual([A_USER]);
    expectNoCenterB(body);
    // The auth email join must not attach another center's address either.
    expect(body.users.map((row) => row.email)).toEqual(['owner-a@example.com']);
  });

  it('GET /admin/devices returns only the caller’s devices', async () => {
    const body = (await read(() => devicesRoute.GET(event('/api/v1/admin/devices')))) as {
      devices: Array<{ device_id: string }>;
    };

    expect(body.devices.map((row) => row.device_id)).toEqual([A_DEVICE]);
    expectNoCenterB(body);
  });

  it('GET /admin/entries/stale-reviews returns only the caller’s flagged entries', async () => {
    const body = (await read(() =>
      staleReviewsRoute.GET(event('/api/v1/admin/entries/stale-reviews')),
    )) as { entries: Array<{ id: string }> };

    expect(body.entries.map((row) => row.id)).toEqual([A_ENTRY]);
    expectNoCenterB(body);
  });

  it('GET /admin/entries/stale-anomalies returns only the caller’s devices', async () => {
    const body = (await read(() =>
      staleAnomaliesRoute.GET(event('/api/v1/admin/entries/stale-anomalies')),
    )) as { anomalies: Array<{ center_id: string; device_id: string }> };

    expect(body.anomalies.map((row) => row.device_id)).toEqual([A_DEVICE]);
    expect(body.anomalies.every((row) => row.center_id === A)).toBe(true);
    expectNoCenterB(body);
  });
});
