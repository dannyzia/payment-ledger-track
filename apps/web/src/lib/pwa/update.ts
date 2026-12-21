/**
 * PWA service-worker update recovery (CLT-R-035, CLT-T-178).
 *
 * The app precaches its shell. If a deployed bundle bakes a backend origin
 * that later goes away (DNS/connection failure), a stale cached shell would
 * otherwise stay in control until the user clears site data. This module
 * checks for that one condition at startup: device online, baked backend
 * unreachable, and a newer worker available. It then activates the new
 * worker and reloads once. A sessionStorage flag makes a second reload
 * impossible. Offline devices are never touched (Hard Rule 6).
 */

export const RECOVERY_FLAG = 'clt_sw_dead_backend_recovery_attempted';
export const DEFAULT_PROBE_TIMEOUT_MS = 5000;
export const DEFAULT_RELOAD_DELAY_MS = 3000;

export interface DeadBackendState {
  online: boolean;
  backendReachable: boolean;
  hasNewWorker: boolean;
  alreadyAttempted: boolean;
}

export type DeadBackendDecision = 'skip' | 'recover';

/**
 * Pure decision for the dead-backend guard.
 * Recovery runs only when the device is online, the baked backend cannot be
 * reached, a newer worker exists, and this session has not already tried.
 */
export function decideDeadBackendRecovery(state: DeadBackendState): DeadBackendDecision {
  if (!state.online) return 'skip';
  if (state.backendReachable) return 'skip';
  if (state.alreadyAttempted) return 'skip';
  if (!state.hasNewWorker) return 'skip';
  return 'recover';
}

export function supabaseHealthUrl(supabaseUrl: string): string {
  try {
    return new URL('/auth/v1/health', supabaseUrl).toString();
  } catch {
    return supabaseUrl;
  }
}

/**
 * Probes the baked backend origin. A dead DNS entry or refused connection
 * rejects the fetch with a TypeError, which we treat as unreachable.
 * `no-cors` gives an opaque response for a live host without CORS errors.
 */
export async function isBackendReachable(
  supabaseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (!supabaseUrl) return true;
  const url = supabaseHealthUrl(supabaseUrl);
  if (!/^https?:\/\//i.test(url)) return true;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, timeoutMs)
    : null;

  try {
    await fetchImpl(url, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type DeadBackendGuardResult =
  | 'offline'
  | 'already_attempted'
  | 'no_backend'
  | 'reachable'
  | 'no_registration'
  | 'no_controller'
  | 'no_new_worker'
  | 'update_triggered'
  | 'probe_failed';

export interface DeadBackendGuardOptions {
  online: boolean;
  supabaseUrl: string;
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  getRegistration: () => Promise<ServiceWorkerRegistration | null | undefined>;
  /** True when a worker already controls this page; a first install is not stale. */
  hasController?: boolean;
  fetchImpl?: typeof fetch;
  reload?: () => void;
  timeoutMs?: number;
  reloadDelayMs?: number;
  log?: (message: string, error?: unknown) => void;
}

function safeGet(storage: Pick<Storage, 'getItem'>, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: Pick<Storage, 'setItem'>, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Storage can be blocked in private mode; the in-flight guard still runs.
  }
}

/**
 * Startup guard. Only acts when online and the baked backend is unreachable.
 * Sets the loop-guard flag before any update attempt. When a waiting or
 * installing worker appears it sends SKIP_WAITING and reloads once, either on
 * `controllerchange` or after `reloadDelayMs`. When no newer worker exists it
 * returns without reloading, so the app's normal error state is shown.
 */
export async function runDeadBackendGuard(
  options: DeadBackendGuardOptions,
): Promise<DeadBackendGuardResult> {
  const {
    online,
    supabaseUrl,
    sessionStorage,
    getRegistration,
    hasController = true,
    fetchImpl = fetch,
    reload = () => window.location.reload(),
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    reloadDelayMs = DEFAULT_RELOAD_DELAY_MS,
    log = (message, error) => console.warn(message, error),
  } = options;

  if (!online) return 'offline';
  if (!supabaseUrl) return 'no_backend';
  if (safeGet(sessionStorage, RECOVERY_FLAG)) return 'already_attempted';

  let reachable = true;
  try {
    reachable = await isBackendReachable(supabaseUrl, fetchImpl, timeoutMs);
  } catch (error) {
    log('Dead-backend probe failed unexpectedly:', error);
    return 'probe_failed';
  }
  if (reachable) return 'reachable';

  let registration: ServiceWorkerRegistration | null | undefined;
  try {
    registration = await getRegistration();
  } catch (error) {
    log('Service worker registration lookup failed:', error);
    return 'no_registration';
  }
  if (!registration) return 'no_registration';
  if (!hasController) return 'no_controller';

  // Mark before touching the worker: if activation triggers a reload, the
  // reloaded page must see the flag and never attempt recovery again.
  safeSet(sessionStorage, RECOVERY_FLAG, '1');

  let candidate: ServiceWorker | null | undefined = registration.waiting ?? registration.installing;
  if (!candidate) {
    try {
      await registration.update();
    } catch (error) {
      log('Service worker update check failed:', error);
    }
    candidate = registration.waiting ?? registration.installing;
  }

  if (!candidate) {
    return decideDeadBackendRecovery({
      online,
      backendReachable: false,
      hasNewWorker: false,
      alreadyAttempted: true,
    }) === 'recover'
      ? 'update_triggered'
      : 'no_new_worker';
  }

  const decision = decideDeadBackendRecovery({
    online,
    backendReachable: false,
    hasNewWorker: true,
    alreadyAttempted: false,
  });
  if (decision !== 'recover') return 'no_new_worker';

  let reloaded = false;
  const reloadOnce = () => {
    if (reloaded) return;
    reloaded = true;
    reload();
  };

  // No controllerchange listener here: registerType 'autoUpdate' already reloads
  // once on controllerchange. The fallback timer covers the prompt case or a
  // missed activation; the page unload cancels it when the worker reload wins.
  console.info('[clt] dead-backend guard: new worker found, activating and reloading once');

  try {
    candidate.postMessage({ type: 'SKIP_WAITING' });
  } catch (error) {
    log('Could not ask the new worker to activate:', error);
  }

  setTimeout(reloadOnce, reloadDelayMs);
  return 'update_triggered';
}
