<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import type { FranchisorAccessLogRow } from '@clt/shared';
  import { hasCapability } from '$lib/capabilities';
  import { session } from '$lib/auth/session.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { messages } from '$lib/i18n/messages';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';

  const labels = messages.franchisor;
  const role = $derived(session.user?.role ?? 'staff');
  const canView = $derived(hasCapability(role, 'franchisor.view'));

  let rows = $state<FranchisorAccessLogRow[]>([]);
  let loading = $state(true);
  let errorMessage = $state('');
  let assuranceRequired = $state(false);

  async function load(): Promise<void> {
    loading = true;
    errorMessage = '';
    assuranceRequired = false;
    try {
      const res = await authFetch('/api/v1/franchisor/access-log');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        const code = body.error ?? body.message ?? '';
        if (res.status === 403 && code.includes('assurance_required')) {
          assuranceRequired = true;
          return;
        }
        throw new Error(code || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { rows?: FranchisorAccessLogRow[] };
      rows = data.rows ?? [];
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  function when(value: string): string {
    return value ? new Date(value).toLocaleString() : '—';
  }

  function filterText(filters: Record<string, unknown>): string {
    return JSON.stringify(filters ?? {});
  }

  onMount(() => {
    if (canView) void load();
  });
</script>

<div class="p-6 max-w-6xl mx-auto w-full flex flex-col gap-5">
  {#if !canView}
    <Card class="p-6">
      <h1 class="text-xl font-bold text-[var(--ink)]">{labels.accessDenied}</h1>
      <Button class="mt-4" onclick={() => goto('/dashboard')}>{messages.menu.dashboard}</Button>
    </Card>
  {:else}
    <div class="on-navy relative -mx-6 px-6 pt-2.5 pb-3.5 mb-1">
      <div class="flex items-center gap-3">
        <span class="coupon-tab shrink-0">{labels.tab}</span>
        <div class="min-w-0">
          <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">
            {labels.accessLogTitle}
          </h1>
          <p class="hidden sm:block text-xs text-[var(--muted)]">{labels.accessLogSubtitle}</p>
        </div>
      </div>
    </div>

    {#if assuranceRequired}
      <Card class="p-5">
        <h2 class="text-base font-bold text-[var(--ink)]">{labels.assuranceTitle}</h2>
        <p class="text-sm text-[var(--muted)] mt-1">{labels.assuranceBody}</p>
        <Button class="mt-3" variant="commission" onclick={() => goto('/admin/super/security')}>
          {labels.assuranceLink}
        </Button>
      </Card>
    {:else}
      {#if errorMessage}
        <Card class="p-4">
          <p class="text-sm text-red-600">{labels.errorLoad} {errorMessage}</p>
        </Card>
      {/if}

      {#if loading}
        <Card class="p-6">
          <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
        </Card>
      {:else if rows.length === 0}
        <Card class="p-6">
          <p class="text-sm text-[var(--muted)]">{labels.empty}</p>
        </Card>
      {:else}
        <Card class="p-0 overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead
              class="border-b border-black/10 dark:border-white/10 text-xs text-[var(--muted)]"
            >
              <tr>
                <th class="px-4 py-3 font-semibold">{labels.accessedAt}</th>
                <th class="px-4 py-3 font-semibold">{labels.report}</th>
                <th class="px-4 py-3 font-semibold">{labels.center}</th>
                <th class="px-4 py-3 font-semibold">{labels.filters}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each rows as row (row.id)}
                <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                  <td class="px-4 py-3 text-[var(--muted)] whitespace-nowrap">{when(row.at)}</td>
                  <td class="px-4 py-3 text-[var(--ink)]">{row.report}</td>
                  <td class="px-4 py-3 font-mono text-xs text-[var(--muted)]">
                    {row.center_id.slice(0, 8)}…
                  </td>
                  <td class="px-4 py-3 font-mono text-xs text-[var(--muted)] truncate max-w-xs">
                    {filterText(row.filters)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </Card>
      {/if}
    {/if}
  {/if}
</div>
