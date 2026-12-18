<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    FRANCHISOR_MONTH_REGEX,
    formatPoishaToBdt,
    type FranchisorCenterDetail,
  } from '@clt/shared';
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
  const centerId = $derived(page.params.id ?? '');

  function currentDhakaMonth(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })
      .format(new Date())
      .slice(0, 7);
  }

  const initialFrom = page.url.searchParams.get('from_month') ?? currentDhakaMonth();
  const initialTo = page.url.searchParams.get('to_month') ?? currentDhakaMonth();

  let fromMonth = $state(initialFrom);
  let toMonth = $state(initialTo);
  let detail = $state<FranchisorCenterDetail | null>(null);
  let loading = $state(true);
  let errorMessage = $state('');
  let validationError = $state('');
  let assuranceRequired = $state(false);
  let exporting = $state(false);

  function validateRange(): boolean {
    validationError = '';
    if (!FRANCHISOR_MONTH_REGEX.test(fromMonth) || !FRANCHISOR_MONTH_REGEX.test(toMonth)) {
      validationError = labels.invalidMonth;
      return false;
    }
    if (fromMonth > toMonth) {
      validationError = labels.invalidRange;
      return false;
    }
    return true;
  }

  async function ensureResponse(res: Response): Promise<boolean> {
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
    if (!validateRange()) return;
    if (!centerId) {
      errorMessage = labels.errorLoad;
      loading = false;
      return;
    }
    loading = true;
    errorMessage = '';
    assuranceRequired = false;
    try {
      const q = new URLSearchParams({ from_month: fromMonth, to_month: toMonth });
      const res = await authFetch(
        `/api/v1/franchisor/center/${encodeURIComponent(centerId)}?${q.toString()}`,
      );
      if (!(await ensureResponse(res))) return;
      const data = (await res.json()) as { detail?: FranchisorCenterDetail | null };
      detail = data.detail ?? null;
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function exportCsv(): Promise<void> {
    if (!validateRange() || !centerId) return;
    exporting = true;
    errorMessage = '';
    try {
      const q = new URLSearchParams({
        report: 'center_detail',
        center_id: centerId,
        from_month: fromMonth,
        to_month: toMonth,
      });
      const res = await authFetch(`/api/v1/franchisor/export?${q.toString()}`);
      if (!(await ensureResponse(res))) return;
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const filename =
        /filename="([^"]+)"/.exec(disposition)?.[1] ??
        `franchisor-export-center_detail-${fromMonth}-${toMonth}.csv`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      exporting = false;
    }
  }

  function money(value: string): string {
    return formatPoishaToBdt(BigInt(value || '0'));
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
          <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">{labels.centerTitle}</h1>
          <p class="hidden sm:block text-xs text-[var(--muted)]">{labels.centerSubtitle}</p>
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
      <div class="flex flex-wrap items-center justify-between gap-2">
        <a
          href="/franchisor"
          class="inline-flex min-h-[44px] items-center text-sm text-[var(--accent)] hover:underline"
        >
          {labels.back}
        </a>
      </div>

      <Card class="p-4">
        <form
          class="flex flex-wrap items-end gap-3"
          onsubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">{labels.fromMonth}</span>
            <input
              type="month"
              bind:value={fromMonth}
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">{labels.toMonth}</span>
            <input
              type="month"
              bind:value={toMonth}
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            />
          </label>
          <Button type="submit" variant="commission" disabled={loading}>{labels.apply}</Button>
          <Button
            variant="default"
            class="min-h-[44px]"
            loading={exporting}
            disabled={loading || !detail}
            onclick={exportCsv}
          >
            {labels.exportCsv}
          </Button>
        </form>
        {#if validationError}
          <p class="mt-2 text-sm text-red-600">{validationError}</p>
        {/if}
      </Card>

      {#if errorMessage}
        <Card class="p-4">
          <p class="text-sm text-red-600">{labels.errorLoad} {errorMessage}</p>
        </Card>
      {/if}

      {#if loading}
        <Card class="p-6">
          <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
        </Card>
      {:else if !detail}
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
                <th class="px-4 py-3 font-semibold">{labels.feeHead}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.gross}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.vat}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.commission}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.net}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.entries}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each detail.by_fee_head as row (row.fee_head_id)}
                <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                  <td class="px-4 py-3 text-[var(--ink)]">{row.fee_head_name}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.gross_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.vat_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.commission_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.net_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{row.entry_count}</td>
                </tr>
              {/each}
              {#if detail.by_fee_head.length === 0}
                <tr>
                  <td colspan="6" class="px-4 py-6 text-center text-[var(--muted)]">
                    {labels.empty}
                  </td>
                </tr>
              {/if}
            </tbody>
          </table>
        </Card>

        <Card class="p-0 overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead
              class="border-b border-black/10 dark:border-white/10 text-xs text-[var(--muted)]"
            >
              <tr>
                <th class="px-4 py-3 font-semibold">{labels.month}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.gross}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.vat}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.commission}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.net}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.entries}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each detail.by_month as row (row.month)}
                <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                  <td class="px-4 py-3 text-[var(--ink)]">{row.month}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.gross_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.vat_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.commission_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.net_poisha)}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{row.entry_count}</td>
                </tr>
              {/each}
              {#if detail.by_month.length === 0}
                <tr>
                  <td colspan="6" class="px-4 py-6 text-center text-[var(--muted)]">
                    {labels.empty}
                  </td>
                </tr>
              {/if}
            </tbody>
          </table>
        </Card>
      {/if}
    {/if}
  {/if}
</div>
