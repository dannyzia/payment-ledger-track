<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import DueOutreachSheet from '$lib/ui/DueOutreachSheet.svelte';
  import { db, type LocalEntry, type LocalExpenseEntry, type CachedMessageTemplate } from '$lib/db';
  import { computeMonthlyAggregates } from '$lib/reports/aggregates';
  import {
    getAsiaDhakaDateString,
    computeExecutiveDeltas,
    calcPercentChange,
    computeMonthCost,
    buildMonthOptions,
    shouldShowPriorDelta,
    deltaToneClass,
    type ExecutiveDeltas,
  } from '$lib/dashboards/metrics';
  import { computeSettlementReminder } from '$lib/settlements/reminders';
  import { prevMonthOf, todayDhakaDate, type DueDisplayState } from '$lib/dues/state';
  import {
    loadOpenDues,
    OPEN_DUES_DISPLAY_CAP,
    type AssembledCommunication,
    type LocalDueRow,
  } from '$lib/db/dues';
  import { messages } from '$lib/i18n/messages';
  import { formatPoishaToBdt } from '@clt/shared';
  import { liveQuery } from 'dexie';

  interface Props {
    ownerName: string;
  }

  interface SettlementItem {
    id: string;
    month: string;
    payableName: string;
    dueDayOfMonth: number;
    expectedPoisha: string;
    paidPoisha: string;
    status: string;
    overpaymentReviewStatus?: 'none' | 'approved' | undefined;
    overpaymentApprovedAmount?: string | undefined;
    dueDate: string;
    isOverdue: boolean;
    isDueSoon: boolean;
    formattedDueDay: string;
  }

  interface UnclosedMonthItem {
    month: string;
    status: string;
  }

  interface VarianceAlertItem {
    id: string;
    kind: string;
    month: string;
    variancePoisha: string;
  }

  interface DailyBar {
    dayStr: string;
    grossPoisha: bigint;
    heightPct: number;
  }

  // 5-state settlement status badge map (CLT-D-017 pattern)
  const SETTLEMENT_BADGE_CLASSES: Record<string, string> = {
    paid: 'bg-emerald-500/10 text-emerald-700',
    overpaid: 'bg-purple-500/10 text-purple-700',
    partly_paid: 'bg-blue-500/10 text-blue-700',
    due: 'bg-amber-500/10 text-amber-700',
    not_applicable: 'bg-slate-500/10 text-slate-700',
  };

  const DUE_STATUS_CHIPS: Record<string, string> = {
    overdue: 'bg-red-100 text-red-700',
    pending: 'bg-amber-100 text-amber-700',
    upcoming: 'bg-slate-100 text-slate-700',
  };

  const MONTH_NAMES = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const MONTH_SHORT = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];

  const lbl = messages.dashboard;
  const pendingLabels = messages.pending;
  const syncLabels = messages.sync;

  let { ownerName }: Props = $props();
  const todayStr = getAsiaDhakaDateString();
  const todayDhaka = todayDhakaDate();
  const currentMonth = todayStr.slice(0, 7);

  // Shared month selector state (owner-dashboard-redesign §3): defaults to the current
  // Asia/Dhaka month on mount and is not persisted.
  let selectedMonth = $state(currentMonth);
  const prevMonth = $derived(prevMonthOf(selectedMonth));

  let firstDataMonth = $state<string | null>(null);
  const monthOptions = $derived(buildMonthOptions(firstDataMonth, currentMonth));
  const earliestDataMonth = $derived(
    monthOptions.length > 0 ? monthOptions[monthOptions.length - 1] : null,
  );
  const showPrior = $derived(shouldShowPriorDelta(earliestDataMonth, prevMonth));

  let windowedEntries = $state<LocalEntry[]>([]);
  let windowedExpenses = $state<LocalExpenseEntry[]>([]);
  let settlements = $state<SettlementItem[]>([]);
  let unclosedMonths = $state<UnclosedMonthItem[]>([]);
  let varianceAlerts = $state<VarianceAlertItem[]>([]);
  let highValueStaleCount = $state(0);

  let openDues = $state<LocalDueRow[]>([]);
  let duesLoading = $state(true);
  let templates = $state<CachedMessageTemplate[]>([]);
  let outreachOpen = $state(false);
  let outreachDue = $state<LocalDueRow | null>(null);

  function formatMonthName(ym: string): string {
    const [yearStr, monthStr] = ym.split('-');
    const year = parseInt(yearStr ?? '', 10);
    const month = parseInt(monthStr ?? '', 10);
    if (!year || !month || month < 1 || month > 12) return ym;
    return `${MONTH_NAMES[month - 1]} ${year}`;
  }

  function shortDate(iso: string): string {
    const [yearStr, monthStr, dayStr] = iso.split('-');
    const month = parseInt(monthStr ?? '', 10);
    const day = parseInt(dayStr ?? '', 10);
    if (!yearStr || !month || !day || month < 1 || month > 12) return iso;
    return `${day} ${MONTH_SHORT[month - 1]}`;
  }

  function longDate(iso: string): string {
    const [yearStr, monthStr, dayStr] = iso.split('-');
    const month = parseInt(monthStr ?? '', 10);
    const day = parseInt(dayStr ?? '', 10);
    if (!yearStr || !month || !day || month < 1 || month > 12) return iso;
    return `${day} ${MONTH_SHORT[month - 1]} ${yearStr}`;
  }

  function fill(template: string, vars: Record<string, string>): string {
    return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
  }

  // 1. Month selector data range: earliest month across entries, expenses, settlements, dues.
  $effect(() => {
    const sub = liveQuery(async () => {
      const [firstEntry, firstExpense, firstSettlement, firstDue] = await Promise.all([
        db.entries.orderBy('entry_date').first(),
        db.expenseEntries.orderBy('entry_date').first(),
        db.settlements.orderBy('month').first(),
        db.feeDues.orderBy('period_month').first(),
      ]);
      const months = [
        firstEntry?.entry_date,
        firstExpense?.entry_date,
        firstSettlement?.month,
        firstDue?.period_month,
      ]
        .filter((value): value is string => typeof value === 'string' && value.length >= 7)
        .map((value) => value.slice(0, 7))
        .sort();
      return months[0] ?? null;
    }).subscribe((month) => {
      firstDataMonth = month;
    });
    return () => sub.unsubscribe();
  });

  // 2. Selected-month financial window (prior + selected), resubscribed on change.
  $effect(() => {
    const selected = selectedMonth;
    const prev = prevMonth;
    const windowStart = `${prev}-01`;
    const windowEnd = `${selected}-31`;

    const subEntries = liveQuery(() =>
      db.entries.where('entry_date').between(windowStart, windowEnd, true, true).toArray(),
    ).subscribe((rows) => {
      windowedEntries = rows;
    });

    const subExpenses = liveQuery(() =>
      db.expenseEntries.where('entry_date').between(windowStart, windowEnd, true, true).toArray(),
    ).subscribe((rows) => {
      windowedExpenses = rows;
    });

    const subSettlements = liveQuery(async () => {
      const prevMonthDate = `${prev}-01`;
      const selectedMonthDate = `${selected}-01`;
      const setts = await db.settlements
        .where('month')
        .anyOf([prevMonthDate, selectedMonthDate])
        .toArray();
      const payables = await db.payables.toArray();
      const pMap = new Map(payables.map((p) => [p.id, p]));

      return setts.map((s) => {
        const payable = pMap.get(s.payable_id);
        const name = payable?.name ?? payable?.recipient_name ?? 'Payable';
        const dueDay = payable?.due_day ?? 15;
        const remindDays = payable?.remind_days_before ?? 3;
        const reminder = computeSettlementReminder(s.month, dueDay, remindDays, todayStr);

        return {
          id: s.id,
          month: s.month,
          payableName: name,
          dueDayOfMonth: dueDay,
          expectedPoisha: s.expected_poisha,
          paidPoisha: s.paid_poisha,
          status: s.status,
          overpaymentReviewStatus: s.overpayment_review_status,
          overpaymentApprovedAmount: s.overpayment_approved_amount_poisha,
          dueDate: reminder.dueDate,
          isOverdue: reminder.isOverdue && (s.status === 'due' || s.status === 'partly_paid'),
          isDueSoon:
            reminder.inReminderWindow && (s.status === 'due' || s.status === 'partly_paid'),
          formattedDueDay: reminder.formattedDueDay,
        };
      });
    }).subscribe((items) => {
      settlements = items;
    });

    return () => {
      subEntries.unsubscribe();
      subExpenses.unsubscribe();
      subSettlements.unsubscribe();
    };
  });

  // 3. Unclosed historical months, statement variance alerts and stale reviews (unchanged).
  $effect(() => {
    const subMonths = liveQuery(async () => {
      const closes = await db.monthCloses.toArray();
      const closedSet = new Set(
        closes.filter((c) => c.status === 'closed').map((c) => c.month.substring(0, 7)),
      );

      const firstEntry = await db.entries.orderBy('entry_date').first();
      if (!firstEntry) return [];

      const startMonth = firstEntry.entry_date.substring(0, 7);
      const unclosed: UnclosedMonthItem[] = [];

      let cur = startMonth;
      while (cur < currentMonth) {
        if (!closedSet.has(cur)) {
          unclosed.push({ month: cur, status: 'open' });
        }
        const [y, m] = cur.split('-').map(Number);
        const nextDate = new Date(Date.UTC(y, m, 1));
        cur = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}`;
      }
      return unclosed;
    }).subscribe((items) => {
      unclosedMonths = items;
    });

    const subStatements = liveQuery(() => db.statements.toArray()).subscribe((rows) => {
      varianceAlerts = rows
        .filter((st) => {
          if (st.status !== 'open') return false;
          const variance = computeStatementVariance(st);
          return variance !== 0n;
        })
        .map((st) => ({
          id: st.id,
          kind: st.kind,
          month: st.month,
          variancePoisha: computeStatementVariance(st).toString(),
        }));
    });

    const subStale = liveQuery(() =>
      db.entries
        .filter(
          (e) =>
            e.status === 'active' &&
            e.stale_rates === true &&
            (e.stale_review_status === undefined || e.stale_review_status === 'flagged') &&
            BigInt(e.gross_poisha) > 5000000n,
        )
        .count(),
    ).subscribe((c) => {
      highValueStaleCount = c;
    });

    return () => {
      subMonths.unsubscribe();
      subStatements.unsubscribe();
      subStale.unsubscribe();
    };
  });

  // 4. Live Pending Dues (current state, not month-scoped) and cached message templates.
  //    Dexie only — no network fetch on any dashboard card.
  $effect(() => {
    const subDues = liveQuery(() => loadOpenDues(todayDhaka)).subscribe((rows) => {
      openDues = rows;
      duesLoading = false;
    });
    const subTemplates = liveQuery(() => db.messageTemplates.toArray()).subscribe((rows) => {
      templates = rows;
    });
    return () => {
      subDues.unsubscribe();
      subTemplates.unsubscribe();
    };
  });

  function computeStatementVariance(st: {
    statement_total_poisha?: string | undefined;
    total_gross_poisha?: string | undefined;
    expected_poisha?: string | undefined;
    variance_poisha?: string | undefined;
  }): bigint {
    const total = BigInt(st.statement_total_poisha || st.total_gross_poisha || '0');
    const expected = BigInt(st.expected_poisha || '0');
    return st.variance_poisha !== undefined && st.variance_poisha !== ''
      ? BigInt(st.variance_poisha)
      : total - expected;
  }

  // Semantic decisions locked by owner-dashboard-redesign §0.
  const currentAgg = $derived(computeMonthlyAggregates(windowedEntries, selectedMonth));
  const priorAgg = $derived(computeMonthlyAggregates(windowedEntries, prevMonth));
  const currentCost = $derived(computeMonthCost(windowedExpenses, windowedEntries, selectedMonth));
  const priorCost = $derived(computeMonthCost(windowedExpenses, windowedEntries, prevMonth));

  // Net Earning = Revenue − Cost − VAT ≡ Σ net_poisha − Σ(expense amount + charge).
  const netEarning = $derived(
    currentAgg.totalGrossPoisha - currentCost.totalCostPoisha - currentAgg.totalVatPoisha,
  );
  const priorNetEarning = $derived(
    priorAgg.totalGrossPoisha - priorCost.totalCostPoisha - priorAgg.totalVatPoisha,
  );

  const deltas: ExecutiveDeltas = $derived(
    computeExecutiveDeltas(
      currentAgg.totalGrossPoisha,
      currentAgg.totalCommissionPoisha,
      netEarning,
      priorAgg.totalGrossPoisha,
      priorAgg.totalCommissionPoisha,
      priorNetEarning,
    ),
  );

  const costDeltaPoisha = $derived(currentCost.totalCostPoisha - priorCost.totalCostPoisha);
  const costDeltaPercent = $derived(
    calcPercentChange(currentCost.totalCostPoisha, priorCost.totalCostPoisha),
  );

  const monthIsEmpty = $derived(
    currentAgg.totalEntries === 0 && currentCost.totalCostPoisha === 0n,
  );
  const selectedMonthName = $derived(formatMonthName(selectedMonth));
  const priorMonthName = $derived(formatMonthName(prevMonth));

  const pendingOverpayments = $derived(
    settlements.filter((s) => {
      if (s.status !== 'overpaid') return false;
      const expected = BigInt(s.expectedPoisha || '0');
      const paid = BigInt(s.paidPoisha || '0');
      const surplus = paid - expected;
      return (
        s.overpaymentReviewStatus !== 'approved' ||
        s.overpaymentApprovedAmount !== surplus.toString()
      );
    }),
  );

  const overdueDuesCount = $derived(
    openDues.filter((due) => due.displayState === 'overdue').length,
  );
  const pendingAmountPoisha = $derived(
    openDues.reduce((sum, due) => sum + BigInt(due.amountPoisha || '0'), 0n),
  );
  const visibleDues = $derived(openDues.slice(0, OPEN_DUES_DISPLAY_CAP));
  const hiddenDuesCount = $derived(Math.max(0, openDues.length - OPEN_DUES_DISPLAY_CAP));

  function dueStateLabel(state: DueDisplayState): string {
    if (state === 'overdue') return pendingLabels.statusOverdue.toUpperCase();
    if (state === 'upcoming') return pendingLabels.statusUpcoming.toUpperCase();
    return pendingLabels.statusPending.toUpperCase();
  }

  function openOutreach(due: LocalDueRow): void {
    outreachDue = due;
    outreachOpen = true;
  }

  function handleOutreachLogged(dueId: string, latest: AssembledCommunication): void {
    openDues = openDues.map((row) =>
      row.id === dueId ? { ...row, latestCommunication: latest } : row,
    );
    if (outreachDue?.id === dueId) {
      outreachDue = { ...outreachDue, latestCommunication: latest };
    }
  }

  // Daily collections trend re-scoped to the selected month.
  const dailyTrendBars = $derived.by(() => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();

    const daySums = new Map<number, bigint>();
    for (let d = 1; d <= daysInMonth; d++) {
      daySums.set(d, 0n);
    }

    for (const e of windowedEntries) {
      if (
        e.status === 'active' &&
        e.sync_status !== 'rejected' &&
        e.entry_date.startsWith(selectedMonth)
      ) {
        const d = parseInt(e.entry_date.substring(8, 10), 10);
        const current = daySums.get(d) ?? 0n;
        daySums.set(d, current + BigInt(e.gross_poisha));
      }
    }

    let maxVal = 0n;
    for (const val of daySums.values()) {
      if (val > maxVal) maxVal = val;
    }

    const bars: DailyBar[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const val = daySums.get(d) ?? 0n;
      const pct = maxVal > 0n ? Number((val * 100n) / maxVal) : 0;
      bars.push({
        dayStr: String(d),
        grossPoisha: val,
        heightPct: Math.max(pct, val > 0n ? 4 : 1),
      });
    }

    return bars;
  });
</script>

<div class="owner-dashboard flex flex-col gap-6">
  <CouponHead tab="Owner" title={`Executive Summary — ${ownerName}`} subtitle={lbl.subtitle} />

  <!-- Control row: month selector (outside CouponHead) + month close stamp button -->
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="min-w-[220px]">
      <label
        for="dashboard-month"
        class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
        >{lbl.monthLabel}</label
      >
      <select
        id="dashboard-month"
        aria-label={lbl.monthLabel}
        bind:value={selectedMonth}
        class="w-full sm:w-auto min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
      >
        {#each monthOptions as option (option)}
          <option value={option}>{formatMonthName(option)}</option>
        {/each}
      </select>
    </div>
    <a href="/months/close">
      <Button class="btn-stamp min-h-[44px]">{lbl.monthCloseControls}</Button>
    </a>
  </div>

  {#if unclosedMonths.length > 0}
    <div
      class="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-900 text-xs flex items-center justify-between"
    >
      <div>
        <span class="font-bold">⚠ Unclosed Calendar Months:</span>
        Historical months ({unclosedMonths.map((m) => m.month).join(', ')}) remain unclosed. Lock
        periods to freeze liabilities.
      </div>
      <a href="/months/close"
        ><Button variant="default" class="text-xs py-2 px-3 min-h-[44px]">Close Months</Button></a
      >
    </div>
  {/if}

  {#if varianceAlerts.length > 0}
    <div
      class="p-4 rounded-2xl bg-blue-500/10 border border-blue-500/20 text-blue-900 text-xs flex items-center justify-between"
    >
      <div>
        <span class="font-bold">ℹ Statement Variance Alert:</span>
        {varianceAlerts.length} open statement(s) exhibit variance between internal ledgers and bank statements.
      </div>
      <a href="/reconcile"
        ><Button variant="default" class="text-xs py-2 px-3 min-h-[44px]"
          >Review Reconciliation</Button
        ></a
      >
    </div>
  {/if}

  <!-- Owner KPI grid: Monthly Revenue, Monthly Cost, Cash Flow (owner-dashboard-redesign §1) -->
  <div class="grid grid-cols-1 md:grid-cols-3 gap-5">
    <!-- Card 1 — Monthly Revenue -->
    <Card class="p-6">
      <div class="font-bold text-sm text-[var(--ink)]">{lbl.cardRevenueTitle}</div>
      <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">{lbl.collectionsSub}</div>
      <div class="text-3xl font-bold carbon-nums text-[var(--carbon)]">
        {formatPoishaToBdt(currentAgg.totalGrossPoisha)}
      </div>
      {#if showPrior}
        <div class="text-xs mt-2 flex flex-wrap items-center gap-1.5">
          <span class="font-bold {deltaToneClass(deltas.grossDeltaPoisha)}">
            {deltas.grossDeltaPoisha >= 0n ? '↑ +' : '↓ '}{formatPoishaToBdt(
              deltas.grossDeltaPoisha < 0n ? -deltas.grossDeltaPoisha : deltas.grossDeltaPoisha,
            )}
            ({deltas.grossDeltaPercent})
          </span>
          <span class="text-[var(--muted)]">{fill(lbl.deltaVs, { month: priorMonthName })}</span>
        </div>
      {:else}
        <div class="text-xs mt-2 text-[var(--muted)]">{lbl.noPriorData}</div>
      {/if}
      {#if firstDataMonth === null}
        <div class="text-xs mt-2 text-[var(--muted)]">{lbl.newCenterEmpty}</div>
      {:else if currentAgg.totalEntries === 0}
        <div class="text-xs mt-2 text-[var(--muted)]">
          {fill(lbl.emptyMonth, { month: selectedMonthName })}
        </div>
      {:else}
        <div class="text-xs mt-2 flex flex-wrap items-center gap-2 text-[var(--muted)]">
          <span>{fill(lbl.paymentsCount, { n: String(currentAgg.totalEntries) })}</span>
          {#if currentAgg.pendingEntriesCount > 0}
            <span
              class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-700"
              >{currentAgg.pendingEntriesCount} {syncLabels.pendingOps}</span
            >
          {/if}
        </div>
      {/if}
    </Card>

    <!-- Card 2 — Monthly Cost -->
    <Card class="p-6">
      <div class="font-bold text-sm text-[var(--ink)]">{lbl.cardCostTitle}</div>
      <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">{lbl.collectionsSub}</div>
      <div class="text-3xl font-bold carbon-nums text-[var(--carbon)]">
        {formatPoishaToBdt(currentCost.totalCostPoisha)}
      </div>
      {#if showPrior}
        <div class="text-xs mt-2 flex flex-wrap items-center gap-1.5">
          <span class="font-bold {deltaToneClass(costDeltaPoisha, true)}">
            {costDeltaPoisha >= 0n ? '↑ +' : '↓ '}{formatPoishaToBdt(
              costDeltaPoisha < 0n ? -costDeltaPoisha : costDeltaPoisha,
            )}
            ({costDeltaPercent})
          </span>
          <span class="text-[var(--muted)]">{fill(lbl.deltaVs, { month: priorMonthName })}</span>
        </div>
      {:else}
        <div class="text-xs mt-2 text-[var(--muted)]">{lbl.noPriorData}</div>
      {/if}
      {#if firstDataMonth === null}
        <div class="text-xs mt-2 text-[var(--muted)]">{lbl.newCenterEmpty}</div>
      {:else}
        <div class="card-inner p-3 mt-3 text-xs">
          <div class="font-semibold text-[var(--ink)] mb-1.5">{lbl.includedInCost}</div>
          <div class="flex justify-between gap-2 py-0.5">
            <span class="text-[var(--muted)]">{lbl.partExpenses}</span>
            <span class="carbon-nums">{formatPoishaToBdt(currentCost.expensesCashPoisha)}</span>
          </div>
          <div class="flex justify-between gap-2 py-0.5">
            <span class="text-[var(--muted)]">{lbl.partCommission}</span>
            <span class="carbon-nums">{formatPoishaToBdt(currentCost.commissionPoisha)}</span>
          </div>
          <div class="flex justify-between gap-2 py-0.5">
            <span class="text-[var(--muted)]">{lbl.partMethodCharges}</span>
            <span class="carbon-nums">{formatPoishaToBdt(currentCost.methodChargePoisha)}</span>
          </div>
        </div>
        {#if monthIsEmpty}
          <div class="text-xs mt-2 text-[var(--muted)]">
            {fill(lbl.emptyMonth, { month: selectedMonthName })}
          </div>
        {/if}
      {/if}
    </Card>

    <!-- Card 3 — Cash Flow (selected month, accrued) -->
    <Card class="p-6">
      <div class="flex items-baseline justify-between gap-2">
        <div class="font-bold text-sm text-[var(--ink)]">{lbl.cashFlowTitle}</div>
        <span class="text-xs text-[var(--muted)]">{selectedMonthName}</span>
      </div>
      <div class="mt-3 divide-y divide-black/5 text-sm">
        <div class="flex items-center justify-between gap-2 py-2">
          <span class="text-[var(--muted)]">{lbl.rowRevenue}</span>
          <span class="font-semibold carbon-nums text-[var(--carbon)]"
            >{formatPoishaToBdt(currentAgg.totalGrossPoisha)}</span
          >
        </div>
        <div class="py-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[var(--muted)]">{lbl.rowCost}</span>
            <span class="font-semibold carbon-nums text-[var(--carbon)]"
              >{formatPoishaToBdt(currentCost.totalCostPoisha)}</span
            >
          </div>
          {#if !monthIsEmpty}
            <div class="text-[10px] text-[var(--muted)] mt-1 carbon-nums">
              {lbl.partExpenses}
              {formatPoishaToBdt(currentCost.expensesCashPoisha)} · {lbl.partCommission}
              {formatPoishaToBdt(currentCost.commissionPoisha)} · {lbl.partMethodCharges}
              {formatPoishaToBdt(currentCost.methodChargePoisha)}
            </div>
          {/if}
        </div>
        <div class="flex items-center justify-between gap-2 py-2 pl-3">
          <span class="text-[var(--muted)]">
            {lbl.rowCommission}
            <span class="text-[10px] ml-1">· {lbl.includedInCost}</span>
          </span>
          <span class="carbon-nums text-[var(--carbon)]"
            >{formatPoishaToBdt(currentAgg.totalCommissionPoisha)}</span
          >
        </div>
        <div class="py-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[var(--muted)]">{lbl.rowVat}</span>
            <span class="carbon-nums text-[var(--carbon)]"
              >{formatPoishaToBdt(currentAgg.totalVatPoisha)}</span
            >
          </div>
          {#if !monthIsEmpty}
            <div class="text-[10px] text-[var(--muted)] mt-1">{lbl.vatNote}</div>
          {/if}
        </div>
        <div class="flex items-center justify-between gap-2 pt-3">
          <span class="font-bold text-[var(--ink)]">{lbl.rowNetEarning.toUpperCase()}</span>
          <span
            class="text-lg font-bold carbon-nums {netEarning < 0n
              ? 'text-red-600'
              : 'text-[var(--carbon)]'}">{formatPoishaToBdt(netEarning)}</span
          >
        </div>
      </div>
      {#if monthIsEmpty}
        <div class="text-xs mt-2 text-[var(--muted)]">
          {fill(lbl.emptyMonth, { month: selectedMonthName })}
        </div>
      {:else if showPrior}
        <div class="text-xs mt-2 flex flex-wrap items-center gap-1.5">
          <span class="font-bold {deltaToneClass(deltas.netDeltaPoisha)}">
            {deltas.netDeltaPoisha >= 0n ? '↑ +' : '↓ '}{formatPoishaToBdt(
              deltas.netDeltaPoisha < 0n ? -deltas.netDeltaPoisha : deltas.netDeltaPoisha,
            )}
            ({deltas.netDeltaPercent})
          </span>
          <span class="text-[var(--muted)]">{fill(lbl.deltaVs, { month: priorMonthName })}</span>
        </div>
      {:else}
        <div class="text-xs mt-2 text-[var(--muted)]">{lbl.noPriorData}</div>
      {/if}
    </Card>
  </div>

  <!-- Pending Dues (live current state, not month-scoped) -->
  <Card class="p-6">
    <div class="flex flex-wrap items-start justify-between gap-3 mb-4">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="font-bold text-base text-[var(--ink)]">{lbl.pendingTitle}</h2>
        {#if !duesLoading}
          <span
            class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700"
            >{fill(lbl.duesBadge, { n: String(openDues.length) })}</span
          >
          {#if overdueDuesCount > 0}
            <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-700"
              >{fill(lbl.overdueBadge, { m: String(overdueDuesCount) })}</span
            >
          {/if}
          {#if openDues.length > 0}
            <span
              class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white/60 border border-black/10 text-[var(--ink)] carbon-nums"
              >{pendingLabels.pendingAmount}: {formatPoishaToBdt(pendingAmountPoisha)}</span
            >
          {/if}
        {/if}
      </div>
      <a
        href="/pending"
        class="min-h-[44px] inline-flex items-center text-xs font-semibold text-[var(--accent)] hover:underline"
      >
        {pendingLabels.cardViewAll}
      </a>
    </div>

    {#if duesLoading}
      <div class="p-4 text-center text-xs text-[var(--muted)]">{pendingLabels.loading}</div>
    {:else if openDues.length === 0}
      <div class="p-4 text-center">
        <p class="text-sm font-semibold text-[var(--muted)]">{lbl.emptyPending}</p>
        <p class="text-xs text-[var(--muted)] mt-1">{lbl.emptyPendingSub}</p>
      </div>
    {:else}
      <div class="flex flex-col gap-3">
        {#each visibleDues as due (due.id)}
          <div
            class="bg-[var(--surface)] border border-[var(--pearl-border)] rounded-[18px] p-4 flex flex-col gap-3"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="font-semibold text-[var(--ink)] truncate">
                  {due.student?.name ?? pendingLabels.studentLabel}
                </p>
                <p class="text-xs text-[var(--muted)]">{due.student?.rollNo ?? '#PENDING'}</p>
                <p class="text-xs text-[var(--muted)] mt-1">
                  {due.feeHead?.name ?? ''} · {due.periodMonth}
                  {#if due.isOneTimeHalfMonth}
                    · {pendingLabels.halfType}
                  {/if}
                </p>
              </div>
              <div class="text-right shrink-0">
                <p class="font-bold carbon-nums text-[var(--ink)]">
                  {formatPoishaToBdt(BigInt(due.amountPoisha || '0'))}
                </p>
                <p class="text-[11px] text-[var(--muted)] mt-1" title={pendingLabels.dueDate}>
                  Due {shortDate(due.dueDate)}
                </p>
                <span
                  class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold mt-1 {DUE_STATUS_CHIPS[
                    due.displayState
                  ] ?? 'bg-slate-100 text-slate-700'}"
                >
                  {dueStateLabel(due.displayState)}
                </span>
              </div>
            </div>

            {#if due.latestCommunication}
              <p class="text-[11px] text-[var(--muted)]">
                {pendingLabels.lastContact}: {due.latestCommunication.channel}
              </p>
            {/if}

            <div class="flex flex-wrap items-center gap-2">
              <a
                href={`/entries/new?studentId=${encodeURIComponent(
                  due.studentId,
                )}&feeHeadId=${encodeURIComponent(
                  due.feeHeadId,
                )}&periodMonth=${encodeURIComponent(`${due.periodMonth}-01`)}`}
                class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold bg-[var(--accent-2)] text-white"
              >
                {pendingLabels.takePayment}
              </a>
              <button
                type="button"
                onclick={() => openOutreach(due)}
                class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold border border-black/10 dark:border-white/10 bg-white/50 text-[var(--ink)]"
              >
                {lbl.remind}
              </button>
            </div>
          </div>
        {/each}
        {#if hiddenDuesCount > 0}
          <p class="text-xs text-center text-[var(--muted)]">
            +{hiddenDuesCount} more
          </p>
        {/if}
      </div>
    {/if}
  </Card>

  <!-- Daily Collections Trend re-scoped to the selected month -->
  <Card class="p-6">
    <div class="flex items-center justify-between mb-4">
      <div>
        <h2 class="font-bold text-base text-[var(--ink)]">
          {lbl.trendTitle} ({selectedMonth})
        </h2>
        <p class="text-xs text-[var(--muted)]">
          {lbl.trendSub}{#if selectedMonth === currentMonth}
            ({fill(lbl.trendThrough, { date: longDate(todayStr) })}){/if}
        </p>
      </div>
      <span class="text-xs font-semibold carbon-nums text-[var(--carbon)]">
        {lbl.trendMonthTotal}: {formatPoishaToBdt(currentAgg.totalGrossPoisha)}
      </span>
    </div>

    <div class="h-48 w-full border-b border-black/10 pt-2 pb-1 relative">
      <svg
        viewBox="0 0 1000 160"
        preserveAspectRatio="none"
        class="w-full h-full overflow-visible"
        role="img"
        aria-label="Daily collections trend chart for {selectedMonth}"
      >
        <line
          x1="0"
          y1="40"
          x2="1000"
          y2="40"
          stroke="currentColor"
          stroke-dasharray="4 4"
          class="text-black/5"
        />
        <line
          x1="0"
          y1="80"
          x2="1000"
          y2="80"
          stroke="currentColor"
          stroke-dasharray="4 4"
          class="text-black/5"
        />
        <line
          x1="0"
          y1="120"
          x2="1000"
          y2="120"
          stroke="currentColor"
          stroke-dasharray="4 4"
          class="text-black/5"
        />

        {#each dailyTrendBars as bar, idx (bar.dayStr)}
          {@const barWidth = 1000 / dailyTrendBars.length}
          {@const x = idx * barWidth + 2}
          {@const width = Math.max(2, barWidth - 4)}
          {@const height = (bar.heightPct / 100) * 150}
          {@const y = 160 - height}
          <g class="cursor-pointer group">
            <rect
              {x}
              {y}
              {width}
              {height}
              rx="3"
              class="transition-colors duration-200 {bar.grossPoisha > 0n
                ? 'fill-emerald-500/80 hover:fill-emerald-600'
                : 'fill-slate-200'}"
            />
            <title
              >{fill(lbl.dayLabel, { n: bar.dayStr })}: {formatPoishaToBdt(bar.grossPoisha)}</title
            >
          </g>
        {/each}
      </svg>
    </div>
    <div class="flex justify-between text-[10px] text-[var(--muted)] mt-1 px-1">
      <span>{fill(lbl.dayLabel, { n: '1' })}</span>
      <span>{fill(lbl.dayLabel, { n: '15' })}</span>
      <span>{fill(lbl.dayLabel, { n: String(dailyTrendBars.length) })}</span>
    </div>
  </Card>

  <!-- Payables Due & Settlement Status, windowed to [prev(selected), selected] -->
  <Card class="p-6">
    <div class="flex items-center justify-between mb-4">
      <h2 class="font-bold text-base text-[var(--ink)]">
        {fill(lbl.payablesSub, { prev: priorMonthName, month: selectedMonthName })}
      </h2>
      <a href="/settlements" class="text-xs text-[var(--muted)] hover:underline"
        >{lbl.manageSettlements}</a
      >
    </div>

    {#if settlements.length === 0}
      <div class="p-4 text-center text-xs text-[var(--muted)]">
        {fill(lbl.payablesEmpty, { prev: priorMonthName, month: selectedMonthName })}
      </div>
    {:else}
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead>
            <tr class="border-b border-black/10 text-xs text-[var(--muted)]">
              <th class="py-2">Payable Name</th>
              <th class="py-2">Liability Month</th>
              <th class="py-2">Due Date</th>
              <th class="py-2 text-right">Expected</th>
              <th class="py-2 text-right">Paid</th>
              <th class="py-2 text-center">Status</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-black/5">
            {#each settlements as s (s.id)}
              <tr>
                <td class="py-2.5 font-medium">{s.payableName}</td>
                <td class="py-2.5 text-xs text-[var(--muted)] font-mono"
                  >{s.month.substring(0, 7)}</td
                >
                <td class="py-2.5 text-xs text-[var(--muted)]">
                  {s.dueDate} ({s.formattedDueDay})
                  {#if s.isOverdue}
                    <span
                      class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700"
                      >Overdue</span
                    >
                  {:else if s.isDueSoon}
                    <span
                      class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700"
                      >Due Soon</span
                    >
                  {/if}
                </td>
                <td class="py-2.5 text-right font-bold tabular-nums"
                  >{formatPoishaToBdt(BigInt(s.expectedPoisha || '0'))}</td
                >
                <td class="py-2.5 text-right font-medium tabular-nums text-slate-600"
                  >{formatPoishaToBdt(BigInt(s.paidPoisha || '0'))}</td
                >
                <td class="py-2.5 text-center">
                  <span
                    class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase {SETTLEMENT_BADGE_CLASSES[
                      s.status
                    ] ?? 'bg-slate-500/10 text-slate-700'}"
                  >
                    {s.status}
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </Card>

  <!-- Governance Decisions Bento Grid (PRD §8.5) — unchanged -->
  <Card class="p-6">
    <div class="flex items-center justify-between mb-4">
      <h2 class="font-bold text-base text-[var(--ink)]">Pending Governance Decisions</h2>
      <span class="text-xs text-[var(--muted)]">Owner authorization required</span>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div class="card-inner p-4 flex flex-col justify-between gap-3">
        <div>
          <div class="font-bold text-sm">Overpayment Approvals</div>
          <div class="text-xs text-[var(--muted)] mt-1">
            {#if pendingOverpayments.length > 0}
              <span class="text-purple-700 font-bold"
                >{pendingOverpayments.length} Surplus Approval(s) Pending</span
              >
            {:else}
              No pending overpayment surplus
            {/if}
          </div>
        </div>
        <a href="/settlements">
          <Button
            variant="default"
            class="w-full text-xs py-2 px-3 min-h-[44px]"
            disabled={pendingOverpayments.length === 0}
          >
            Approve Overpayments
          </Button>
        </a>
      </div>

      <div class="card-inner p-4 flex flex-col justify-between gap-3">
        <div>
          <div class="font-bold text-sm">High-Value Stale Reviews</div>
          <div class="text-xs text-[var(--muted)] mt-1">
            {#if highValueStaleCount > 0}
              <span class="text-amber-700 font-bold"
                >{highValueStaleCount} Entries (>৳50k) Pending</span
              >
            {:else}
              No flagged high-value reviews
            {/if}
          </div>
        </div>
        <a href="/admin/stale-reviews">
          <Button
            variant="default"
            class="w-full text-xs py-2 px-3 min-h-[44px]"
            disabled={highValueStaleCount === 0}
          >
            Review Stale Entries
          </Button>
        </a>
      </div>

      <div class="card-inner p-4 flex flex-col justify-between gap-3">
        <div>
          <div class="font-bold text-sm">Month Close Readiness</div>
          <div class="text-xs text-[var(--muted)] mt-1">
            {unclosedMonths.length > 0
              ? `${unclosedMonths.length} historical month(s) open`
              : 'All past months locked'}
          </div>
        </div>
        <a href="/months/close">
          <Button variant="commission" class="w-full text-xs py-2 px-3 min-h-[44px]">
            Check Readiness
          </Button>
        </a>
      </div>
    </div>
  </Card>

  <DueOutreachSheet
    open={outreachOpen}
    due={outreachDue}
    {templates}
    onclose={() => (outreachOpen = false)}
    onlogged={handleOutreachLogged}
  />
</div>
