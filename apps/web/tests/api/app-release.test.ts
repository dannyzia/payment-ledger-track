import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Phase 0 of the student-fees plan: the published-release endpoints.
 *
 * `GET /api/v1/app/version` is public, because a phone on an old build must learn about
 * a newer APK before anyone signs in. `PUT /api/v1/admin/super/app-release` is the
 * platform seat's, and its numbers decide whether centres see a notice or cannot dismiss
 * one, so the guards are checked here rather than only in the screen.
 */

let callerRole: 'staff' | 'admin' | 'owner' | 'super_admin' = 'super_admin';

vi.mock('$lib/server/auth', () => ({
  getCallerContext: async () => ({
    userId: '00000000-0000-4000-8000-0000000000aa',
    role: callerRole,
    centerId: callerRole === 'super_admin' ? null : '11111111-1111-4111-8111-111111111111',
    active: true,
    capabilities: new Set<string>(),
    aal: 'aal2',
  }),
  requireRole: (caller: { role: string }, roles: readonly string[]) => {
    if (!roles.includes(caller.role)) {
      throw Object.assign(new Error('forbidden'), { status: 403 });
    }
  },
  requireCapability: () => undefined,
}));

vi.mock('$lib/server/assurance', () => ({
  requireAssurance: () => undefined,
  decodeAssurance: () => 'aal2',
}));

let releaseRow: Record<string, unknown> | null = null;
const rpc = vi.fn(async () => ({ data: null, error: null }));

vi.mock('$lib/server/supabase', () => ({
  getServiceSupabase: () => ({
    rpc,
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: releaseRow, error: null }),
        }),
      }),
    }),
  }),
}));

import { GET as versionGet } from '../../src/routes/api/v1/app/version/+server';
import {
  GET as releaseGet,
  PUT as releasePut,
} from '../../src/routes/api/v1/admin/super/app-release/+server';

function event(body?: unknown, method = 'GET'): RequestEvent {
  const url = new URL('http://localhost/api/v1/test');
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  return {
    request: new Request(url, init),
    url,
    params: {},
    locals: {},
  } as unknown as RequestEvent;
}

const published = {
  latest_version: '1.0.3',
  minimum_version: '1.0.1',
  download_url: '/downloads/dp-ledger-track.apk',
  notes: 'Faster ledger.',
  updated_at: '2026-12-13T00:00:00.000Z',
};

beforeEach(() => {
  callerRole = 'super_admin';
  releaseRow = null;
  rpc.mockClear();
});

describe('GET /api/v1/app/version', () => {
  it('publishes the newest and oldest supported version without a sign-in', async () => {
    releaseRow = published;
    const response = await versionGet(event());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      platform: 'android',
      latestVersion: '1.0.3',
      minimumVersion: '1.0.1',
      downloadUrl: '/downloads/dp-ledger-track.apk',
    });
  });

  it('answers 404 when nothing is published, so the app shows no notice', async () => {
    const response = await versionGet(event());
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('release_not_published');
  });
});

describe('PUT /api/v1/admin/super/app-release', () => {
  const valid = {
    latestVersion: '1.0.3',
    minimumVersion: '1.0.1',
    downloadUrl: '/downloads/dp-ledger-track.apk',
    notes: null,
  };

  it('refuses a centre admin', async () => {
    callerRole = 'admin';
    await expect(releasePut(event(valid, 'PUT'))).rejects.toMatchObject({ status: 403 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses a version that is not MAJOR.MINOR.PATCH', async () => {
    const response = await releasePut(event({ ...valid, latestVersion: 'v1.0.3' }, 'PUT'));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('invalid_payload');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('publishes through the audited RPC as the platform seat', async () => {
    const response = await releasePut(event(valid, 'PUT'));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_set_app_release', {
      p_platform: 'android',
      p_latest_version: '1.0.3',
      p_minimum_version: '1.0.1',
      p_download_url: '/downloads/dp-ledger-track.apk',
      p_notes: null,
      p_actor_id: '00000000-0000-4000-8000-0000000000aa',
    });
  });

  it('reads the published release back for the screen', async () => {
    releaseRow = published;
    const response = await releaseGet(event());
    expect((await response.json()).release).toMatchObject({
      latestVersion: '1.0.3',
      minimumVersion: '1.0.1',
    });
  });
});
