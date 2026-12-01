import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Tenant isolation for client-supplied storage paths and for the invite route.
 *
 * Storage paths carry no tenant of their own, so the only thing that can keep
 * center A out of center B's files is the center prefix on new keys plus a
 * row-level check for legacy (unprefixed) keys. The service client bypasses RLS,
 * so each route's own predicate is the whole boundary.
 *
 * This file fails on `main` (both signed-url routes signed any well-shaped path,
 * uploads were unprefixed, and the invite fallback scanned every center's users)
 * and passes once the routes are scoped.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const A_USER = 'a0000000-0000-4000-8000-000000000050';
const B_USER = 'b0000000-0000-4000-8000-000000000050';

const SHA = 'c'.repeat(64);
const A_LEGACY_STATEMENT = `statements/2026-11/${SHA}`;
const B_LEGACY_STATEMENT = `statements/2026-12/${'d'.repeat(64)}`;
const A_LEGACY_RECEIPT = 'receipts/2026-11/a1111111-1111-4111-8111-111111111111.pdf' as const;
const B_LEGACY_RECEIPT = 'receipts/2026-12/b2222222-2222-4222-8222-222222222222.pdf' as const;

const FIXTURE: Record<string, Array<Record<string, unknown>>> = {
  statements: [
    { id: 'st-a', center_id: A, file_storage_path: A_LEGACY_STATEMENT },
    { id: 'st-b', center_id: B, file_storage_path: B_LEGACY_STATEMENT },
  ],
  settlement_payments: [
    { id: 'pay-a', center_id: A, receipt_storage_path: A_LEGACY_RECEIPT },
    { id: 'pay-b', center_id: B, receipt_storage_path: B_LEGACY_RECEIPT },
  ],
};

const signedPaths: string[] = [];
const uploadedPaths: Array<{ bucket: string; path: string }> = [];

const listUsers = vi.fn(async () => {
  throw new Error('listUsers() must never be called: it reads every center');
});
const updateUserById = vi.fn(async () => ({ data: {}, error: null }));
const inviteUserByEmail = vi.fn(
  async (): Promise<{ data: unknown; error: { message: string } | null }> => ({
    data: { user: { id: 'new-user' } },
    error: null,
  }),
);
let rpcResponse: { data: unknown; error: { message: string } | null } = {
  data: null,
  error: null,
};
const rpc = vi.fn(async () => rpcResponse);

function builder(table: string) {
  const rows = FIXTURE[table] ?? [];
  const filters: Array<[string, unknown]> = [];
  let limit: number | null = null;

  const resolve = () => {
    const filtered = rows.filter((row) =>
      filters.every(([column, value]) => row[column] === value),
    );
    return { data: limit === null ? filtered : filtered.slice(0, limit), error: null };
  };

  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    limit: (value: number) => {
      limit = value;
      return chain;
    },
    maybeSingle: async () => {
      const { data } = resolve();
      return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null };
    },
    single: async () => {
      const { data } = resolve();
      return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null };
    },
    then: (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onFulfilled),
  };
  return chain;
}

const bucket = (name: string) => ({
  createSignedUrl: async (path: string) => {
    signedPaths.push(path);
    return { data: { signedUrl: `https://signed.test/${path}` }, error: null };
  },
  upload: async (path: string) => {
    uploadedPaths.push({ bucket: name, path });
    return { data: { path }, error: null };
  },
});

const fakeClient = {
  from: (table: string) => builder(table),
  rpc,
  storage: {
    from: bucket,
    getBucket: async () => ({ data: { name: 'receipts' }, error: null }),
    createBucket: async () => ({ data: {}, error: null }),
    listBuckets: async () => ({ data: [{ name: 'statements' }], error: null }),
  },
  auth: {
    admin: { listUsers, updateUserById, inviteUserByEmail },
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
}));

const statementsSigned =
  await import('../../src/routes/api/v1/reconcile/statements/signed-url/+server');
const receiptsSigned =
  await import('../../src/routes/api/v1/settlements/receipts/signed-url/+server');
const statementsUpload =
  await import('../../src/routes/api/v1/reconcile/statements/upload/+server');
