import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-137 — Plan 027 Step 2 refusal sweep.
 *
 * Enumerates every route handler under `/api/v1` from the route tree at test time.
 * A franchisor session must receive 403 on every mutating handler and on both sync
 * routes, must never reach an RPC there, and must reach ONLY its own GET routes
 * (plus the public health/version and session bootstrap endpoints).
 *
 * Only the process boundaries are faked; `getCallerContext`, `requireRole` and
 * `requireAssurance` are the shipped ones and tokens carry real `aal` claims.
 */

const CENTER_ID = '11111111-1111-4111-8111-111111111111';
const FRANCHISOR_USER = 'user-franchisor';

type Role = 'franchisor';
type Aal = 'aal1' | 'aal2';

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function franchisorToken(aal: Aal = 'aal2'): string {
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: FRANCHISOR_USER,
    role: 'franchisor',
    aal,
    center_id: null,
  })}.signature`;
}

function claimsOf(token: string): { sub: string; role: Role } {
  const payload = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as {
    sub: string;
    role: Role;
  };
}

let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

interface FakeQuery {
  select(columns?: string): FakeQuery;
  eq(column: string, value: unknown): FakeQuery;
  neq(column: string, value: unknown): FakeQuery;
  in(column: string, values: unknown[]): FakeQuery;
  is(column: string, value: unknown): FakeQuery;
  gt(column: string, value: unknown): FakeQuery;
  gte(column: string, value: unknown): FakeQuery;
  lt(column: string, value: unknown): FakeQuery;
  lte(column: string, value: unknown): FakeQuery;
  or(expression: string): FakeQuery;
  order(column: string, options?: unknown): FakeQuery;
  limit(count: number): FakeQuery;
  range(from: number, to: number): FakeQuery;
  update(values: unknown): FakeQuery;
  insert(values: unknown): FakeQuery;
  upsert(values: unknown): FakeQuery;
  delete(): FakeQuery;
  maybeSingle(): Promise<{ data: unknown; error: null }>;
  single(): Promise<{ data: unknown; error: null }>;
  then(
    onFulfilled?: ((value: { data: unknown; error: null }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown>;
}

function permissiveQuery(table: string): FakeQuery {
  const chain: Record<string, unknown> = {};
  for (const method of [
    'select',
    'eq',
    'neq',
    'in',
    'is',
    'gt',
    'gte',
    'lt',
    'lte',
    'or',
    'order',
    'limit',
    'range',
    'update',
    'insert',
    'upsert',
    'delete',
  ]) {
    chain[method] = () => chain;
  }

  const singleResult = () => {
    if (table === 'profiles') {
      return {
        data: { role: 'franchisor', active: true, center_id: null },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  chain.maybeSingle = async () => singleResult();
  chain.single = async () => singleResult();
  chain.then = (
    onFulfilled?: ((value: { data: unknown; error: null }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ) => Promise.resolve({ data: [], error: null }).then(onFulfilled, onRejected);
  return chain as unknown as FakeQuery;
}

vi.mock('$lib/server/supabase', () => ({
  getServiceSupabase: () => ({
    auth: {
      getUser: async (token: string) => {
        try {
          const claims = claimsOf(token);
          return {
            data: {
              user: {
                id: claims.sub,
                app_metadata: { role: claims.role, center_id: null },
              },
            },
            error: null,
          };
        } catch {
          return { data: { user: null }, error: { message: 'invalid token' } };
        }
      },
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
        getUserById: async (id: string) => ({
          data: { user: { id, app_metadata: {} } },
          error: null,
        }),
        createUser: async () => ({ data: { user: null }, error: null }),
        inviteUserByEmail: async () => ({ data: { user: null }, error: null }),
        updateUserById: async () => ({ data: { user: null }, error: null }),
        mfa: {
          listFactors: async () => ({ data: { factors: [] }, error: null }),
          deleteFactor: async () => ({ data: null, error: null }),
        },
      },
    },
    from: (table: string) => permissiveQuery(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args: args ?? {} });
      if (name === 'franchisor_center_detail') return { data: null, error: null };
      return { data: [], error: null };
    },
  }),
}));

vi.mock('$lib/server/db', () => ({
  getDbPool: () => ({
    query: async () => {
      return { rows: [], rowCount: 0 };
    },
  }),
}));

type Handler = (event: RequestEvent) => Promise<Response> | Response;

const routeModules = import.meta.glob<Record<string, unknown>>('/src/routes/api/v1/**/+server.ts');

const MUTATING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Public and session-bootstrap GET routes that do not gate on a center role. */
const GET_EXEMPT = new Set(['/api/v1/health', '/api/v1/app/version', '/api/v1/auth/session']);

/** The franchisor's own GET routes — the only role-gated GETs it may reach. */
const FRANCHISOR_GET_ROUTES = new Set([
  '/api/v1/franchisor/overview',
  '/api/v1/franchisor/center/[id]',
  '/api/v1/franchisor/students',
  '/api/v1/franchisor/commission',
  '/api/v1/franchisor/access-log',
  '/api/v1/franchisor/export',
  // CLT-T-138r2: the self-service security route now admits the franchisor so it can
  // enrol its own TOTP factor and satisfy every franchisor route's aal2 gate.
  '/api/v1/admin/super/security',
]);

/**
 * Mutating methods that are now franchisor-permitted (CLT-T-138r2). The security
 * route is self-service for the caller's own factor/recovery state; every other
 * mutating /api/v1 handler stays refused for a franchisor.
 */
const FRANCHISOR_MUTATING_EXEMPT = new Set(['/api/v1/admin/super/security']);

let loaded: Array<{ file: string; path: string; module: Record<string, unknown> }> = [];

async function loadAll(): Promise<void> {
  if (loaded.length > 0) return;
  loaded = await Promise.all(
    Object.entries(routeModules).map(async ([file, load]) => {
      const apiPath = file.replace('/src/routes', '').replace('/+server.ts', '');
      return { file, path: apiPath, module: await load() };
    }),
  );
}

function handlersOf(
  module: Record<string, unknown>,
  methods: readonly string[],
): Array<[string, Handler]> {
  return methods
    .filter((method) => typeof module[method] === 'function')
    .map((method) => [method, module[method] as Handler]);
}

function eventFor(method: string, path: string, token: string): RequestEvent {
  const url = new URL(`http://localhost${path}`);
  url.searchParams.set('from_month', '2026-01');
  url.searchParams.set('to_month', '2026-12');
  url.searchParams.set('center_id', CENTER_ID);
  url.searchParams.set('report', 'student_history');
  url.searchParams.set('centerId', CENTER_ID);
  url.searchParams.set('deviceId', '33333333-3333-4333-8333-333333333333');
  url.searchParams.set('since', '0');
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  };
  if (method !== 'GET' && method !== 'DELETE') init.body = '{}';
  return {
    request: new Request(url, init),
    url,
    params: { id: CENTER_ID },
    locals: {},
    getClientAddress: () => '127.0.0.1',
  } as unknown as RequestEvent;
}

