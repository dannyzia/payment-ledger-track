<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import { authFetch } from '$lib/api/client';
  import {
    loadCachedSettings,
    loadMonthDues,
    storeMonthDuesFromApi,
    type ApiDueRow,
    type LocalDueRow,
  } from '$lib/db/dues';
  import {
    isUpcomingMonthVisible,
    nextMonthOf,
    summarizeDues,
    todayDhakaDate,
  } from '$lib/dues/state';
  import { formatPoishaToBdt } from '@clt/shared';

  /**
   * Plan 025 §5.4 (CLT-T-121): compact dashboard card for current-month dues and
   * next month's Upcoming window. Reads Dexie first so it opens offline, then
   * refreshes from GET /api/v1/dues when the session is online.
   */

  const labels = messages.pending;

  const initialToday = todayDhakaDate();
  let today = $state(initialToday);
  let currentMonth = $state(initialToday.slice(0, 7));
  let nextMonth = $state(nextMonthOf(initialToday.slice(0, 7)));
  let upcomingNoticeDay = $state(20);
  let currentDues = $state<LocalDueRow[]>([]);
  let nextDues = $state<LocalDueRow[]>([]);
  let loading = $state(true);

  function summaryInput(rows: LocalDueRow[]) {
    return rows.map((due) => ({
      status: due.status,
      upcoming_from: due.upcomingFrom,
      due_date: due.dueDate,
      last_payment_date: due.lastPaymentDate,
      amount_poisha: due.amountPoisha,
    }));
  }

  const currentSummary = $derived(summarizeDues(summaryInput(currentDues), today));
  const nextSummary = $derived(summarizeDues(summaryInput(nextDues), today));
  const showNextMonth = $derived(isUpcomingMonthVisible(today, upcomingNoticeDay));

  async function refreshMonth(month: string): Promise<LocalDueRow[]> {
    if (session.isOnline) {
      try {
        const res = await authFetch(`/api/v1/dues?month=${month}`);
        if (res.ok) {
          const payload = (await res.json()) as { dues?: ApiDueRow[] };
          await storeMonthDuesFromApi(payload.dues ?? [], month);
        }
      } catch {
        // Keep the cached view; the screen shows the last synced dues.
      }
    }
    return loadMonthDues(month, today);
  }

  async function load(): Promise<void> {
    loading = true;
    today = todayDhakaDate();
    currentMonth = today.slice(0, 7);
    nextMonth = nextMonthOf(currentMonth);
    const settings = await loadCachedSettings();
    const day = settings?.fee_upcoming_notice_day ?? 20;
    upcomingNoticeDay = Number.isInteger(day) && day >= 1 && day <= 28 ? day : 20;

    currentDues = await loadMonthDues(currentMonth, today);
    if (isUpcomingMonthVisible(today, upcomingNoticeDay)) {
      nextDues = await loadMonthDues(nextMonth, today);
    }

    const [currentFresh, nextFresh] = await Promise.all([
      refreshMonth(currentMonth),
      isUpcomingMonthVisible(today, upcomingNoticeDay)
        ? refreshMonth(nextMonth)
        : Promise.resolve([]),
    ]);
    currentDues = currentFresh;
    nextDues = nextFresh;
    loading = false;
  }

  onMount(load);
</script>

<Card class="p-5">
  <div class="flex items-start justify-between gap-3 mb-4">
    <div>
      <h2 class="text-base font-semibold text-[var(--ink)]">{labels.cardTitle}</h2>
      <p class="text-xs text-[var(--muted)]">
        {labels.cardThisMonth}: {currentMonth}
      </p>
    </div>
    <a
      href="/pending"
      class="text-xs font-semibold text-[var(--accent)] hover:underline min-h-[44px] inline-flex items-center"
    >
      {labels.cardViewAll}
    </a>
  </div>

  {#if loading}
    <p class="text-sm text-[var(--muted)]">{labels.loading}</p>
  {:else}
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div class="rounded-xl border border-black/10 dark:border-white/10 p-3">
        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
          {labels.summaryDone}
        </p>
        <p class="text-2xl font-bold tabular-nums text-green-700">{currentSummary.done}</p>
      </div>
      <div class="rounded-xl border border-black/10 dark:border-white/10 p-3">
        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
          {labels.summaryPending}
        </p>
        <p class="text-2xl font-bold tabular-nums text-red-600">{currentSummary.pending}</p>
      </div>
      <div class="rounded-xl border border-black/10 dark:border-white/10 p-3">
        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
          {labels.summaryOverdue}
        </p>
        <p class="text-2xl font-bold tabular-nums text-red-700">{currentSummary.overdue}</p>
      </div>
      <div class="rounded-xl border border-black/10 dark:border-white/10 p-3">
        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
          {showNextMonth ? labels.summaryUpcoming : labels.summaryTotal}
        </p>
        <p class="text-2xl font-bold tabular-nums text-amber-700">
          {showNextMonth ? nextSummary.upcoming : currentSummary.total}
        </p>
      </div>
    </div>

    <div class="mt-4 flex flex-wrap items-center gap-2 text-xs">
      <Chip variant="default">
        {labels.collected}: {formatPoishaToBdt(BigInt(currentSummary.collectedPoisha))}
      </Chip>
      <Chip variant="default">
        {labels.pendingAmount}: {formatPoishaToBdt(BigInt(currentSummary.pendingPoisha))}
      </Chip>
      {#if showNextMonth}
        <Chip variant="default">{labels.cardNextMonth}: {nextMonth}</Chip>
      {/if}
    </div>
  {/if}
</Card>