const receiptsUpload = await import('../../src/routes/api/v1/settlements/receipts/upload/+server');
const inviteRoute = await import('../../src/routes/api/v1/admin/users/invite/+server');
const createStatementRoute = await import('../../src/routes/api/v1/reconcile/statements/+server');
const paymentsRoute = await import('../../src/routes/api/v1/settlements/payments/+server');

function event(path: string, init?: { body?: BodyInit; method?: string }): RequestEvent {
  const url = new URL(`http://localhost${path}`);
  return {
    url,
    request: new Request(url, {
      method: init?.method ?? (init?.body ? 'POST' : 'GET'),
      body: init?.body,
    }),
    params: {},
    locals: {},
  } as unknown as RequestEvent;
}

async function status(run: () => Promise<Response> | Response): Promise<number> {
  try {
    const response = await run();
    return response.status;
  } catch (err) {
    const httpError = err as { status?: number };
    if (typeof httpError.status === 'number') return httpError.status;
    throw err;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  signedPaths.length = 0;
  uploadedPaths.length = 0;
  rpcResponse = { data: null, error: null };
});

describe('statement signed URLs', () => {
  it('signs a path under the caller’s own center prefix', async () => {
    const response = (await statementsSigned.GET(
      event(
        `/api/v1/reconcile/statements/signed-url?path=${encodeURIComponent(`${A}/statements/2026-11/${SHA}`)}`,
      ),
    )) as Response;

    expect(response.status).toBe(200);
    expect(signedPaths).toEqual([`${A}/statements/2026-11/${SHA}`]);
  });

  it('404s another center’s statement path instead of signing it', async () => {
    const otherCenter = `${B}/statements/2026-11/${SHA}`;
    const statusCode = await status(() =>
      statementsSigned.GET(
        event(`/api/v1/reconcile/statements/signed-url?path=${encodeURIComponent(otherCenter)}`),
      ),
    );

    expect(statusCode).toBe(404);
    expect(signedPaths).toEqual([]);
  });

  it('signs a legacy path only when the caller’s own statement row names it', async () => {
    const owned = await status(() =>
      statementsSigned.GET(
        event(
          `/api/v1/reconcile/statements/signed-url?path=${encodeURIComponent(A_LEGACY_STATEMENT)}`,
        ),
      ),
    );
    expect(owned).toBe(200);

    signedPaths.length = 0;
    const foreign = await status(() =>
      statementsSigned.GET(
        event(
          `/api/v1/reconcile/statements/signed-url?path=${encodeURIComponent(B_LEGACY_STATEMENT)}`,
        ),
      ),
    );
    expect(foreign).toBe(404);
    expect(signedPaths).toEqual([]);
  });
});

describe('receipt signed URLs', () => {
  it('signs the caller’s own prefixed and legacy receipt paths', async () => {
    const own = await status(() =>
      receiptsSigned.GET(
        event(
          `/api/v1/settlements/receipts/signed-url?path=${encodeURIComponent(`${A}/receipts/2026-11/3f2a1b4c-1111-4111-8111-111111111111.pdf`)}`,
        ),
      ),
    );
    expect(own).toBe(200);

    const legacy = await status(() =>
      receiptsSigned.GET(
        event(
          `/api/v1/settlements/receipts/signed-url?path=${encodeURIComponent(A_LEGACY_RECEIPT)}`,
        ),
      ),
    );
    expect(legacy).toBe(200);
  });

  it('404s another center’s receipt path, prefixed or legacy', async () => {
    const prefixed = await status(() =>
      receiptsSigned.GET(
        event(
          `/api/v1/settlements/receipts/signed-url?path=${encodeURIComponent(`${B}/receipts/2026-11/3f2a1b4c-1111-4111-8111-111111111111.pdf`)}`,
        ),
      ),
    );
    expect(prefixed).toBe(404);

    const legacy = await status(() =>
      receiptsSigned.GET(
        event(
          `/api/v1/settlements/receipts/signed-url?path=${encodeURIComponent(B_LEGACY_RECEIPT)}`,
        ),
      ),
    );
    expect(legacy).toBe(404);
    expect(signedPaths).toEqual([]);
  });
});

