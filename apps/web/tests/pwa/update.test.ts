import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decideDeadBackendRecovery,
  isBackendReachable,
  RECOVERY_FLAG,
  runDeadBackendGuard,
} from '../../src/lib/pwa/update';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function fakeRegistration(overrides: Partial<ServiceWorkerRegistration> = {}) {
  return {
    waiting: null as ServiceWorker | null,
    installing: null as ServiceWorker | null,
    update: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('dead-backend guard decision logic (CLT-R-035)', () => {
  it('recovers when online, backend dead, new worker present, not yet attempted', () => {
    expect(
      decideDeadBackendRecovery({
        online: true,
        backendReachable: false,
        hasNewWorker: true,
        alreadyAttempted: false,
      }),
    ).toBe('recover');
  });

  it('never acts when offline', () => {
    expect(
      decideDeadBackendRecovery({
        online: false,
        backendReachable: false,
        hasNewWorker: true,
        alreadyAttempted: false,
      }),
    ).toBe('skip');
  });

  it('does nothing when the backend is reachable', () => {
    expect(
      decideDeadBackendRecovery({
        online: true,
        backendReachable: true,
        hasNewWorker: true,
        alreadyAttempted: false,
      }),
    ).toBe('skip');
  });

  it('loop guard blocks a second recovery in the same session', () => {
    expect(
      decideDeadBackendRecovery({
        online: true,
        backendReachable: false,
        hasNewWorker: true,
        alreadyAttempted: true,
      }),
    ).toBe('skip');
  });
});

describe('dead-backend probe', () => {
  it('treats a rejected fetch (DNS/connection failure) as unreachable', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      isBackendReachable('https://dead.example.supabase.co', fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(false);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://dead.example.supabase.co/auth/v1/health',
      expect.objectContaining({ mode: 'no-cors', cache: 'no-store' }),
    );
  });

  it('treats a resolved response as reachable', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ status: 0 });
    await expect(
      isBackendReachable('https://live.example.supabase.co', fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(true);
  });
});

describe('runDeadBackendGuard', () => {
  it('online + dead host: runs one update check and reloads once', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const reg = fakeRegistration();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const reload = vi.fn();
    const waiting = { postMessage: vi.fn() } as unknown as ServiceWorker;
    reg.update = vi.fn().mockImplementation(async () => {
      reg.waiting = waiting;
    });

    const result = await runDeadBackendGuard({
      online: true,
      supabaseUrl: 'https://dead.example.supabase.co',
      sessionStorage: storage,
      getRegistration: vi.fn().mockResolvedValue(reg),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      reload,
      reloadDelayMs: 10,
    });

    expect(result).toBe('update_triggered');
    expect(reg.update).toHaveBeenCalledTimes(1);
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(storage.getItem(RECOVERY_FLAG)).toBe('1');
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10);
    expect(reload).toHaveBeenCalledTimes(1);

    // A second run in the same session is a no-op (no loop).
    const second = await runDeadBackendGuard({
      online: true,
      supabaseUrl: 'https://dead.example.supabase.co',
      sessionStorage: storage,
      getRegistration: vi.fn().mockResolvedValue(reg),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      reload,
      reloadDelayMs: 10,
    });
    expect(second).toBe('already_attempted');
    vi.advanceTimersByTime(10);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('offline: does not probe, update, or reload', async () => {
    const storage = memoryStorage();
    const reg = fakeRegistration();
    const fetchImpl = vi.fn();
    const reload = vi.fn();

    const result = await runDeadBackendGuard({
      online: false,
      supabaseUrl: 'https://dead.example.supabase.co',
      sessionStorage: storage,
      getRegistration: vi.fn().mockResolvedValue(reg),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      reload,
    });

    expect(result).toBe('offline');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(reg.update).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(storage.getItem(RECOVERY_FLAG)).toBeNull();
  });

  it('dead host with no newer worker: no reload, normal error state', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const reg = fakeRegistration();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const reload = vi.fn();

    const result = await runDeadBackendGuard({
      online: true,
      supabaseUrl: 'https://dead.example.supabase.co',
      sessionStorage: storage,
      getRegistration: vi.fn().mockResolvedValue(reg),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      reload,
      reloadDelayMs: 10,
    });

    expect(result).toBe('no_new_worker');
    expect(reg.update).toHaveBeenCalledTimes(1);
    expect(storage.getItem(RECOVERY_FLAG)).toBe('1');
    vi.advanceTimersByTime(100);
    expect(reload).not.toHaveBeenCalled();
  });

  it('reachable backend: no worker update and no reload', async () => {
    const storage = memoryStorage();
    const reg = fakeRegistration();
    const fetchImpl = vi.fn().mockResolvedValue({ status: 0 });
    const reload = vi.fn();

    const result = await runDeadBackendGuard({
      online: true,
      supabaseUrl: 'https://live.example.supabase.co',
      sessionStorage: storage,
      getRegistration: vi.fn().mockResolvedValue(reg),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      reload,
    });

    expect(result).toBe('reachable');
    expect(reg.update).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
