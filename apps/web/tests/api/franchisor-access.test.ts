import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-138 — Plan 027 §5 center-side head-office access route.
 *
 * Only the process boundary (the Supabase service client) is faked. The shipped
 * `getCallerContext` and `requireRole` run for real and tokens carry real claims.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin' | 'franchisor';
type Row = Record<string, unknown>;

let callerRole: Role = 'owner';
let accessRows: Row[] = [];
let eqCalls: Array<{ table: string; column: string; value: unknown }> = [];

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

function genericQuery(singleData: unknown, table: string, rows: Row[] = []): FakeQuery {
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
      eqCalls.push({ table, column, value });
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
      return genericQuery(
        { role: callerRole, active: true, center_id: centerFor(callerRole) },
        table,
      );
    }
    if (table === 'centers') {
      return genericQuery({ status: 'active' }, table);
    }
    if (table === 'franchisor_access_log') {
      return genericQuery(null, table, accessRows);
    }
    return genericQuery(null, table);
  },
};

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));

const route = await import('../../src/routes/api/v1/admin/franchisor-access/+server');

function apiEvent(path = '/api/v1/admin/franchisor-access'): RequestEvent {
  const url = new URL(`http://localhost${path}`);
  return {
    request: new Request(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenFor()}` },
    }),
    url,
    params: {},
    locals: {},
    getClientAddress: () => '127.0.0.1',
  } as unknown as RequestEvent;
}

async function outcome(): Promise<{
  status: number;
  body: Record<string, unknown> | null;
  message: string;
}> {
  try {
    const response = await route.GET(apiEvent());
    const clone = response.clone();
    const body = (await clone.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: response.status, body, message: '' };
  } catch (error) {
    const e = error as { status?: number; body?: { message?: string }; message?: string };
    return {
      status: e.status ?? 500,
      body: (e.body as Record<string, unknown> | null) ?? null,
      message: e.body?.message ?? e.message ?? '',
    };
  }
}

beforeEach(() => {
  callerRole = 'owner';
  eqCalls = [];
  accessRows = [
    {
      id: 'log-a',
      franchisor_profile_id: 'franchisor-1',
      center_id: CENTER_A,
      report: 'revenue_by_center',
      filters: { from_month: '2026-01', to_month: '2026-03' },
      at: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'log-b',
      franchisor_profile_id: 'franchisor-1',
      center_id: CENTER_B,
      report: 'student_history',
      filters: { from_month: '2026-01', to_month: '2026-03' },
      at: '2026-12-18T11:00:00.000Z',
    },
  ];
});

describe('GET /api/v1/admin/franchisor-access', () => {
  it('returns own-center rows for an owner and filters on the caller center', async () => {
    callerRole = 'owner';
    const result = await outcome();
    expect(result.status).toBe(200);
    const rows = (result.body?.rows as Row[]) ?? [];
    expect(rows.map((row) => row.id)).toEqual(['log-a']);
    expect(eqCalls).toContainEqual({
      table: 'franchisor_access_log',
      column: 'center_id',
      value: CENTER_A,
    });
  });

  it('returns own-center rows for an admin', async () => {
    callerRole = 'admin';
    const result = await outcome();
    expect(result.status).toBe(200);
    const rows = (result.body?.rows as Row[]) ?? [];
    expect(rows.map((row) => row.id)).toEqual(['log-a']);
  });

  it('never returns a row from another center', async () => {
    callerRole = 'owner';
    const result = await outcome();
    const rows = (result.body?.rows as Row[]) ?? [];
    expect(rows.some((row) => row.center_id === CENTER_B)).toBe(false);
  });

  it('refuses staff with 403', async () => {
    callerRole = 'staff';
    const result = await outcome();
    expect(result.status).toBe(403);
    expect(eqCalls.filter((call) => call.table === 'franchisor_access_log')).toEqual([]);
  });

  it('refuses the franchisor with 403', async () => {
    callerRole = 'franchisor';
    const result = await outcome();
    expect(result.status).toBe(403);
    expect(eqCalls.filter((call) => call.table === 'franchisor_access_log')).toEqual([]);
  });

  it('refuses the Super Admin with 403', async () => {
    callerRole = 'super_admin';
    const result = await outcome();
    expect(result.status).toBe(403);
    expect(eqCalls.filter((call) => call.table === 'franchisor_access_log')).toEqual([]);
  });
});
