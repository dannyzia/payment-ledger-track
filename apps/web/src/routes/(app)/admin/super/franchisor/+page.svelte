<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import type {
    FranchisorAccessLogRow,
    FranchisorAccountRow,
    FranchisorGrantRow,
  } from '@clt/shared';
  import { hasCapability } from '$lib/capabilities';
  import { session } from '$lib/auth/session.svelte';
  import { supabase } from '$lib/supabase/client';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { messages } from '$lib/i18n/messages';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Chip from '$lib/ui/Chip.svelte';

  interface CenterOption {
    id: string;
    code: string;
    name: string;
  }

  const labels = messages.franchisorAdmin;
  const assurance = messages.franchisor;
  const role = $derived(session.user?.role ?? 'staff');
  const canRead = $derived(hasCapability(role, 'user.read_all'));

  let accounts = $state<FranchisorAccountRow[]>([]);
  let grants = $state<FranchisorGrantRow[]>([]);
  let centers = $state<CenterOption[]>([]);
  let accessRows = $state<FranchisorAccessLogRow[]>([]);
  let loading = $state(true);
  let errorMessage = $state('');
  let actionMessage = $state('');
  let formError = $state('');
  let assuranceRequired = $state(false);

  let email = $state('');
  let name = $state('');
  let creating = $state(false);
  let pendingDeactivate = $state<string | null>(null);
  let busyGrantKey = $state<string | null>(null);
  let busyGrantAll = $state<string | null>(null);

  async function ensureOk(res: Response): Promise<boolean> {
    if (res.ok) return true;
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    const code = body.error ?? body.message ?? '';
    if (res.status === 403 && code.includes('assurance_required')) {
      assuranceRequired = true;
      return false;
    }
    throw new Error(code || `HTTP ${res.status}`);
  }

  async function load(): Promise<void> {
    loading = true;
    errorMessage = '';
    assuranceRequired = false;
    try {
      const [accountsRes, grantsRes, centersRes] = await Promise.all([
        authFetch('/api/v1/admin/super/franchisor/accounts'),
        authFetch('/api/v1/admin/super/franchisor/grants'),
        authFetch('/api/v1/admin/super/centers'),
      ]);
      if (
        !(await ensureOk(accountsRes)) ||
        !(await ensureOk(grantsRes)) ||
        !(await ensureOk(centersRes))
      ) {
        return;
      }
      const accountsData = (await accountsRes.json()) as { accounts?: FranchisorAccountRow[] };
      const grantsData = (await grantsRes.json()) as { grants?: FranchisorGrantRow[] };
      const centersData = (await centersRes.json()) as { centers?: CenterOption[] };
      accounts = accountsData.accounts ?? [];
      grants = grantsData.grants ?? [];
      centers = (centersData.centers ?? []).map((center) => ({
        id: center.id,
        code: center.code,
        name: center.name,
      }));

      // Plan 027 §2: the access log RLS policy lets the Super Admin read every row.
      // Step 2 ships no seat route for the full log, so this screen reads it through
      // the authenticated client under that policy.
      const { data, error } = await supabase
        .from('franchisor_access_log')
        .select('id, franchisor_profile_id, center_id, report, filters, at')
        .order('at', { ascending: false })
        .limit(200);
      if (error) {
        errorMessage = labels.errorLoad;
      } else {
        accessRows = (data ?? []) as FranchisorAccessLogRow[];
      }
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  function hasActiveGrant(profileId: string, centerId: string): boolean {
    return grants.some(
      (grant) =>
        grant.franchisorProfileId === profileId &&
        grant.centerId === centerId &&
        grant.revokedAt === null,
    );
  }

  async function createAccount(): Promise<void> {
    formError = '';
    actionMessage = '';
    const trimmedEmail = email.trim();
    const trimmedName = name.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail) || trimmedName.length === 0) {
      formError = labels.invalidForm;
      return;
    }
    creating = true;
    try {
      const res = await authFetch('/api/v1/admin/super/franchisor/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', email: trimmedEmail, name: trimmedName }),
      });
      if (!(await ensureOk(res))) return;
      email = '';
      name = '';
      await load();
      actionMessage = labels.created;
    } catch (e) {
      formError = `${labels.createFailed} ${adminFetchError(e)}`;
    } finally {
      creating = false;
    }
  }

  async function deactivate(account: FranchisorAccountRow): Promise<void> {
    actionMessage = '';
    if (pendingDeactivate !== account.profileId) {
      pendingDeactivate = account.profileId;
      actionMessage = labels.confirmDeactivate;
      return;
    }
    pendingDeactivate = null;
    try {
      const res = await authFetch('/api/v1/admin/super/franchisor/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deactivate', profile_id: account.profileId }),
      });
      if (!(await ensureOk(res))) return;
      await load();
      actionMessage = labels.deactivated;
    } catch (e) {
      actionMessage = `${labels.deactivateFailed} ${adminFetchError(e)}`;
    }
  }

  async function setGrant(
    profileId: string,
    centerId: string,
    action: 'grant' | 'revoke',
  ): Promise<void> {
    const key = `${profileId}:${centerId}`;
    busyGrantKey = key;
    actionMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/super/franchisor/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, profile_id: profileId, center_id: centerId }),
      });
      if (!(await ensureOk(res))) return;
      await load();
      actionMessage = action === 'grant' ? labels.granted : labels.revoked;
    } catch (e) {
      actionMessage = `${labels.grantFailed} ${adminFetchError(e)}`;
    } finally {
      busyGrantKey = null;
    }
  }

  async function grantAll(account: FranchisorAccountRow): Promise<void> {
    busyGrantAll = account.profileId;
    actionMessage = '';
    try {
      for (const center of centers) {
        if (hasActiveGrant(account.profileId, center.id)) continue;
        const res = await authFetch('/api/v1/admin/super/franchisor/grants', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'grant',
            profile_id: account.profileId,
            center_id: center.id,
          }),
        });
        if (!(await ensureOk(res))) return;
      }
      await load();
      actionMessage = labels.granted;
    } catch (e) {
      actionMessage = `${labels.grantFailed} ${adminFetchError(e)}`;
    } finally {
      busyGrantAll = null;
    }
  }

  function when(value: string | null): string {
    return value ? new Date(value).toLocaleString() : labels.never;
  }

  function shortId(value: string): string {
    return value ? `${value.slice(0, 8)}…` : '—';
  }

  function filterText(filters: Record<string, unknown>): string {
    return JSON.stringify(filters ?? {});
  }

  onMount(() => {
    if (canRead) void load();
  });
