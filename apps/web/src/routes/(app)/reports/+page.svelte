<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import PayablesSummaryTable from '$lib/ui/PayablesSummaryTable.svelte';
  import {
    db,
    type LocalEntry,
    type LocalExpenseEntry,
    type CachedPayable,
    type CachedPaymentMethod,
    type CachedSettlement,
    type CachedSettlementPayment,
    type CachedStatement,
    type CachedExpenseHead,
    type CachedFeeHead,
    type CachedFeeDue,
    type CachedAppSettings,
  } from '$lib/db';
  import { session } from '$lib/auth/session.svelte';
  import { hasCenterCapability } from '$lib/capabilities';
  import {
    computeMonthlyAggregates,
    computeMonthOverMonthDelta,
    MonthSchema,
  } from '$lib/reports/aggregates';
  import {
    computeRevenueByType,
    computeExpenseByType,
    computeCashFlowSeries,
    computeBankReconSummary,
    type CashFlowMonthRow,
  } from '$lib/reports/phase3';
  import { exportPhase3ReportCsv, type Phase3ReportExportData } from '$lib/reports/export-csv';
  import { exportPhase3ReportXlsx } from '$lib/reports/export-xlsx';
  import { triggerPrintStatement } from '$lib/reports/export-pdf';
  import { resolveFiscalPeriodRange, type ReportPeriodPreset } from '$lib/expenses/calc';
  import { messages } from '$lib/i18n/messages';
  import { formatPoishaToBdt } from '@clt/shared';
  import { liveQuery } from 'dexie';
  import { goto } from '$app/navigation';

  const labels = messages.reports;
  const payablesLabels = messages.payables;

  type TabId = 'revenue' | 'expenses' | 'cashFlow' | 'bankReconciliation' | 'pendingPayments';

  const PRESETS: Array<{ value: ReportPeriodPreset; label: string }> = [
    { value: 'this_month', label: labels.presets.thisMonth },
    { value: 'last_month', label: labels.presets.lastMonth },
    { value: 'last_3_months', label: labels.presets.last3Months },
    { value: 'last_6_months', label: labels.presets.last6Months },
    { value: 'this_year', label: labels.presets.thisYear },
  ];

  const TABS: Array<{ id: TabId; label: string }> = [
    { id: 'revenue', label: labels.tabs.revenue },
    { id: 'expenses', label: labels.tabs.expenses },
    { id: 'cashFlow', label: labels.tabs.cashFlow },
    { id: 'bankReconciliation', label: labels.tabs.bankReconciliation },
    { id: 'pendingPayments', label: labels.tabs.pendingPayments },
  ];

  // Default to current month in Asia/Dhaka timezone (PRD §8.3)
  const currentDhakaMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date()).slice(0, 7);
  const dhakaToday = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

  function getPriorMonthString(monthStr: string): string {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 2, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function getNextMonthString(monthStr: string): string {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(Date.UTC(y ?? 1970, m ?? 1, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function getChipVariant(
    code?: string,
  ): 'default' | 'commission' | 'vat' | 'bkash' | 'visa' | 'mastercard' {
    if (!code) return 'default';
    const lower = code.toLowerCase();
    if (
      lower === 'bkash' ||
      lower === 'visa' ||
      lower === 'mastercard' ||
      lower === 'vat' ||
      lower === 'commission'
    ) {
      return lower;
    }
    return 'default';
  }

  function signedBdt(value: bigint): string {
    if (value > 0n) return `+${formatPoishaToBdt(value)}`;
    return formatPoishaToBdt(value);
  }

  let selectedMonth = $state(currentDhakaMonth());
  let periodPreset = $state<ReportPeriodPreset>('this_month');
  let activeTab = $state<TabId>('revenue');

  let rangeEntries = $state<LocalEntry[]>([]);
  let priorMonthEntries = $state<LocalEntry[]>([]);
  let rangeExpenses = $state<LocalExpenseEntry[]>([]);
  let rangeSettlements = $state<CachedSettlement[]>([]);
  let allSettlements = $state<CachedSettlement[]>([]);
  let rangeSettlementPayments = $state<CachedSettlementPayment[]>([]);
  let rangeStatements = $state<CachedStatement[]>([]);
  let referenceMonthDues = $state<CachedFeeDue[]>([]);
  let payables = $state<CachedPayable[]>([]);
  let paymentMethods = $state<CachedPaymentMethod[]>([]);
  let expenseHeads = $state<CachedExpenseHead[]>([]);
  let feeHeads = $state<CachedFeeHead[]>([]);
  let appSettings = $state<CachedAppSettings | null>(null);

  // Validate and sanitize selected month input (PRD §8.3, Hard Rule 11)
  const validMonth = $derived.by(() => {
    try {
      return MonthSchema.parse(selectedMonth);
    } catch {
      return currentDhakaMonth();
    }
  });

  const periodRange = $derived(
    resolveFiscalPeriodRange(
      periodPreset,
      validMonth,
      appSettings?.fiscal_year_mode === 'bd_fiscal' ? 'bd_fiscal' : 'calendar',
    ),
  );

  // For "Last Month" the period ends before the reference month; the overview
  // stays aligned with the selected period.
  const summaryMonth = $derived(
    periodRange.months.includes(validMonth) ? validMonth : periodRange.toMonth,
  );
  const priorMonth = $derived(getPriorMonthString(summaryMonth));

  // Reports is a center capability: Admin and Owner hold `report.read` (PRD §3, §8.5),
  // and the platform seat is excluded because it has no center (Plan 023 §6.1).
  const isAuthorized = $derived(hasCenterCapability(session.user?.role ?? 'staff', 'report.read'));

  // Static configuration caches (runs while authorized)
  $effect(() => {
    if (!isAuthorized) return;

    const subs = [
      liveQuery(() => db.payables.toArray()).subscribe((rows) => {
        payables = rows;
      }),
      liveQuery(() => db.methods.toArray()).subscribe((rows) => {
        paymentMethods = rows;
      }),
      liveQuery(() => db.expenseHeads.toArray()).subscribe((rows) => {
        expenseHeads = rows;
      }),
      liveQuery(() => db.feeHeads.toArray()).subscribe((rows) => {
        feeHeads = rows;
      }),
      liveQuery(() => db.appSettings.toArray()).subscribe((rows) => {
        appSettings = rows[0] ?? null;
      }),
    ];

    return () => {
      for (const sub of subs) sub.unsubscribe();
    };
  });

  // Reference-month dues for the Pending Payments tab.
  $effect(() => {
    if (!isAuthorized) return;
    const start = `${validMonth}-01`;
    const sub = liveQuery(() => db.feeDues.where('period_month').equals(start).toArray()).subscribe(
      (rows) => {
        referenceMonthDues = rows;
      },
    );
    return () => sub.unsubscribe();
  });

  // Period-scoped reactive queries on Dexie.
  $effect(() => {
    if (!isAuthorized) return;

    const fromDate = `${periodRange.fromMonth}-01`;
    const toDate = `${periodRange.toMonth}-31`;
    const monthStart = `${periodRange.fromMonth}-01`;
    const monthEnd = `${periodRange.toMonth}-01`;
    const startPrior = `${priorMonth}-01`;
    const endPrior = `${priorMonth}-31`;

    const subs = [
      liveQuery(() =>
        db.entries.where('entry_date').between(fromDate, toDate, true, true).toArray(),
      ).subscribe((rows) => {
        rangeEntries = rows;
      }),
      liveQuery(() =>
        db.expenseEntries.where('entry_date').between(fromDate, toDate, true, true).toArray(),
      ).subscribe((rows) => {
        rangeExpenses = rows;
      }),
      liveQuery(() =>
        db.settlements.where('month').between(monthStart, monthEnd, true, true).toArray(),
      ).subscribe((rows) => {
        rangeSettlements = rows;
      }),
      liveQuery(() =>
        db.settlementPayments.where('paid_on').between(fromDate, toDate, true, true).toArray(),
      ).subscribe((rows) => {
        rangeSettlementPayments = rows;
      }),
      // Cash Flow can include a payment for an earlier month's settlement, so it
      // resolves payable kind against the full settlement cache, not the range.
      liveQuery(() => db.settlements.toArray()).subscribe((rows) => {
        allSettlements = rows;
      }),
      liveQuery(() =>
        db.statements.where('month').between(monthStart, monthEnd, true, true).toArray(),
      ).subscribe((rows) => {
        rangeStatements = rows;
      }),
      liveQuery(() =>
        db.entries.where('entry_date').between(startPrior, endPrior, true, true).toArray(),
      ).subscribe((rows) => {
        priorMonthEntries = rows;
      }),
    ];

    return () => {
      for (const sub of subs) sub.unsubscribe();
    };
  });

  const methodsMap = $derived.by(() => {
    const map: Record<string, CachedPaymentMethod> = {};
    for (const method of paymentMethods) map[method.id] = method;
    return map;
  });
  const feeHeadsMap = $derived.by(() => {
    const map: Record<string, CachedFeeHead> = {};
    for (const head of feeHeads) map[head.id] = head;
    return map;
  });
  const expenseHeadsMap = $derived.by(() => {
    const map: Record<string, CachedExpenseHead> = {};
    for (const head of expenseHeads) map[head.id] = head;
    return map;
  });
  const payablesMap = $derived.by(() => {
    const map: Record<string, CachedPayable> = {};
    for (const payable of payables) map[payable.id] = payable;
    return map;
  });

  // Dynamic net label with strict fallback to DDL default 'Net after deductions' (PRD §8.3, §8.6, Table 18)
  const netLabel = $derived(appSettings?.net_label || 'Net after deductions');

  const aggregates = $derived(computeMonthlyAggregates(rangeEntries, summaryMonth, methodsMap));
  const priorAggregates = $derived(
    computeMonthlyAggregates(priorMonthEntries, priorMonth, methodsMap),
  );
  const momDelta = $derived(computeMonthOverMonthDelta(aggregates, priorAggregates));

  const revenueReport = $derived(
    computeRevenueByType(rangeEntries, feeHeadsMap, periodRange.months),
  );
  const expenseReport = $derived(
    computeExpenseByType(rangeExpenses, expenseHeadsMap, rangeEntries, periodRange.months),
  );
  const cashFlow = $derived(
    computeCashFlowSeries(
      rangeEntries,
      rangeExpenses,
      allSettlements,
      rangeSettlementPayments,
      payablesMap,
      methodsMap,
      periodRange.months,
    ),
  );
  const bankRecon = $derived(
    computeBankReconSummary(
      rangeEntries,
      rangeSettlements,
      rangeStatements,
      payables,
      methodsMap,
      periodRange.months,
    ),
  );

  const pendingSummary = $derived.by(() => {
    const today = dhakaToday();
    let pendingCount = 0;
    let overdueCount = 0;
    let paidCount = 0;
    let waivedCount = 0;
    let pendingAmountPoisha = 0n;
    for (const due of referenceMonthDues) {
      if (due.status === 'paid') {
        paidCount += 1;
      } else if (due.status === 'waived') {
        waivedCount += 1;
      } else {
        pendingCount += 1;
        pendingAmountPoisha += BigInt(due.amount_poisha);
        if (due.last_payment_date && today > due.last_payment_date) overdueCount += 1;
      }
    }
    return {
      total: referenceMonthDues.length,
      pendingCount,
      overdueCount,
      paidCount,
      waivedCount,
      pendingAmountPoisha,
    };
  });

  // Active entries for the summary month (table list and monthly figures).
  const activeMonthEntries = $derived(
    rangeEntries.filter(
      (entry) =>
        entry.status === 'active' &&
        entry.sync_status !== 'rejected' &&
        entry.entry_date.startsWith(summaryMonth),
    ),
  );
  const commissionEntryCount = $derived(
    activeMonthEntries.filter((entry) => BigInt(entry.commission_poisha) > 0n).length,
  );

  function handlePrevMonth() {
    selectedMonth = getPriorMonthString(validMonth);
  }

  function handleNextMonth() {
    selectedMonth = getNextMonthString(validMonth);
  }

  function handleDrillDown(methodId?: string) {
    const base = `/ledger?month=${encodeURIComponent(summaryMonth)}&status=active`;
    if (methodId) {
      goto(`${base}&method=${encodeURIComponent(methodId)}`);
    } else {
      goto(base);
    }
  }

  function buildExportData(): Phase3ReportExportData {
    return {
      periodLabel: `${periodRange.fromMonth} to ${periodRange.toMonth}`,
      revenue: revenueReport,
      expenses: expenseReport,
      cashFlow,
      bankRecon,
    };
  }

  function handleCsvExport() {
    exportPhase3ReportCsv(buildExportData());
  }

  function handleXlsxExport() {
    exportPhase3ReportXlsx(buildExportData());
  }

  function monthInflow(row: CashFlowMonthRow, methodId: string): bigint {
    return row.byMethod.find((item) => item.methodId === methodId)?.amountPoisha ?? 0n;
  }

  function totalInflowForMethod(methodId: string): bigint {
    return cashFlow.totals.byMethod.find((item) => item.methodId === methodId)?.amountPoisha ?? 0n;
  }

  // Max daily gross for the trend chart bar scaling (PRD §8.3)
  const maxDailyGross = $derived(
    aggregates.dailyBreakdowns.reduce(
      (max, day) => (day.grossPoisha > max ? day.grossPoisha : max),
      1n,
    ),
  );

  // Generation timestamp for print statement header
  const generationTimestamp = $derived(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date()),
  );
</script>

<div class="reports-page p-6 max-w-6xl mx-auto w-full">
  {#if session.loading}
    <div class="flex items-center justify-center p-12">
      <div
        class="inline-block w-8 h-8 border-4 border-current border-t-transparent rounded-full animate-spin text-[var(--accent)]"
        aria-label="Loading reports..."
      ></div>
    </div>
  {:else if !isAuthorized}
    <div
      class="p-8 text-center bg-amber-500/10 border border-amber-500/20 rounded-2xl max-w-md mx-auto mt-12"
    >
      <span class="text-3xl mb-2 block">🔒</span>
      <h2 class="text-base font-bold text-amber-900 dark:text-amber-200">Access Restricted</h2>
      <p class="text-xs text-amber-700 dark:text-amber-300 mt-1">
        Monthly Reports and Settlement Statements are restricted to Admin and Owner roles. Staff
        access personal metrics from the Staff Dashboard.
      </p>
      <Button variant="default" class="mt-4" onclick={() => goto('/dashboard')}>
        Back to Dashboard
      </Button>
    </div>
  {:else}
    <!-- Printable Statement Header (Visible only in print mode) -->
    <div class="print-only mb-6 pb-4 border-b border-black">
      <div class="flex justify-between items-start">
        <div>
          <h1 class="text-2xl font-bold text-black uppercase tracking-tight">
            {appSettings?.organization_name || 'dp Ledger Track'}
          </h1>
          <p class="text-xs text-black/70">
            {appSettings?.business_address || 'Dhaka, Bangladesh'}
            {#if appSettings?.vat_registration_no}
              &bull; BIN / VAT Reg: {appSettings.vat_registration_no}
            {/if}
          </p>
        </div>
        <div class="text-right">
          <div class="text-lg font-bold text-black">PERIOD FINANCIAL STATEMENT</div>
          <div class="text-xs font-mono text-black/70">
            Period: {periodRange.fromMonth} to {periodRange.toMonth}
          </div>
          <div class="text-xs font-mono text-black/70">
            View: {TABS.find((tab) => tab.id === activeTab)?.label ?? activeTab}
          </div>
          <div class="text-[10px] text-black/50">Printed: {generationTimestamp} (Asia/Dhaka)</div>
        </div>
      </div>
    </div>

    <!-- Coupon head (Hidden in print) -->
    <div class="no-print">
      <CouponHead tab={labels.tab} title={labels.title} subtitle={labels.subtitle} />
    </div>

    <!-- Interactive Toolbar (Hidden in print) -->
    <div class="mb-4 flex flex-col md:flex-row md:items-center justify-end gap-3 no-print">
      <div class="flex items-center flex-wrap gap-2">
        <label for="report-period-preset" class="text-xs text-[var(--muted)]">
          {labels.periodLabel}
        </label>
        <select
          id="report-period-preset"
          bind:value={periodPreset}
          class="min-h-[44px] px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-semibold text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
        >
          {#each PRESETS as preset (preset.value)}
            <option value={preset.value}>{preset.label}</option>
          {/each}
        </select>
        <Button variant="default" onclick={handlePrevMonth} aria-label="Previous month">◀</Button>
        <input
          type="month"
          aria-label={labels.referenceMonth}
          bind:value={selectedMonth}
          class="min-h-[44px] px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-bold text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
        />
        <Button variant="default" onclick={handleNextMonth} aria-label="Next month">▶</Button>
        <span class="text-xs font-mono text-[var(--muted)]">
          {periodRange.fromMonth} → {periodRange.toMonth}
        </span>
      </div>
      <div class="flex items-center flex-wrap gap-2">
        <Button variant="default" onclick={handleCsvExport}>{labels.exportCsv}</Button>
        <Button variant="default" onclick={handleXlsxExport}>{labels.exportXlsx}</Button>
        <Button class="btn-stamp min-h-[44px]" onclick={triggerPrintStatement}>
          {labels.print}
        </Button>
      </div>
    </div>

    <!-- Tab bar (Hidden in print) -->
    <div class="mb-6 no-print flex flex-wrap gap-2">
      {#each TABS as item (item.id)}
        <button
          type="button"
          aria-pressed={activeTab === item.id}
          onclick={() => (activeTab = item.id)}
          class="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border transition-colors {activeTab ===
          item.id
            ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
            : 'border-black/10 dark:border-white/10 text-[var(--ink)] hover:bg-black/5 dark:hover:bg-white/5'}"
        >
          {item.label}
        </button>
      {/each}
    </div>

    <!-- Unsynced Pending Transactions Notice -->
    {#if aggregates.pendingEntriesCount > 0}
      <div
        class="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-between no-print"
      >
        <div class="flex items-center gap-2">
          <span class="text-sm">⏳</span>
          <span class="text-xs font-semibold text-amber-800 dark:text-amber-300">
            Includes {aggregates.pendingEntriesCount} unsynced pending {aggregates.pendingEntriesCount ===
            1
              ? 'transaction'
              : 'transactions'}.
          </span>
        </div>
        <span class="text-[10px] text-amber-700/80 dark:text-amber-400/80"
          >Totals include local offline entries</span
        >
      </div>
    {/if}

    {#if activeTab === 'revenue'}
      <!-- Summary Cards with MoM Deltas & Drill-Down (PRD §8.3) -->
      <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <button
          type="button"
          onclick={() => handleDrillDown()}
          class="text-left w-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
        >
          <Card class="p-5 hover:border-[var(--accent)] transition-colors h-full">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">Total Collected (Gross)</div>
            <div class="text-xl font-bold carbon-nums text-[var(--carbon)]">
              {formatPoishaToBdt(aggregates.totalGrossPoisha)}
            </div>
            <div
              class="flex items-center justify-between mt-2 pt-2 border-t border-black/5 dark:border-white/5"
            >
              <span class="text-[10px] text-[var(--muted)]">{aggregates.totalEntries} txns ↗</span>
              {#if momDelta.grossDeltaPercent !== null}
                <span
                  class="text-[10px] font-bold tabular-nums {momDelta.grossDeltaPercent >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'}"
                >
                  {momDelta.grossDeltaPercent >= 0 ? '↑' : '↓'}
                  {Math.abs(momDelta.grossDeltaPercent)}% MoM
                </span>
              {/if}
            </div>
          </Card>
        </button>

        <button
          type="button"
          onclick={() => handleDrillDown()}
          class="text-left w-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
        >
          <Card class="p-5 hover:border-[var(--accent)] transition-colors h-full">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">Total Units / Qty</div>
            <div class="text-xl font-bold carbon-nums text-[var(--ink)]">
              {aggregates.totalSubQty}
            </div>
            <div
              class="flex items-center justify-between mt-2 pt-2 border-t border-black/5 dark:border-white/5"
            >
              <span class="text-[10px] text-[var(--muted)]">Sum of sub_qty units ↗</span>
              <span class="text-[10px] font-mono text-[var(--muted)]">
                Avg
                {aggregates.totalEntries > 0
                  ? (aggregates.totalSubQty / aggregates.totalEntries).toFixed(1)
                  : 0}
                / txn
              </span>
            </div>
          </Card>
        </button>

        <button
          type="button"
          onclick={() => handleDrillDown()}
          class="text-left w-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
        >
          <Card class="p-5 hover:border-[var(--accent)] transition-colors h-full">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">Commission Earned</div>
            <div class="text-xl font-bold carbon-nums text-[var(--carbon)]">
              {formatPoishaToBdt(aggregates.totalCommissionPoisha)}
            </div>
            <div
              class="flex items-center justify-between mt-2 pt-2 border-t border-black/5 dark:border-white/5"
            >
              <span class="text-[10px] text-[var(--muted)]">From rate profile ↗</span>
              {#if momDelta.commissionDeltaPercent !== null}
                <span
                  class="text-[10px] font-bold tabular-nums {momDelta.commissionDeltaPercent >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'}"
                >
                  {momDelta.commissionDeltaPercent >= 0 ? '↑' : '↓'}
                  {Math.abs(momDelta.commissionDeltaPercent)}% MoM
                </span>
              {/if}
            </div>
          </Card>
        </button>

        <button
          type="button"
          onclick={() => handleDrillDown()}
          class="text-left w-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
        >
          <Card class="p-5 hover:border-[var(--accent)] transition-colors h-full">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">{netLabel}</div>
            <div class="text-xl font-bold carbon-nums text-[var(--carbon)]">
              {formatPoishaToBdt(aggregates.totalNetPoisha)}
            </div>
            <div
              class="flex items-center justify-between mt-2 pt-2 border-t border-black/5 dark:border-white/5"
            >
              <span class="text-[10px] text-[var(--muted)]">Net revenue ↗</span>
              {#if momDelta.netDeltaPercent !== null}
                <span
                  class="text-[10px] font-bold tabular-nums {momDelta.netDeltaPercent >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'}"
                >
                  {momDelta.netDeltaPercent >= 0 ? '↑' : '↓'}
                  {Math.abs(momDelta.netDeltaPercent)}% MoM
                </span>
              {/if}
            </div>
          </Card>
        </button>
      </div>

      <!-- Daily Trend Visual Chart (PRD §8.3) -->
      {#if aggregates.dailyBreakdowns.length > 0}
        <div class="mb-6 no-print">
          <Card class="p-6">
            <div
              class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
            >
              <div>
                <h2 class="text-base font-bold text-[var(--ink)]">Daily Collections Trend</h2>
                <p class="text-xs text-[var(--muted)]">
                  Daily gross collections across {summaryMonth}.
                </p>
              </div>
              <span class="text-xs text-[var(--muted)]"
                >{aggregates.dailyBreakdowns.length} active days</span
              >
            </div>

            <div class="h-28 flex items-end gap-1.5 pt-4 overflow-x-auto">
              {#each aggregates.dailyBreakdowns as day (day.date)}
                {@const heightPercent = Number((day.grossPoisha * 100n) / maxDailyGross)}
                <div class="flex-1 min-w-[20px] flex flex-col items-center gap-1 group relative">
                  <div
                    class="absolute bottom-full mb-1 hidden group-hover:block z-10 p-2 rounded bg-black/90 text-white text-[10px] whitespace-nowrap shadow-lg"
                  >
                    <div class="font-bold">{day.date}</div>
                    <div>Gross: {formatPoishaToBdt(day.grossPoisha)}</div>
                    <div>Net: {formatPoishaToBdt(day.netPoisha)}</div>
                    <div>Txns: {day.entryCount}</div>
                  </div>
                  <div
                    style="height: {Math.max(heightPercent, 4)}%"
                    class="w-full rounded-t bg-[var(--accent)]/70 group-hover:bg-[var(--accent)] transition-all"
                  ></div>
                  <span class="text-[9px] font-mono text-[var(--muted)]">{day.date.slice(8)}</span>
                </div>
              {/each}
            </div>
          </Card>
        </div>
      {/if}

      <!-- Payables Summary Table with Canonical Payables & 5-State Badges -->
      <div class="mb-6">
        <PayablesSummaryTable
          selectedMonth={summaryMonth}
          {payables}
          {methodsMap}
          settlements={rangeSettlements}
          monthlyVatPoisha={aggregates.totalVatPoisha}
          monthlyVatEntryCount={aggregates.vatEntriesCount}
          monthlyCommissionPoisha={aggregates.totalCommissionPoisha}
          monthlyCommissionEntryCount={commissionEntryCount}
          methodCharges={aggregates.methodCharges}
          ondrilldown={handleDrillDown}
        />
      </div>

      <!-- Revenue by Fee Head Breakdown (Plan 026 §5) -->
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">{labels.feeHeadBreakdown}</h2>
              <p class="text-xs text-[var(--muted)]">
                {periodRange.fromMonth} to {periodRange.toMonth}
              </p>
            </div>
            <span class="text-xs text-[var(--muted)]"
              >{revenueReport.totals.count} active entries</span
            >
          </div>

          {#if revenueReport.rows.length === 0}
            <div class="p-8 text-center text-sm text-[var(--muted)]">{labels.noData}</div>
          {:else}
            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs">
                <thead>
                  <tr
                    class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
                  >
                    <th class="pb-2">Fee Head</th>
                    <th class="pb-2 text-center">Txns</th>
                    <th class="pb-2 text-right">Gross</th>
                    <th class="pb-2 text-right">VAT</th>
                    <th class="pb-2 text-right">Commission</th>
                    <th class="pb-2 text-right">Business Charge</th>
                    <th class="pb-2 text-right">Customer Charge</th>
                    <th class="pb-2 text-right">Net</th>
                    <th class="pb-2 text-center">Overrides</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                  {#each revenueReport.rows as item (item.key)}
                    <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                      <td class="py-2">
                        <span class="font-semibold text-[var(--ink)]">{item.name}</span>
                        <span class="ml-1.5 font-mono text-[10px] text-[var(--muted)]"
                          >{item.code}</span
                        >
                      </td>
                      <td class="py-2 text-center tabular-nums">{item.count}</td>
                      <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                        {formatPoishaToBdt(item.grossPoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                        {formatPoishaToBdt(item.vatPoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                        {formatPoishaToBdt(item.commissionPoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                        {formatPoishaToBdt(item.businessChargePoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-blue-600 dark:text-blue-400">
                        {formatPoishaToBdt(item.customerChargePoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums font-bold text-[var(--accent)]">
                        {formatPoishaToBdt(item.netPoisha)}
                      </td>
                      <td class="py-2 text-center tabular-nums">{item.overrideCount}</td>
                    </tr>
                  {/each}
                </tbody>
                <tfoot
                  class="border-t-2 border-black/10 dark:border-white/10 font-bold text-[var(--ink)] font-mono"
                >
                  <tr>
                    <td class="py-2 uppercase">TOTALS</td>
                    <td class="py-2 text-center tabular-nums">{revenueReport.totals.count}</td>
                    <td class="py-2 text-right tabular-nums">
                      {formatPoishaToBdt(revenueReport.totals.grossPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                      {formatPoishaToBdt(revenueReport.totals.vatPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                      {formatPoishaToBdt(revenueReport.totals.commissionPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                      {formatPoishaToBdt(revenueReport.totals.businessChargePoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-blue-600 dark:text-blue-400">
                      {formatPoishaToBdt(revenueReport.totals.customerChargePoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--accent)]">
                      {formatPoishaToBdt(revenueReport.totals.netPoisha)}
                    </td>
                    <td class="py-2 text-center tabular-nums">
                      {revenueReport.totals.overrideCount}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          {/if}
        </Card>
      </div>

      <!-- Payment Method Volumes & Charges Breakdown (PRD §8.3) -->
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">
                Payment Method Volumes &amp; Merchant Charges
              </h2>
              <p class="text-xs text-[var(--muted)]">
                Turnover and deductions partitioned by provider.
              </p>
            </div>
            <span class="text-xs text-[var(--muted)]">Month: {summaryMonth}</span>
          </div>

          {#if aggregates.methodCharges.length === 0}
            <div class="p-8 text-center text-sm text-[var(--muted)]">
              No transactions recorded for {summaryMonth}.
            </div>
          {:else}
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              {#each aggregates.methodCharges as mc (mc.methodId)}
                {@const method = methodsMap[mc.methodId]}
                <button
                  type="button"
                  onclick={() => handleDrillDown(mc.methodId)}
                  class="text-left w-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
                >
                  <div
                    class="p-4 rounded-xl border border-black/5 dark:border-white/5 bg-white/40 dark:bg-black/20 hover:border-[var(--accent)] transition-colors h-full"
                  >
                    <div class="flex items-center justify-between mb-3">
                      <div class="font-bold text-sm text-[var(--ink)] flex items-center gap-2">
                        <Chip variant={getChipVariant(method?.code)}>
                          {method?.code ?? mc.methodCode}
                        </Chip>
                        <span>{method?.name ?? mc.methodId}</span>
                      </div>
                      <span class="text-xs text-[var(--muted)] tabular-nums"
                        >{mc.entryCount} txns</span
                      >
                    </div>

                    <div class="space-y-1.5 text-xs">
                      <div class="flex justify-between">
                        <span class="text-[var(--muted)]">Turnover Volume:</span>
                        <span class="font-bold tabular-nums text-[var(--ink)]">
                          {formatPoishaToBdt(mc.totalGrossPoisha)}
                        </span>
                      </div>
                      <div class="flex justify-between">
                        <span class="text-[var(--muted)]">Business Fee Borne:</span>
                        <span class="font-bold tabular-nums text-red-600 dark:text-red-400">
                          {formatPoishaToBdt(mc.totalBusinessChargePoisha)}
                        </span>
                      </div>
                      {#if mc.totalCustomerChargePoisha > 0n}
                        <div
                          class="flex justify-between text-[11px] text-blue-600 dark:text-blue-400"
                        >
                          <span>Customer Paid:</span>
                          <span class="tabular-nums font-semibold">
                            {formatPoishaToBdt(mc.totalCustomerChargePoisha)}
                          </span>
                        </div>
                      {/if}
                    </div>
                  </div>
                </button>
              {/each}
            </div>
          {/if}
        </Card>
      </div>

      <!-- Customer-Borne Provider Fees Informational Section (PRD §8.3) -->
      {#if aggregates.totalCustomerChargesPoisha > 0n}
        <div class="mb-6">
          <Card class="p-5 border-blue-500/20 bg-blue-500/5">
            <div class="flex items-start gap-3">
              <span class="text-lg">ℹ️</span>
              <div>
                <div class="text-sm font-bold text-blue-900 dark:text-blue-300">
                  Customer-Paid Provider Fees: {formatPoishaToBdt(
                    aggregates.totalCustomerChargesPoisha,
                  )}
                </div>
                <p class="text-xs text-blue-700/80 dark:text-blue-400/80 mt-1">
                  These provider charges were borne directly by customers at the point of sale. They
                  create zero merchant payable liability and are excluded from business settlement
                  balances.
                </p>
              </div>
            </div>
          </Card>
        </div>
      {/if}

      <!-- Daily Cash Reconciliation Breakdown Table (PRD §8.3) -->
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">
                Daily Cash Reconciliation Breakdown
              </h2>
              <p class="text-xs text-[var(--muted)]">
                Daily component totals for cash drawer reconciliation.
              </p>
            </div>
            <span class="text-xs text-[var(--muted)] font-mono">{summaryMonth}</span>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr
                  class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
                >
                  <th class="pb-2">Date</th>
                  <th class="pb-2 text-center">Txns</th>
                  <th class="pb-2 text-center">Units</th>
                  <th class="pb-2 text-right">Gross</th>
                  <th class="pb-2 text-right">VAT</th>
                  <th class="pb-2 text-right">Commission</th>
                  <th class="pb-2 text-right">Business Fee</th>
                  <th class="pb-2 text-right">Net</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                {#each aggregates.dailyBreakdowns as day (day.date)}
                  <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <td class="py-2 font-bold text-[var(--ink)]">{day.date}</td>
                    <td class="py-2 text-center tabular-nums">{day.entryCount}</td>
                    <td class="py-2 text-center tabular-nums">{day.subQty}</td>
                    <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                      {formatPoishaToBdt(day.grossPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                      {formatPoishaToBdt(day.vatPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                      {formatPoishaToBdt(day.commissionPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                      {formatPoishaToBdt(day.businessChargePoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums font-bold text-[var(--accent)]">
                      {formatPoishaToBdt(day.netPoisha)}
                    </td>
                  </tr>
                {/each}
              </tbody>
              <tfoot
                class="border-t-2 border-black/10 dark:border-white/10 font-bold text-[var(--ink)] font-mono"
              >
                <tr>
                  <td class="py-2 uppercase">TOTALS</td>
                  <td class="py-2 text-center tabular-nums">{aggregates.totalEntries}</td>
                  <td class="py-2 text-center tabular-nums">{aggregates.totalSubQty}</td>
                  <td class="py-2 text-right tabular-nums"
                    >{formatPoishaToBdt(aggregates.totalGrossPoisha)}</td
                  >
                  <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                    {formatPoishaToBdt(aggregates.totalVatPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                    {formatPoishaToBdt(aggregates.totalCommissionPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                    {formatPoishaToBdt(aggregates.totalBusinessChargesPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-[var(--accent)]">
                    {formatPoishaToBdt(aggregates.totalNetPoisha)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      </div>

      <!-- Detailed Monthly Entry List with Fixed Totals Row (PRD §8.3, §16.3 #2) -->
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">Detailed Monthly Transactions</h2>
              <p class="text-xs text-[var(--muted)]">
                Full entry ledger asserting exact parity with summary cards.
              </p>
            </div>
            <span class="text-xs text-[var(--muted)]">{activeMonthEntries.length} entries</span>
          </div>

          <div class="overflow-x-auto max-h-[500px]">
            <table class="w-full text-left text-xs">
              <thead
                class="sticky top-0 bg-white dark:bg-[var(--pearl-c)] z-10 border-b border-black/10 dark:border-white/10"
              >
                <tr class="text-[var(--muted)] uppercase tracking-wider">
                  <th class="py-2">Entry #</th>
                  <th class="py-2">Date</th>
                  <th class="py-2">Customer</th>
                  <th class="py-2 text-center">Qty</th>
                  <th class="py-2">Method</th>
                  <th class="py-2 text-right">Gross</th>
                  <th class="py-2 text-right">VAT</th>
                  <th class="py-2 text-right">Commission</th>
                  <th class="py-2 text-right">Fee</th>
                  <th class="py-2 text-right">Net</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                {#each activeMonthEntries as entry (entry.id)}
                  {@const method = methodsMap[entry.method_id]}
                  <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <td class="py-2 font-bold text-[var(--ink)]"
                      >{entry.entry_number ?? entry.local_id}</td
                    >
                    <td class="py-2 text-[var(--muted)]">{entry.entry_date}</td>
                    <td class="py-2 font-sans font-medium text-[var(--ink)]">
                      {entry.customer_name}
                    </td>
                    <td class="py-2 text-center tabular-nums">{entry.sub_qty}</td>
                    <td class="py-2 font-sans">
                      <Chip variant={getChipVariant(method?.code)}>
                        {method?.code ?? entry.method_id}
                      </Chip>
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                      {formatPoishaToBdt(BigInt(entry.gross_poisha))}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                      {formatPoishaToBdt(BigInt(entry.vat_poisha))}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                      {formatPoishaToBdt(BigInt(entry.commission_poisha))}
                    </td>
                    <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                      {formatPoishaToBdt(BigInt(entry.business_charge_poisha))}
                    </td>
                    <td class="py-2 text-right tabular-nums font-bold text-[var(--accent)]">
                      {formatPoishaToBdt(BigInt(entry.net_poisha))}
                    </td>
                  </tr>
                {/each}
              </tbody>
              <tfoot
                class="sticky bottom-0 bg-white dark:bg-[var(--pearl-c)] border-t-2 border-black/20 dark:border-white/20 font-mono font-bold text-[var(--ink)]"
              >
                <tr>
                  <td class="py-3 uppercase">TOTALS</td>
                  <td class="py-3"></td>
                  <td class="py-3"></td>
                  <td class="py-3 text-center tabular-nums">{aggregates.totalSubQty}</td>
                  <td class="py-3"></td>
                  <td class="py-3 text-right tabular-nums"
                    >{formatPoishaToBdt(aggregates.totalGrossPoisha)}</td
                  >
                  <td class="py-3 text-right tabular-nums text-[var(--c-vat)]">
                    {formatPoishaToBdt(aggregates.totalVatPoisha)}
                  </td>
                  <td class="py-3 text-right tabular-nums text-[var(--c-commission)]">
                    {formatPoishaToBdt(aggregates.totalCommissionPoisha)}
                  </td>
                  <td class="py-3 text-right tabular-nums text-red-600 dark:text-red-400">
                    {formatPoishaToBdt(aggregates.totalBusinessChargesPoisha)}
                  </td>
                  <td class="py-3 text-right tabular-nums text-[var(--accent)]">
                    {formatPoishaToBdt(aggregates.totalNetPoisha)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      </div>
    {:else if activeTab === 'expenses'}
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">{labels.expenseHeadBreakdown}</h2>
              <p class="text-xs text-[var(--muted)]">
                {periodRange.fromMonth} to {periodRange.toMonth}
              </p>
            </div>
            <span class="text-xs text-[var(--muted)]">{expenseReport.totals.count} expenses</span>
          </div>

          {#if expenseReport.rows.length === 0}
            <div class="p-8 text-center text-sm text-[var(--muted)]">{labels.noData}</div>
          {:else}
            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs">
                <thead>
                  <tr
                    class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
                  >
                    <th class="pb-2">Expense Head</th>
                    <th class="pb-2 text-center">Count</th>
                    <th class="pb-2 text-right">Amount</th>
                    <th class="pb-2 text-right">VAT Memo</th>
                    <th class="pb-2 text-right">Method Charge</th>
                    <th class="pb-2 text-right">Total Outflow</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                  {#each expenseReport.rows as item (item.expenseHeadId)}
                    <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                      <td class="py-2">
                        <span class="font-semibold text-[var(--ink)]">{item.name}</span>
                        <span class="ml-1.5 font-mono text-[10px] text-[var(--muted)]"
                          >{item.code}</span
                        >
                      </td>
                      <td class="py-2 text-center tabular-nums">{item.count}</td>
                      <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                        {formatPoishaToBdt(item.amountPoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                        {formatPoishaToBdt(item.vatPoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums text-[var(--muted)]">
                        {formatPoishaToBdt(item.chargePoisha)}
                      </td>
                      <td class="py-2 text-right tabular-nums font-bold text-[var(--ink)]">
                        {formatPoishaToBdt(item.totalOutflowPoisha)}
                      </td>
                    </tr>
                  {/each}
                </tbody>
                <tfoot
                  class="border-t-2 border-black/10 dark:border-white/10 font-bold text-[var(--ink)] font-mono"
                >
                  <tr>
                    <td class="py-2 uppercase">TOTALS</td>
                    <td class="py-2 text-center tabular-nums">{expenseReport.totals.count}</td>
                    <td class="py-2 text-right tabular-nums">
                      {formatPoishaToBdt(expenseReport.totals.amountPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                      {formatPoishaToBdt(expenseReport.totals.vatPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums">
                      {formatPoishaToBdt(expenseReport.totals.chargePoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                      {formatPoishaToBdt(expenseReport.totals.totalOutflowPoisha)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          {/if}
        </Card>
      </div>

      <div class="mb-6">
        <Card class="p-6">
          <div class="pb-3 border-b border-black/10 dark:border-white/10 mb-4">
            <h2 class="text-base font-bold text-[var(--ink)]">{labels.statutoryDeductions}</h2>
            <p class="text-xs text-[var(--muted)]">
              Accrued on active fee entries from {periodRange.fromMonth} to {periodRange.toMonth}.
            </p>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div
              class="p-4 rounded-xl border border-black/5 dark:border-white/5 bg-white/40 dark:bg-black/20"
            >
              <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">
                {labels.commissionAccrued}
              </div>
              <div class="text-xl font-bold carbon-nums text-[var(--c-commission)]">
                {formatPoishaToBdt(expenseReport.deductions.commissionAccruedPoisha)}
              </div>
              <div class="mt-1"><Chip variant="commission">{payablesLabels.commission}</Chip></div>
            </div>
            <div
              class="p-4 rounded-xl border border-black/5 dark:border-white/5 bg-white/40 dark:bg-black/20"
            >
              <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">{labels.vatAccrued}</div>
              <div class="text-xl font-bold carbon-nums text-[var(--c-vat)]">
                {formatPoishaToBdt(expenseReport.deductions.vatAccruedPoisha)}
              </div>
              <div class="mt-1"><Chip variant="vat">{payablesLabels.vat}</Chip></div>
            </div>
            <div
              class="p-4 rounded-xl border border-black/5 dark:border-white/5 bg-white/40 dark:bg-black/20"
            >
              <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">
                {labels.methodChargesAccrued}
              </div>
              <div class="text-xl font-bold carbon-nums text-red-600 dark:text-red-400">
                {formatPoishaToBdt(expenseReport.deductions.businessChargeAccruedPoisha)}
              </div>
              <div class="mt-1"><Chip variant="default">{payablesLabels.methodCharge}</Chip></div>
            </div>
          </div>
        </Card>
      </div>
    {:else if activeTab === 'cashFlow'}
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">{labels.cashFlowSeries}</h2>
              <p class="text-xs text-[var(--muted)]">
                {periodRange.fromMonth} to {periodRange.toMonth}
              </p>
            </div>
            <span class="text-xs text-[var(--muted)]">{cashFlow.months.length} months</span>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr
                  class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
                >
                  <th class="pb-2">Month</th>
                  {#each cashFlow.totals.byMethod as method (method.methodId)}
                    <th class="pb-2 text-right">{method.methodName}</th>
                  {/each}
                  <th class="pb-2 text-right">Total Inflow</th>
                  <th class="pb-2 text-right">{labels.expenseOutflow}</th>
                  <th class="pb-2 text-right">{labels.vatPaid}</th>
                  <th class="pb-2 text-right">{labels.methodChargesPaid}</th>
                  <th class="pb-2 text-right">{labels.commissionPaid}</th>
                  <th class="pb-2 text-right">Total Outflow</th>
                  <th class="pb-2 text-right">{labels.netCashFlow}</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                {#each cashFlow.months as row (row.month)}
                  <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <td class="py-2 font-bold text-[var(--ink)]">{row.month}</td>
                    {#each cashFlow.totals.byMethod as method (method.methodId)}
                      <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                        {formatPoishaToBdt(monthInflow(row, method.methodId))}
                      </td>
                    {/each}
                    <td class="py-2 text-right tabular-nums font-semibold text-[var(--ink)]">
                      {formatPoishaToBdt(row.totalInflowPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                      {formatPoishaToBdt(row.expenseOutflowPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                      {formatPoishaToBdt(row.vatPaidPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--muted)]">
                      {formatPoishaToBdt(row.methodChargePaidPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                      {formatPoishaToBdt(row.commissionPaidPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                      {formatPoishaToBdt(row.totalOutflowPoisha)}
                    </td>
                    <td
                      class="py-2 text-right tabular-nums font-bold {row.netCashFlowPoisha >= 0n
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'}"
                    >
                      {signedBdt(row.netCashFlowPoisha)}
                    </td>
                  </tr>
                {/each}
              </tbody>
              <tfoot
                class="border-t-2 border-black/10 dark:border-white/10 font-bold text-[var(--ink)] font-mono"
              >
                <tr>
                  <td class="py-2 uppercase">TOTALS</td>
                  {#each cashFlow.totals.byMethod as method (method.methodId)}
                    <td class="py-2 text-right tabular-nums">
                      {formatPoishaToBdt(totalInflowForMethod(method.methodId))}
                    </td>
                  {/each}
                  <td class="py-2 text-right tabular-nums">
                    {formatPoishaToBdt(cashFlow.totals.totalInflowPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                    {formatPoishaToBdt(cashFlow.totals.expenseOutflowPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-[var(--c-vat)]">
                    {formatPoishaToBdt(cashFlow.totals.vatPaidPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums">
                    {formatPoishaToBdt(cashFlow.totals.methodChargePaidPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-[var(--c-commission)]">
                    {formatPoishaToBdt(cashFlow.totals.commissionPaidPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums">
                    {formatPoishaToBdt(cashFlow.totals.totalOutflowPoisha)}
                  </td>
                  <td
                    class="py-2 text-right tabular-nums {cashFlow.totals.netCashFlowPoisha >= 0n
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'}"
                  >
                    {signedBdt(cashFlow.totals.netCashFlowPoisha)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <p class="text-[11px] text-[var(--muted)] mt-4">{labels.openingCashNote}</p>
        </Card>
      </div>
    {:else if activeTab === 'bankReconciliation'}
      <div class="mb-6">
        <Card class="p-6">
          <div
            class="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10 mb-4"
          >
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">{labels.bankReconTitle}</h2>
              <p class="text-xs text-[var(--muted)]">
                {periodRange.fromMonth} to {periodRange.toMonth}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <a href="/reconcile">
                <Button variant="default" class="text-xs py-1 px-3">
                  {labels.linkReconcile}
                </Button>
              </a>
              <a href="/settlements">
                <Button variant="default" class="text-xs py-1 px-3">
                  {labels.linkSettlements}
                </Button>
              </a>
            </div>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr
                  class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
                >
                  <th class="pb-2">Method</th>
                  <th class="pb-2 text-right">Collected</th>
                  <th class="pb-2 text-right">Method Charges</th>
                  <th class="pb-2 text-right">Expected Net Deposit</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-black/5 dark:divide-white/5 carbon-nums">
                {#each bankRecon.byMethod as row (row.methodId)}
                  <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <td class="py-2">
                      <div class="flex items-center gap-2">
                        <Chip variant={getChipVariant(row.methodCode)}>
                          {row.methodCode}
                        </Chip>
                        <span class="font-semibold text-[var(--ink)]">{row.methodName}</span>
                      </div>
                    </td>
                    <td class="py-2 text-right tabular-nums text-[var(--ink)]">
                      {formatPoishaToBdt(row.collectedPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                      {formatPoishaToBdt(row.methodChargesPoisha)}
                    </td>
                    <td class="py-2 text-right tabular-nums font-bold text-[var(--accent)]">
                      {formatPoishaToBdt(row.expectedNetDepositPoisha)}
                    </td>
                  </tr>
                {/each}
              </tbody>
              <tfoot
                class="border-t-2 border-black/10 dark:border-white/10 font-bold text-[var(--ink)] font-mono"
              >
                <tr>
                  <td class="py-2 uppercase">TOTALS</td>
                  <td class="py-2 text-right tabular-nums">
                    {formatPoishaToBdt(bankRecon.totals.collectedPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                    {formatPoishaToBdt(bankRecon.totals.methodChargesPoisha)}
                  </td>
                  <td class="py-2 text-right tabular-nums text-[var(--accent)]">
                    {formatPoishaToBdt(bankRecon.totals.expectedNetDepositPoisha)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <Card class="p-5">
          <h3 class="text-sm font-bold text-[var(--ink)] mb-1">{labels.statementStatus}</h3>
          <p class="text-[11px] text-[var(--muted)] mb-3">
            Mode A (manual total) and Mode B (file lines) statement reconciliation status.
          </p>
          <div class="space-y-1.5 text-xs">
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">{labels.openStatements}</span>
              <span class="font-bold tabular-nums text-amber-700 dark:text-amber-300">
                {bankRecon.statements.open}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">{labels.reconciledStatements}</span>
              <span class="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {bankRecon.statements.reconciled}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Superseded</span>
              <span class="font-bold tabular-nums text-[var(--muted)]">
                {bankRecon.statements.superseded}
              </span>
            </div>
            <div class="flex justify-between border-t border-black/5 dark:border-white/5 pt-1.5">
              <span class="font-semibold text-[var(--ink)]">Total</span>
              <span class="font-bold tabular-nums text-[var(--ink)]">
                {bankRecon.statements.total}
              </span>
            </div>
          </div>
        </Card>

        <Card class="p-5">
          <h3 class="text-sm font-bold text-[var(--ink)] mb-1">{labels.settlementStatus}</h3>
          <p class="text-[11px] text-[var(--muted)] mb-3">
            VAT, method charges and BRAC Kumon commission settlement states.
          </p>
          <div class="space-y-1.5 text-xs">
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Due</span>
              <span class="font-bold tabular-nums text-amber-700 dark:text-amber-300">
                {bankRecon.settlements.due}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Partly Paid</span>
              <span class="font-bold tabular-nums text-blue-700 dark:text-blue-300">
                {bankRecon.settlements.partly_paid}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Paid</span>
              <span class="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {bankRecon.settlements.paid}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Overpaid</span>
              <span class="font-bold tabular-nums text-purple-600 dark:text-purple-400">
                {bankRecon.settlements.overpaid}
              </span>
            </div>
            <div class="flex justify-between">
              <span class="text-[var(--muted)]">Not Applicable</span>
              <span class="font-bold tabular-nums text-[var(--muted)]">
                {bankRecon.settlements.not_applicable}
              </span>
            </div>
            <div class="flex justify-between border-t border-black/5 dark:border-white/5 pt-1.5">
              <span class="font-semibold text-[var(--ink)]">Total</span>
              <span class="font-bold tabular-nums text-[var(--ink)]">
                {bankRecon.settlements.total}
              </span>
            </div>
          </div>
        </Card>
      </div>
    {:else if activeTab === 'pendingPayments'}
      <div class="mb-6">
        <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <Card class="p-5">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">
              {labels.pendingCount}
            </div>
            <div class="text-xl font-bold carbon-nums text-amber-700 dark:text-amber-300">
              {pendingSummary.pendingCount}
            </div>
            <div class="text-[10px] text-[var(--muted)] mt-1">{validMonth}</div>
          </Card>
          <Card class="p-5">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">
              {labels.overdueCount}
            </div>
            <div class="text-xl font-bold carbon-nums text-red-600 dark:text-red-400">
              {pendingSummary.overdueCount}
            </div>
            <div class="text-[10px] text-[var(--muted)] mt-1">Past the last payment date</div>
          </Card>
          <Card class="p-5">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">{labels.paidCount}</div>
            <div class="text-xl font-bold carbon-nums text-emerald-600 dark:text-emerald-400">
              {pendingSummary.paidCount}
            </div>
            <div class="text-[10px] text-[var(--muted)] mt-1">
              {pendingSummary.waivedCount} waived
            </div>
          </Card>
          <Card class="p-5">
            <div class="tab-caps text-[11px] text-[var(--muted)] mb-1">
              {labels.pendingAmount}
            </div>
            <div class="text-xl font-bold carbon-nums text-[var(--carbon)]">
              {formatPoishaToBdt(pendingSummary.pendingAmountPoisha)}
            </div>
            <div class="text-[10px] text-[var(--muted)] mt-1">
              {pendingSummary.total} dues in {validMonth}
            </div>
          </Card>
        </div>

        <Card class="p-6">
          <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h2 class="text-base font-bold text-[var(--ink)]">{labels.pendingTitle}</h2>
              <p class="text-xs text-[var(--muted)]">
                Pending, overdue and paid dues for the reference month {validMonth}.
              </p>
            </div>
            <Button class="btn-stamp min-h-[44px]" onclick={() => goto('/pending')}>
              {labels.openPending}
            </Button>
          </div>
          {#if pendingSummary.total === 0}
            <p class="text-sm text-[var(--muted)] mt-4">{labels.noData}</p>
          {/if}
        </Card>
      </div>
    {/if}
  {/if}
</div>

<style>
  /* Header visible only during paper print */
  .print-only {
    display: none;
  }

  /* Clean Print Media Stylesheet (PRD §8.3) */
  @media print {
    :global(aside),
    :global(nav),
    :global(#floating-action-menu),
    :global(.no-print) {
      display: none !important;
    }

    .print-only {
      display: block !important;
    }

    :global(.overflow-x-auto) {
      overflow: visible !important;
      max-height: none !important;
    }

    :global(.reports-page) {
      padding: 0 !important;
      max-width: 100% !important;
    }

    /* Universal Print Reset: Prevent dark-theme near-white text on white paper */
    :global(*) {
      color: #000000 !important;
      background-color: transparent !important;
      text-shadow: none !important;
      box-shadow: none !important;
    }

    :global(body),
    .reports-page,
    :global(.glass) {
      background: #ffffff !important;
      color: #000000 !important;
      box-shadow: none !important;
      border-color: #000000 !important;
      backdrop-filter: none !important;
    }

    :global(thead) {
      display: table-header-group;
    }

    :global(tr) {
      page-break-inside: avoid;
    }

    :global(tfoot) {
      display: table-footer-group;
    }
  }
</style>
