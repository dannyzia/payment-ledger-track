<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    FRANCHISOR_MONTH_REGEX,
    formatPoishaToBdt,
    type FranchisorRevenueByCenterRow,
    type FranchisorStudentHistoryRow,
  } from '@clt/shared';
  import { hasCapability } from '$lib/capabilities';
  import { session } from '$lib/auth/session.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { messages } from '$lib/i18n/messages';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';

  interface CenterOption {
    center_id: string;
    center_code: string;
    center_name: string;
  }

  const labels = messages.franchisor;
  const role = $derived(session.user?.role ?? 'staff');
  const canView = $derived(hasCapability(role, 'franchisor.view'));

  function currentDhakaMonth(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })
      .format(new Date())
      .slice(0, 7);
  }

  let fromMonth = $state(currentDhakaMonth());
  let toMonth = $state(currentDhakaMonth());
  let centers = $state<CenterOption[]>([]);
  let selectedCenterId = $state('');
  let rows = $state<FranchisorStudentHistoryRow[]>([]);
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

  async function loadCenters(): Promise<void> {
    const q = new URLSearchParams({ from_month: fromMonth, to_month: toMonth });
    const res = await authFetch(`/api/v1/franchisor/overview?${q.toString()}`);
    if (!(await ensureResponse(res))) return;
    const data = (await res.json()) as { rows?: FranchisorRevenueByCenterRow[] };
    centers = (data.rows ?? []).map((row) => ({
      center_id: row.center_id,
      center_code: row.center_code,
      center_name: row.center_name,
    }));
    if (!centers.some((center) => center.center_id === selectedCenterId)) {
      selectedCenterId = centers[0]?.center_id ?? '';
    }
  }

  async function loadStudents(): Promise<void> {
    if (!selectedCenterId) {
      rows = [];
      return;
    }
    const q = new URLSearchParams({
      center_id: selectedCenterId,
      from_month: fromMonth,
      to_month: toMonth,
    });
    const res = await authFetch(`/api/v1/franchisor/students?${q.toString()}`);
    if (!(await ensureResponse(res))) return;
    const data = (await res.json()) as { rows?: FranchisorStudentHistoryRow[] };
    rows = data.rows ?? [];
  }

  async function load(): Promise<void> {
    if (!validateRange()) return;
    loading = true;
    errorMessage = '';
    assuranceRequired = false;
    try {
      await loadCenters();
      if (!assuranceRequired) await loadStudents();
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function reloadStudents(): Promise<void> {
    loading = true;
    errorMessage = '';
    try {
      await loadStudents();
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function exportCsv(): Promise<void> {
    if (!validateRange() || !selectedCenterId) return;
    exporting = true;
    errorMessage = '';
    try {
      const q = new URLSearchParams({
        report: 'student_history',
        center_id: selectedCenterId,
        from_month: fromMonth,
        to_month: toMonth,
      });
      const res = await authFetch(`/api/v1/franchisor/export?${q.toString()}`);
      if (!(await ensureResponse(res))) return;
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const filename =
        /filename="([^"]+)"/.exec(disposition)?.[1] ??
        `franchisor-export-student_history-${fromMonth}-${toMonth}.csv`;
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
          <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">{labels.studentsTitle}</h1>
          <p class="hidden sm:block text-xs text-[var(--muted)]">{labels.studentsSubtitle}</p>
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
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">{labels.selectCenter}</span>
            <select
              bind:value={selectedCenterId}
              onchange={() => void reloadStudents()}
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            >
              {#each centers as center (center.center_id)}
                <option value={center.center_id}>{center.center_code} — {center.center_name}</option
                >
              {/each}
            </select>
          </label>
          <Button type="submit" variant="commission" disabled={loading}>{labels.apply}</Button>
          <Button
            variant="default"
            class="min-h-[44px]"
            loading={exporting}
            disabled={loading || !selectedCenterId}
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
      {:else if centers.length === 0}
        <Card class="p-6">
          <p class="text-sm text-[var(--muted)]">{labels.noCenters}</p>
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
                <th class="px-4 py-3 font-semibold">{labels.rollNo}</th>
                <th class="px-4 py-3 font-semibold">{labels.studentName}</th>
                <th class="px-4 py-3 font-semibold">{labels.feeHead}</th>
                <th class="px-4 py-3 font-semibold">{labels.periodMonth}</th>
                <th class="px-4 py-3 font-semibold text-right">{labels.amount}</th>
                <th class="px-4 py-3 font-semibold">{labels.entryDate}</th>
                <th class="px-4 py-3 font-semibold">{labels.receiptNumber}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each rows as row, index (`${row.entry_number}-${row.period_month}-${index}`)}
                <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                  <td class="px-4 py-3 text-[var(--muted)]">{row.roll_no ?? '—'}</td>
                  <td class="px-4 py-3 text-[var(--ink)]">{row.student_name}</td>
                  <td class="px-4 py-3 text-[var(--muted)]">{row.fee_head_name}</td>
                  <td class="px-4 py-3 text-[var(--muted)]">{row.period_month}</td>
                  <td class="px-4 py-3 text-right tabular-nums">{money(row.amount_poisha)}</td>
                  <td class="px-4 py-3 text-[var(--muted)]">{row.entry_date}</td>
                  <td class="px-4 py-3 font-mono text-xs text-[var(--muted)]">
                    {row.entry_number}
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
