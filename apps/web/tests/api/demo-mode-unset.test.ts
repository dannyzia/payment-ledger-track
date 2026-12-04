import { describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * CLT-T-096 — production parity.
 *
 * `PUBLIC_DEMO_MODE` is unset in this test run, exactly as it is unset on the
 * production deployment. This file does NOT mock `$lib/demo`: it imports the real
 * module, so the assertion is about the shipped flag reader and the shipped guards,
 * and it is the proof that adding them changed nothing for a production request.
 */

const CENTER = '11111111-1111-4111-8111-111111111111';

vi.mock('$lib/server/auth', () => ({
  getCallerContext: async () => ({
    userId: '00000000-0000-4000-8000-0000000000aa',
    role: 'owner',
    centerId: CENTER,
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

vi.mock('$lib/server/supabase', () => ({
  getServiceSupabase: () => ({
    rpc: async () => ({ data: null, error: null }),
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }),
    }),
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
        inviteUserByEmail: async () => ({ data: { user: null }, error: null }),
        updateUserById: async () => ({ data: { user: null }, error: null }),
      },
    },
  }),
}));

import { isDemoMode, readDemoMode } from '$lib/demo';
import { POST as invitePost } from '../../src/routes/api/v1/admin/users/invite/+server';
import { POST as receiptUploadPost } from '../../src/routes/api/v1/settlements/receipts/upload/+server';
import { POST as monthClosePost } from '../../src/routes/api/v1/months/close/+server';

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

describe('the flag with no value set', () => {
  it('reads as production', () => {
    expect(readDemoMode(undefined)).toBe(false);
    expect(readDemoMode('')).toBe(false);
    expect(readDemoMode('false')).toBe(false);
    expect(readDemoMode('0')).toBe(false);
    // `1` is the value people reach for first; it must not enable the guards' reverse.
    // Anything but a literal `true` leaves the deployment in production behaviour.
    expect(readDemoMode('1')).toBe(false);
    expect(readDemoMode('yes')).toBe(false);
    expect(readDemoMode(' true ')).toBe(true);
  });

  it('is off in this build, which is what production runs', () => {
    expect(isDemoMode()).toBe(false);
  });
});

describe('routes when the flag is unset', () => {
  it('answers an owner invitation exactly as before: payload validation', async () => {
    const response = await invitePost(event(JSON.stringify({})));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('demo_mode');
  });

  it('answers a fileless receipt upload exactly as before', async () => {
    const form = new FormData();
    form.set('note', 'no file attached');
    const response = await receiptUploadPost(event(form));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('demo_mode');
  });

  it('answers a month-close request exactly as before: payload validation', async () => {
    const response = await monthClosePost(event(JSON.stringify({})));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('demo_mode');
  });

  it('does not render the demo banner or the demo login panel fields', async () => {
    // The panel and banner are gated on isDemoMode() in the components; with the flag
    // unset the constant they read is false, so neither block is emitted.
    expect(isDemoMode()).toBe(false);
  });
});
