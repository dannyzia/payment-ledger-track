import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-096 — the PUBLIC_DEMO_MODE guards.
 *
 * Three actions leave the demo database or cannot be undone by the monthly reset:
 * invitation email, file upload, and closing a month. Each of their routes must
 * answer 403 `demo_mode` when the flag is on, and must not intercept anything when it
 * is off (the companion file `demo-mode-unset.test.ts` drives the real module for
 * that half).
 *
 * Only the flag is toggled here; the routes, their order of checks and their error
 * shapes are the shipped ones.
 */

const CENTER = '11111111-1111-4111-8111-111111111111';

let demoOn = true;
let callerRole: 'owner' | 'staff' | 'super_admin' = 'owner';

vi.mock('$lib/demo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/demo')>();
  return { ...actual, isDemoMode: () => demoOn };
});

vi.mock('$lib/server/auth', () => ({
  getCallerContext: async () => ({
    userId: '00000000-0000-4000-8000-0000000000aa',
    role: callerRole,
    centerId: callerRole === 'super_admin' ? null : CENTER,
    active: true,
    capabilities: new Set<string>(),
    aal: 'aal2',
  }),
  requireRole: () => undefined,
  requireCapability: () => undefined,
}));

vi.mock('$lib/server/assurance', () => ({
  requireAssurance: () => undefined,
  decodeAssurance: () => 'aal2',
}));

const rpc = vi.fn(async () => ({ data: null, error: null }));

vi.mock('$lib/server/supabase', () => ({
  getServiceSupabase: () => ({
    rpc,
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }),
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
        getUserById: async () => ({ data: { user: null }, error: null }),
        inviteUserByEmail: async () => ({ data: { user: null }, error: null }),
        updateUserById: async () => ({ data: { user: null }, error: null }),
        createUser: async () => ({ data: { user: null }, error: null }),
      },
    },
  }),
}));

import { POST as invitePost } from '../../src/routes/api/v1/admin/users/invite/+server';
import { POST as receiptUploadPost } from '../../src/routes/api/v1/settlements/receipts/upload/+server';
import { POST as statementUploadPost } from '../../src/routes/api/v1/reconcile/statements/upload/+server';
import { POST as monthClosePost } from '../../src/routes/api/v1/months/close/+server';
import { POST as centerCreatePost } from '../../src/routes/api/v1/admin/super/centers/+server';
import { PATCH as centerPatch } from '../../src/routes/api/v1/admin/super/centers/[id]/+server';

function event(body: BodyInit | undefined, method = 'POST'): RequestEvent {
  const url = new URL('http://localhost/api/v1/test');
  const init: RequestInit = { method };
  if (body !== undefined) init.body = body;
  return {
    request: new Request(url, init),
    url,
    params: { id: CENTER },
    locals: {},
    cookies: { get: () => undefined },
  } as unknown as RequestEvent;
}

function json(body: unknown): string {
  return JSON.stringify(body);
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(() => {
  demoOn = true;
  callerRole = 'owner';
});

describe('with PUBLIC_DEMO_MODE on', () => {
  it('refuses an invitation with 403 demo_mode', async () => {
    const response = await invitePost(
      event(json({ email: 'someone@example.com', role: 'staff', fullName: 'Someone' })),
    );
    expect(response.status).toBe(403);
    const body = await readBody(response);
    expect(body.error).toBe('demo_mode');
    expect(body.feature).toBe('invite');
  });

  it('refuses a receipt upload with 403 demo_mode', async () => {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([1, 2, 3])]), 'receipt.png');
    const response = await receiptUploadPost(event(form));
    expect(response.status).toBe(403);
    expect((await readBody(response)).feature).toBe('upload');
  });

  it('refuses a statement upload with 403 demo_mode', async () => {
    const form = new FormData();
    form.set('file', new Blob(['a,b\n1,2\n']), 'statement.csv');
    const response = await statementUploadPost(event(form));
    expect(response.status).toBe(403);
    expect((await readBody(response)).feature).toBe('upload');
  });

  it('refuses to close a month with 403 demo_mode', async () => {
    const response = await monthClosePost(event(json({ month: '2026-11-01' })));
    expect(response.status).toBe(403);
    expect((await readBody(response)).feature).toBe('close_month');
  });

  it('refuses centre provisioning, which invites its owner by email', async () => {
    callerRole = 'super_admin';
    const response = await centerCreatePost(
      event(
        json({
          code: 'NEW1',
          name: 'New Centre',
          legalEntityName: 'New Centre',
          address: 'Dhaka',
          phone: '+8801700000000',
          ownerEmail: 'owner@example.com',
          ownerName: 'New Owner',
        }),
      ),
    );
    expect(response.status).toBe(403);
    expect((await readBody(response)).feature).toBe('invite');
  });

  it('refuses the owner-invitation half of a centre edit', async () => {
    callerRole = 'super_admin';
    const response = await centerPatch(event(json({ ownerEmail: 'owner@example.com' }), 'PATCH'));
    expect(response.status).toBe(403);
    expect((await readBody(response)).feature).toBe('invite');
  });

  it('still allows a centre edit that does not touch the owner', async () => {
    callerRole = 'super_admin';
    const response = await centerPatch(event(json({ name: 'Renamed' }), 'PATCH'));
    const body = await response.json();
    expect(body.error).not.toBe('demo_mode');
  });
});

describe('with PUBLIC_DEMO_MODE off', () => {
  beforeEach(() => {
    demoOn = false;
  });

  it('leaves the invitation role gate in charge', async () => {
    callerRole = 'staff';
    const response = await invitePost(
      event(json({ email: 'someone@example.com', role: 'staff', fullName: 'Someone' })),
    );
    expect(response.status).toBe(403);
    expect((await readBody(response)).error).toBe('unauthorized');
  });

  it('lets an owner invitation through to payload validation', async () => {
    const response = await invitePost(event(json({})));
    expect(response.status).toBe(400);
    expect((await readBody(response)).error).toBe('invalid_payload');
  });

  it('leaves the receipt upload gate in charge', async () => {
    callerRole = 'staff';
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([1])]), 'receipt.png');
    const response = await receiptUploadPost(event(form));
    expect(response.status).toBe(403);
    expect((await readBody(response)).error).toBe('unauthorized');
  });

  it('lets a receipt upload through to file validation', async () => {
    const form = new FormData();
    form.set('note', 'no file attached');
    const response = await receiptUploadPost(event(form));
    expect(response.status).toBe(400);
    expect((await readBody(response)).error).toBe('missing_file');
  });

  it('lets a statement upload through to file validation', async () => {
    const form = new FormData();
    form.set('note', 'no file attached');
    // This route uses SvelteKit's error(), so the refusal arrives as a thrown HttpError.
    await expect(statementUploadPost(event(form))).rejects.toMatchObject({
      status: 400,
      body: { message: 'missing_file' },
    });
  });

  it('leaves the owner-only month close gate in charge', async () => {
    callerRole = 'staff';
    const response = await monthClosePost(event(json({ month: '2026-11-01' })));
    expect(response.status).toBe(403);
    expect((await readBody(response)).error).toBe('unauthorized');
  });

  it('lets an owner close request through to payload validation', async () => {
    const response = await monthClosePost(event(json({})));
    expect(response.status).toBe(400);
    expect((await readBody(response)).error).toBe('invalid_payload');
  });
});