</script>

<div class="p-6 max-w-6xl mx-auto w-full flex flex-col gap-5">
  <div class="on-navy relative -mx-6 px-6 pt-2.5 pb-3.5 mb-1">
    <div class="flex items-center gap-3">
      <span class="coupon-tab shrink-0">{labels.tab}</span>
      <div class="min-w-0">
        <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">{labels.title}</h1>
        <p class="hidden sm:block text-xs text-[var(--muted)]">{labels.subtitle}</p>
      </div>
    </div>
  </div>

  {#if !canRead}
    <Card class="p-6">
      <h2 class="text-lg font-bold text-[var(--ink)]">{labels.accessDenied}</h2>
      <Button class="mt-4" onclick={() => goto('/dashboard')}>{messages.menu.dashboard}</Button>
    </Card>
  {:else if assuranceRequired}
    <Card class="p-5">
      <h2 class="text-base font-bold text-[var(--ink)]">{assurance.assuranceTitle}</h2>
      <p class="text-sm text-[var(--muted)] mt-1">{assurance.assuranceBody}</p>
      <Button class="mt-3" variant="commission" onclick={() => goto('/admin/super/security')}>
        {assurance.assuranceLink}
      </Button>
    </Card>
  {:else}
    {#if errorMessage}
      <Card class="p-4">
        <p class="text-sm text-red-600">{labels.errorLoad} {errorMessage}</p>
      </Card>
    {/if}
    {#if actionMessage}
      <Card class="p-3">
        <p class="text-sm text-[var(--muted)]">{actionMessage}</p>
      </Card>
    {/if}

    <Card class="p-4">
      <h2 class="text-base font-bold text-[var(--ink)] mb-3">{labels.createTitle}</h2>
      <form
        class="flex flex-wrap items-end gap-3"
        onsubmit={(e) => {
          e.preventDefault();
          void createAccount();
        }}
      >
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">{labels.email}</span>
          <input
            type="email"
            bind:value={email}
            required
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">{labels.name}</span>
          <input
            type="text"
            bind:value={name}
            required
            maxlength={120}
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
          />
        </label>
        <Button type="submit" variant="commission" loading={creating}>{labels.create}</Button>
      </form>
      {#if formError}
        <p class="mt-2 text-sm text-red-600">{formError}</p>
      {/if}
    </Card>

    <Card class="p-4">
      <h2 class="text-base font-bold text-[var(--ink)] mb-3">{labels.accountsTitle}</h2>
      {#if loading}
        <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
      {:else if accounts.length === 0}
        <p class="text-sm text-[var(--muted)]">{labels.accountsEmpty}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead
              class="border-b border-black/10 dark:border-white/10 text-xs text-[var(--muted)]"
            >
              <tr>
                <th class="px-3 py-2 font-semibold">{labels.email}</th>
                <th class="px-3 py-2 font-semibold">{labels.name}</th>
                <th class="px-3 py-2 font-semibold">{labels.active}</th>
                <th class="px-3 py-2 font-semibold text-right">{labels.grantsCount}</th>
                <th class="px-3 py-2 font-semibold">{labels.lastAccess}</th>
                <th class="px-3 py-2 font-semibold text-right">{assurance.actions}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each accounts as account (account.profileId)}
                <tr>
                  <td class="px-3 py-3 text-[var(--ink)]">{account.email ?? '—'}</td>
                  <td class="px-3 py-3 text-[var(--ink)]">{account.name}</td>
                  <td class="px-3 py-3">
                    <Chip variant={account.active ? 'commission' : 'default'}>
                      {account.active ? labels.active : labels.inactive}
                    </Chip>
                  </td>
                  <td class="px-3 py-3 text-right tabular-nums">{account.grantCount}</td>
                  <td class="px-3 py-3 text-xs text-[var(--muted)]">
                    {when(account.lastAccessAt)}
                  </td>
                  <td class="px-3 py-3 text-right">
                    {#if account.active}
                      <Button
                        variant="default"
                        class="min-h-[44px] text-xs"
                        onclick={() => void deactivate(account)}
                      >
                        {labels.deactivate}
                      </Button>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Card>

    <Card class="p-4">
      <h2 class="text-base font-bold text-[var(--ink)] mb-3">{labels.grantsTitle}</h2>
      {#if loading}
        <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
      {:else if accounts.length === 0 || centers.length === 0}
        <p class="text-sm text-[var(--muted)]">{labels.noAccounts}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead
              class="border-b border-black/10 dark:border-white/10 text-xs text-[var(--muted)]"
            >
              <tr>
                <th class="px-3 py-2 font-semibold">{labels.name}</th>
                {#each centers as center (center.id)}
                  <th class="px-3 py-2 font-semibold text-center">
                    {center.code}
                    <span class="block text-[10px] font-normal">{center.name}</span>
                  </th>
                {/each}
                <th class="px-3 py-2 font-semibold text-right">{assurance.actions}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each accounts as account (account.profileId)}
                <tr>
                  <td class="px-3 py-3 text-[var(--ink)]">
                    {account.name}
                    <span class="block text-xs text-[var(--muted)]">{account.email ?? ''}</span>
                  </td>
                  {#each centers as center (center.id)}
                    {@const active = hasActiveGrant(account.profileId, center.id)}
                    {@const key = `${account.profileId}:${center.id}`}
                    <td class="px-3 py-3 text-center">
                      <Button
                        variant={active ? 'default' : 'commission'}
                        class="min-h-[44px] text-xs"
                        loading={busyGrantKey === key}
                        disabled={busyGrantKey !== null && busyGrantKey !== key}
                        onclick={() =>
                          void setGrant(account.profileId, center.id, active ? 'revoke' : 'grant')}
                      >
                        {active ? labels.revoke : labels.grant}
                      </Button>
                    </td>
                  {/each}
                  <td class="px-3 py-3 text-right">
                    <Button
                      variant="default"
                      class="min-h-[44px] text-xs"
                      loading={busyGrantAll === account.profileId}
                      onclick={() => void grantAll(account)}
                    >
                      {labels.grantAll}
                    </Button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Card>

    <Card class="p-4">
      <h2 class="text-base font-bold text-[var(--ink)] mb-3">{labels.accessLogTitle}</h2>
      {#if loading}
        <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
      {:else if accessRows.length === 0}
        <p class="text-sm text-[var(--muted)]">{labels.accessLogEmpty}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead
              class="border-b border-black/10 dark:border-white/10 text-xs text-[var(--muted)]"
            >
              <tr>
                <th class="px-3 py-2 font-semibold">{assurance.accessedAt}</th>
                <th class="px-3 py-2 font-semibold">{labels.name}</th>
                <th class="px-3 py-2 font-semibold">{assurance.center}</th>
                <th class="px-3 py-2 font-semibold">{assurance.report}</th>
                <th class="px-3 py-2 font-semibold">{assurance.filters}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each accessRows as row (row.id)}
                <tr>
                  <td class="px-3 py-3 text-xs text-[var(--muted)] whitespace-nowrap">
                    {new Date(row.at).toLocaleString()}
                  </td>
                  <td class="px-3 py-3 font-mono text-xs text-[var(--muted)]">
                    {shortId(row.franchisor_profile_id)}
                  </td>
                  <td class="px-3 py-3 font-mono text-xs text-[var(--muted)]">
                    {shortId(row.center_id)}
                  </td>
                  <td class="px-3 py-3 text-[var(--ink)]">{row.report}</td>
                  <td class="px-3 py-3 font-mono text-xs text-[var(--muted)] truncate max-w-xs">
                    {filterText(row.filters)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Card>
  {/if}
</div>