async function outcome(run: () => Promise<Response> | Response): Promise<{
  status: number;
  message: string;
  body: Record<string, unknown> | null;
}> {
  try {
    const response = await run();
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return {
      status: response.status,
      message: String(body?.error ?? body?.message ?? ''),
      body,
    };
  } catch (thrown) {
    const httpError = thrown as { status?: number; body?: { message?: string } };
    if (typeof httpError.status !== 'number') {
      return { status: 500, message: String((thrown as Error)?.message ?? thrown), body: null };
    }
    const message = httpError.body?.message ?? '';
    return { status: httpError.status, message, body: { error: message } };
  }
}

beforeEach(() => {
  rpcCalls = [];
});

describe('franchisor refusal sweep (Plan 027 §4)', () => {
  it('enumerates the API routes from the filesystem', async () => {
    await loadAll();
    expect(loaded.length).toBeGreaterThan(60);
    expect(loaded.some((entry) => entry.path === '/api/v1/franchisor/overview')).toBe(true);
  });

  it('refuses a franchisor on every mutating /api/v1 handler without reaching an RPC', async () => {
    await loadAll();
    const token = franchisorToken('aal2');
    const checked: string[] = [];
    let handlers = 0;

    for (const { path, module } of loaded) {
      if (FRANCHISOR_MUTATING_EXEMPT.has(path)) continue;
      for (const [method, handler] of handlersOf(module, MUTATING_METHODS)) {
        handlers += 1;
        rpcCalls = [];
        const result = await outcome(() => handler(eventFor(method, path, token)));
        checked.push(
          `${method} ${path} -> ${result.status}${result.message ? ` ${result.message}` : ''}`,
        );
        expect(result.status, `${method} ${path} was not refused`).toBe(403);
        expect(rpcCalls, `${method} ${path} reached an RPC`).toEqual([]);
      }
    }

    expect(handlers).toBeGreaterThan(20);
    expect(checked.length).toBe(handlers);
  });

  it('refuses a franchisor on both sync routes with 403 role_not_supported', async () => {
    await loadAll();
    const token = franchisorToken('aal2');

    for (const path of ['/api/v1/sync/push', '/api/v1/sync/pull']) {
      const entry = loaded.find((item) => item.path === path);
      expect(entry, `missing route ${path}`).toBeDefined();
      const method = path.endsWith('push') ? 'POST' : 'GET';
      rpcCalls = [];
      const handler = entry!.module[method] as Handler;
      const result = await outcome(() => handler(eventFor(method, path, token)));
      expect(result.status).toBe(403);
      expect(result.message).toBe('role_not_supported');
      expect(rpcCalls).toEqual([]);
    }
  });

  it('reaches only the franchisor GET routes among role-gated GETs', async () => {
    await loadAll();
    const token = franchisorToken('aal2');
    const reached: string[] = [];
    const refused: string[] = [];

    for (const { path, module } of loaded) {
      for (const [, handler] of handlersOf(module, ['GET'])) {
        rpcCalls = [];
        const result = await outcome(() => handler(eventFor('GET', path, token)));
        if (result.status === 403) {
          refused.push(path);
          expect(
            FRANCHISOR_GET_ROUTES.has(path),
            `franchisor GET ${path} must not be refused`,
          ).toBe(false);
          continue;
        }
        if (GET_EXEMPT.has(path)) continue;
        reached.push(path);
        expect(
          FRANCHISOR_GET_ROUTES.has(path),
          `franchisor reached non-franchisor GET ${path} (status ${result.status})`,
        ).toBe(true);
        expect(result.status, `franchisor GET ${path}`).toBe(200);
      }
    }

    expect(reached.sort()).toEqual([...FRANCHISOR_GET_ROUTES].sort());
    expect(refused.length).toBeGreaterThan(20);
  });
});