describe('upload paths are center-prefixed', () => {
  it('writes receipts under <centerId>/receipts/…', async () => {
    const form = new FormData();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    form.set('file', new File([png], 'receipt.png', { type: 'image/png' }));

    const response = (await receiptsUpload.POST(
      event('/api/v1/settlements/receipts/upload', { body: form }),
    )) as Response;

    expect(response.status).toBe(200);
    const body = (await response.json()) as { path: string };
    expect(body.path.startsWith(`${A}/receipts/`)).toBe(true);
    expect(uploadedPaths).toEqual([{ bucket: 'receipts', path: body.path }]);
  });

  it('writes statements under <centerId>/statements/…', async () => {
    const form = new FormData();
    const csv = 'TrxID,Date,Gross Amount,Fee\nTRX1,2026-11-01,1000.00,11.50\n';
    form.set('file', new File([csv], 'statement.csv', { type: 'text/csv' }));
    form.set('month', '2026-11');

    const response = (await statementsUpload.POST(
      event('/api/v1/reconcile/statements/upload', { body: form }),
    )) as Response;

    expect(response.status).toBe(200);
    const body = (await response.json()) as { path: string };
    expect(body.path).toBe(`${A}/statements/2026-11/${await sha256Hex(csv)}`);
    expect(uploadedPaths).toEqual([{ bucket: 'statements', path: body.path }]);
  });
});

describe('write routes refuse another center’s path', () => {
  const statementBody = (fileStoragePath: string) =>
    JSON.stringify({
      month: '2026-11-01',
      kind: 'single_payable',
      source: 'file',
      statementTotalPoisha: '1000',
      payableIds: ['a0000000-0000-4000-8000-000000000010'],
      fileStoragePath,
      fileSha256: SHA,
    });

  it('refuses to attach another center’s statement file to a statement row', async () => {
    const response = (await createStatementRoute.POST(
      event('/api/v1/reconcile/statements', {
        body: statementBody(`${B}/statements/2026-11/${SHA}`),
      }),
    )) as Response;

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_storage_path' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('accepts the caller’s own prefixed statement file', async () => {
    const response = (await createStatementRoute.POST(
      event('/api/v1/reconcile/statements', {
        body: statementBody(`${A}/statements/2026-11/${SHA}`),
      }),
    )) as Response;

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('refuses to attach another center’s receipt to a payment', async () => {
    const response = (await paymentsRoute.POST(
      event('/api/v1/settlements/payments', {
        body: JSON.stringify({
          settlementId: 'a0000000-0000-4000-8000-000000000060',
          amountPoisha: '1000',
          paidOn: '2026-11-10',
          receiptPath: `${B}/receipts/2026-11/3f2a1b4c-1111-4111-8111-111111111111.pdf`,
        }),
      }),
    )) as Response;

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_storage_path' });
    expect(rpc).not.toHaveBeenCalled();
  });
});

async function sha256Hex(value: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(Buffer.from(value)).digest('hex');
}

describe('invite refuses anything outside the caller’s center', () => {
  const inviteBody = (email: string) =>
    JSON.stringify({ email, role: 'staff', fullName: 'Someone' });

  it('refuses another center’s owner with the generic refusal and changes nothing', async () => {
    rpcResponse = { data: null, error: { message: '409 user_belongs_to_another_center' } };

    const response = (await inviteRoute.POST(
      event('/api/v1/admin/users/invite', { body: inviteBody('owner-b@example.com') }),
    )) as Response;

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'user_already_exists',
      message: 'This email cannot be invited.',
    });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(listUsers).not.toHaveBeenCalled();
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('returns the identical refusal for an email that exists outside any center', async () => {
    rpcResponse = { data: null, error: { message: '409 user_already_exists' } };

    const response = (await inviteRoute.POST(
      event('/api/v1/admin/users/invite', { body: inviteBody('platform@example.com') }),
    )) as Response;

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'user_already_exists',
      message: 'This email cannot be invited.',
    });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(listUsers).not.toHaveBeenCalled();
  });

  it('reactivates a same-center user without scanning other centers', async () => {
    rpcResponse = { data: null, error: null };
    inviteUserByEmail.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'User already registered' },
    });

    const response = (await inviteRoute.POST(
      event('/api/v1/admin/users/invite', { body: inviteBody('staff-a@example.com') }),
    )) as Response;

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, reactivated: true });
    expect(listUsers).not.toHaveBeenCalled();
    // The RPC already rewrote this center's profile; no cross-center role write.
    expect(updateUserById).not.toHaveBeenCalled();
  });
});
