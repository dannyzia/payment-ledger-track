<script lang="ts">
  import { onMount } from 'svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import { hasCenterCapability } from '$lib/capabilities';
  import type { UserRole } from '@clt/shared';
  import { formatPoishaToBdt } from '@clt/shared';
  import { authFetch } from '$lib/api/client';
  import {
    db,
    type CachedCommunicationLog,
    type CachedFeeHead,
    type CachedMessageTemplate,
    type LocalStudent,
  } from '$lib/db';
  import {
    flushPendingCommunicationLogs,
    loadCachedSettings,
    loadMonthDues,
    markCommunicationLogSynced,
    recordOptimisticCommunicationLog,
    storeMonthDuesFromApi,
    storeTemplatesFromApi,
    type ApiDueRow,
    type LocalDueRow,
  } from '$lib/db/dues';
  import {
    isUpcomingMonthVisible,
    nextMonthOf,
    prevMonthOf,
    summarizeDues,
    todayDhakaDate,
    type DueDisplayState,
  } from '$lib/dues/state';
  import {
    buildCommunicationUri,
    renderMessageTemplate,
    type CommunicationChannel,
    type MessageTemplateValues,
  } from '$lib/dues/templates';

  /**
   * Plan 025 §5.4 (CLT-T-121): the `/pending` Green Done / Red Pending / Amber Upcoming
   * monthly dues screen. Reads Dexie first for offline use, refreshes from
   * GET /api/v1/dues when online, and merges local active fee entries so a payment
   * taken on this device turns Green Done at once.
   */

  const labels = messages.pending;

  const role = $derived((session.user?.role ?? 'staff') as UserRole);
  const canManage = $derived(hasCenterCapability(role, 'settings.manage'));
  const canCreateHalfMonth = $derived(hasCenterCapability(role, 'entry.create'));

  type StatusFilter = 'all' | 'open' | 'upcoming' | 'done' | 'waived';
  type Language = 'en' | 'bn';

  const statusFilters: Array<{ value: StatusFilter; text: string }> = [
    { value: 'all', text: labels.filterAll },
    { value: 'open', text: labels.filterPending },
    { value: 'upcoming', text: labels.filterUpcoming },
    { value: 'done', text: labels.filterDone },
    { value: 'waived', text: labels.filterWaived },
  ];

  const commChannels: Array<{
    channel: CommunicationChannel;
    label: string;
    missingNote: string;
  }> = [
    { channel: 'call', label: labels.call, missingNote: labels.noPhone },
    { channel: 'sms', label: labels.sms, missingNote: labels.noPhone },
    { channel: 'email', label: labels.mail, missingNote: labels.noEmail },
    { channel: 'whatsapp', label: labels.whatsapp, missingNote: labels.noWhatsapp },
  ];

  let today = $state(todayDhakaDate());
  let currentMonth = $state(todayDhakaDate().slice(0, 7));
  let selectedMonth = $state(todayDhakaDate().slice(0, 7));
  let upcomingNoticeDay = $state(20);
  let dues = $state<LocalDueRow[]>([]);
  let templates = $state<CachedMessageTemplate[]>([]);
  let loading = $state(true);
  let offline = $state(!session.isOnline);
  let loadError = $state('');

  let query = $state('');
  let statusFilter = $state<StatusFilter>('all');

  // Generate month dues
  let generating = $state(false);
  let feedbackMessage = $state('');
  let feedbackIsError = $state(false);

  // Half-month due modal
  let halfMonthOpen = $state(false);
  let students = $state<LocalStudent[]>([]);
  let halfHeads = $state<CachedFeeHead[]>([]);
  let halfStudentId = $state('');
  let halfHeadId = $state('');
  let halfMonth = $state('');
  let halfBusy = $state(false);
  let halfError = $state('');

  // Row action modal
  let actionOpen = $state(false);
  let actionDue = $state<LocalDueRow | null>(null);
  let commLanguage = $state<Language>('en');

  // Waive modal
  let waiveOpen = $state(false);
  let waiveDue = $state<LocalDueRow | null>(null);
  let waiveReason = $state('');
  let waiveBusy = $state(false);
  let waiveError = $state('');

  const nextMonth = $derived(nextMonthOf(currentMonth));
  const upcomingVisible = $derived(isUpcomingMonthVisible(today, upcomingNoticeDay));
  const summary = $derived(
    summarizeDues(
      dues.map((due) => ({
        status: due.status,
        upcoming_from: due.upcomingFrom,
        due_date: due.dueDate,
        last_payment_date: due.lastPaymentDate,
        amount_poisha: due.amountPoisha,
      })),
      today,
    ),
  );

  const visibleDues = $derived.by(() => {
    const term = query.trim().toLowerCase();
    const digits = term.replace(/[^0-9]/g, '');
    return dues.filter((due) => {
      if (statusFilter === 'open') {
        if (due.displayState !== 'pending' && due.displayState !== 'overdue') return false;
      } else if (statusFilter === 'upcoming') {
        if (due.displayState !== 'upcoming') return false;
      } else if (statusFilter === 'done') {
        if (due.displayState !== 'done') return false;
      } else if (statusFilter === 'waived') {
        if (due.displayState !== 'waived') return false;
      }
      if (!term) return true;
      const student = due.student;
      if (!student) return false;
      return (
        student.name.toLowerCase().includes(term) ||
        (student.rollNo ?? '').toLowerCase().includes(term) ||
        (digits !== '' && student.guardianPhone1.replace(/[^0-9]/g, '').includes(digits))
      );
    });
  });

  function statusLabel(state: DueDisplayState): string {
    if (state === 'done') return labels.statusDone;
    if (state === 'waived') return labels.statusWaived;
    if (state === 'upcoming') return labels.statusUpcoming;
    if (state === 'overdue') return labels.statusOverdue;
    if (state === 'scheduled') return labels.statusScheduled;
    return labels.statusPending;
  }

  function statusClass(state: DueDisplayState): string {
    if (state === 'done') return 'bg-green-500/15 text-green-700 border-green-500/30';
    if (state === 'upcoming') return 'bg-amber-500/15 text-amber-800 border-amber-500/30';
    if (state === 'waived') return 'bg-black/5 text-[var(--muted)] border-black/10';
    if (state === 'scheduled') return 'bg-black/5 text-[var(--muted)] border-black/10';
    return 'bg-red-500/15 text-red-700 border-red-500/30';
  }

  function rowButtonClass(state: DueDisplayState): string {
    if (state === 'done') return 'bg-green-600 text-white';
    if (state === 'upcoming') return 'bg-amber-600 text-white';
    return 'bg-red-600 text-white';
  }

  async function loadTemplates(): Promise<void> {
    try {
      if (session.isOnline) {
        const res = await authFetch('/api/v1/communications/templates');
        if (res.ok) {
          const data = (await res.json()) as { templates?: CachedMessageTemplate[] };
          await storeTemplatesFromApi(data.templates ?? []);
        }
      }
    } catch {
      // Keep the cached templates; reminders still work with the last synced copy.
    }
    templates = await db.messageTemplates.toArray();
  }

  async function loadMonth(month: string): Promise<void> {
    loading = true;
    loadError = '';
    today = todayDhakaDate();
    currentMonth = today.slice(0, 7);
    const normalized = month;
    let fromApi = false;

    if (session.isOnline) {
      try {
        const res = await authFetch(`/api/v1/dues?month=${normalized}`);
        if (res.ok) {
          const data = (await res.json()) as { dues?: ApiDueRow[] };
          await storeMonthDuesFromApi(data.dues ?? [], normalized);
          fromApi = true;
        }
      } catch {
        // Offline fallback below.
      }
    }
    offline = !session.isOnline || !fromApi;
    dues = await loadMonthDues(normalized, today);
    loading = false;
  }

  async function loadAuxiliary(): Promise<void> {
    const settings = await loadCachedSettings();
    const day = settings?.fee_upcoming_notice_day ?? 20;
    upcomingNoticeDay = Number.isInteger(day) && day >= 1 && day <= 28 ? day : 20;
    today = todayDhakaDate();
    currentMonth = today.slice(0, 7);
    selectedMonth = currentMonth;
    halfMonth = currentMonth;

    const [allStudents, allHeads] = await Promise.all([
      db.localStudents.toArray(),
      db.feeHeads.toArray(),
    ]);
    students = allStudents
      .filter((student) => student.status === 'active')
      .sort((a, b) => a.name.localeCompare(b.name));
    halfHeads = allHeads
      .filter((head) => head.kind === 'half' && head.active)
      .sort((a, b) => a.sort_order - b.sort_order);
    halfHeadId = halfHeads[0]?.id ?? '';
    await loadTemplates();
    await loadMonth(selectedMonth);
  }

  async function refreshAfterMutation(): Promise<void> {
    await loadMonth(selectedMonth);
  }

  function shiftMonth(delta: number): void {
    selectedMonth = delta > 0 ? nextMonthOf(selectedMonth) : prevMonthOf(selectedMonth);
    void loadMonth(selectedMonth);
  }

  function jumpToUpcomingMonth(): void {
    selectedMonth = nextMonth;
    void loadMonth(selectedMonth);
  }

  function errorDetail(data: unknown, fallback: string): string {
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      if (typeof record.error === 'string' && record.error) return record.error;
      if (typeof record.message === 'string' && record.message) return record.message;
    }
    return fallback;
  }

  async function generateDues(): Promise<void> {
    generating = true;
    feedbackMessage = '';
    feedbackIsError = false;
    try {
      if (!session.isOnline) {
        feedbackMessage = labels.actionNeedsOnline;
        feedbackIsError = true;
        return;
      }
      const res = await authFetch('/api/v1/dues/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: selectedMonth }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(errorDetail(data, labels.generateFailed));
      }
      feedbackMessage = labels.generateDone;
      await refreshAfterMutation();
    } catch (err) {
      feedbackMessage =
        `${labels.generateFailed} ${err instanceof Error ? err.message : ''}`.trim();
      feedbackIsError = true;
    } finally {
      generating = false;
    }
  }

  function openHalfMonth(): void {
    halfError = '';
    halfMonth = selectedMonth;
    if (!halfHeadId) halfHeadId = halfHeads[0]?.id ?? '';
    halfMonthOpen = true;
  }

  async function createHalfMonth(): Promise<void> {
    halfError = '';
    if (!halfStudentId || !halfHeadId || !/^\d{4}-\d{2}$/.test(halfMonth)) {
      halfError = labels.selectStudent;
      return;
    }
    halfBusy = true;
    try {
      if (!session.isOnline) {
        halfError = labels.actionNeedsOnline;
        return;
      }
      const res = await authFetch('/api/v1/dues/half-month', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: halfStudentId,
          feeHeadId: halfHeadId,
          month: halfMonth,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(errorDetail(data, labels.halfMonthFailed));
      }
      halfMonthOpen = false;
      halfStudentId = '';
      feedbackMessage = labels.halfMonthDone;
      feedbackIsError = false;
      selectedMonth = halfMonth;
      await refreshAfterMutation();
    } catch (err) {
      halfError = `${labels.halfMonthFailed} ${err instanceof Error ? err.message : ''}`.trim();
    } finally {
      halfBusy = false;
    }
  }

  function openActions(due: LocalDueRow): void {
    actionDue = due;
    commLanguage = 'en';
    actionOpen = true;
  }

  function openWaive(due: LocalDueRow): void {
    waiveDue = due;
    waiveReason = '';
    waiveError = '';
    waiveOpen = true;
  }

  async function submitWaive(): Promise<void> {
    if (!waiveDue) return;
    const reason = waiveReason.trim();
    if (reason.length < 5) {
      waiveError = labels.waiveReason;
      return;
    }
    waiveBusy = true;
    waiveError = '';
    try {
      if (!session.isOnline) {
        waiveError = labels.actionNeedsOnline;
        return;
      }
      const res = await authFetch(`/api/v1/dues/${waiveDue.id}/waive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(errorDetail(data, labels.waiveFailed));
      }
      waiveOpen = false;
      actionOpen = false;
      feedbackMessage = labels.waiveDone;
      feedbackIsError = false;
      await refreshAfterMutation();
    } catch (err) {
      waiveError = `${labels.waiveFailed} ${err instanceof Error ? err.message : ''}`.trim();
    } finally {
      waiveBusy = false;
    }
  }

  function templateValues(due: LocalDueRow): MessageTemplateValues {
    return {
      student: due.student?.name ?? '',
      roll_no: due.student?.rollNo ?? '#PENDING',
      guardian: due.student?.guardianName ?? '',
      amount: formatPoishaToBdt(BigInt(due.amountPoisha || '0')),
      month: due.periodMonth,
      due_date: due.dueDate,
      last_date: due.lastPaymentDate,
      center: session.user?.centerName ?? session.user?.centerCode ?? 'dp Ledger Track',
    };
  }

  function findTemplate(channel: CachedMessageTemplate['channel'], language: Language) {
    return (
      templates.find((row) => row.channel === channel && row.language === language) ??
      templates.find((row) => row.channel === channel) ??
      null
    );
  }

  function defaultBody(channel: CachedMessageTemplate['channel']): string {
    if (channel === 'email') {
      return 'Dear {guardian}, the {month} fee for {student} is {amount}. Last date: {last_date}. — {center}';
    }
    return 'Dear {guardian}, {student} ({roll_no}) has {amount} due for {month}. Last date: {last_date}. — {center}';
  }

  function messageBodyFor(
    due: LocalDueRow,
    channel: CachedMessageTemplate['channel'],
    language: Language,
  ): string {
    const template = findTemplate(channel, language);
    return renderMessageTemplate(template?.body ?? defaultBody(channel), templateValues(due));
  }

  function messageSubjectFor(due: LocalDueRow, language: Language): string {
    const template = findTemplate('email', language);
    const subject = template?.subject ?? 'Fee reminder for {month}';
    return renderMessageTemplate(subject, templateValues(due));
  }

  function previewBody(due: LocalDueRow): string {
    const sms = findTemplate('sms', commLanguage);
    if (sms) return messageBodyFor(due, 'sms', commLanguage);
    const email = findTemplate('email', commLanguage);
    if (email) return messageBodyFor(due, 'email', commLanguage);
    return messageBodyFor(due, 'whatsapp', commLanguage);
  }

  function communicationUri(due: LocalDueRow, channel: CommunicationChannel): string | null {
    const student = due.student;
    if (!student) return null;
    if (channel === 'call') {
      return buildCommunicationUri('call', { phone: student.guardianPhone1 });
    }
    if (channel === 'sms') {
      return buildCommunicationUri('sms', {
        phone: student.guardianPhone1,
        body: messageBodyFor(due, 'sms', commLanguage),
      });
    }
    if (channel === 'email') {
      return buildCommunicationUri('email', {
        email: student.guardianEmail,
        subject: messageSubjectFor(due, commLanguage),
        body: messageBodyFor(due, 'email', commLanguage),
      });
    }
    return buildCommunicationUri('whatsapp', {
      whatsapp: student.guardianWhatsapp,
      body: messageBodyFor(due, 'whatsapp', commLanguage),
    });
  }

  function communicationRecipient(due: LocalDueRow, channel: CommunicationChannel): string {
    const student = due.student;
    if (channel === 'email') return student?.guardianEmail ?? '';
    if (channel === 'whatsapp') return student?.guardianWhatsapp ?? '';
    return student?.guardianPhone1 ?? '';
  }

  /**
   * Fire the append-only attempt log without blocking navigation. Offline, the
   * optimistic Dexie row still updates the last-contacted badge at once.
   */
  async function logCommunication(due: LocalDueRow, channel: CommunicationChannel): Promise<void> {
    const language: Language | null = channel === 'call' ? null : commLanguage;
    const now = new Date().toISOString();
    const dueId = due.id.startsWith('local:') ? null : due.id;
    const logRow: CachedCommunicationLog = {
      id: crypto.randomUUID(),
      center_id: due.centerId,
      student_id: due.studentId,
      due_id: dueId,
      channel,
      language,
      recipient: communicationRecipient(due, channel),
      sent_at: now,
      sync_status: 'pending',
    };
    const latest = {
      id: logRow.id,
      channel,
      language,
      recipient: logRow.recipient ?? '',
      sent_at: now,
    };
    dues = dues.map((row) => (row.id === due.id ? { ...row, latestCommunication: latest } : row));
    if (actionDue?.id === due.id) {
      actionDue = { ...actionDue, latestCommunication: latest };
    }
    await recordOptimisticCommunicationLog(logRow).catch(() => undefined);

    if (!session.isOnline) return;
    try {
      const res = await authFetch('/api/v1/communications/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: due.studentId,
          dueId,
          channel,
          language,
        }),
      });
      if (res.ok) {
        let serverLog: Partial<CachedCommunicationLog> | null = null;
        try {
          const body = (await res.json()) as { log?: Partial<CachedCommunicationLog> | null };
          if (body?.log && typeof body.log === 'object') serverLog = body.log;
        } catch {
          serverLog = null;
        }
        await markCommunicationLogSynced(logRow.id, serverLog);
      }
    } catch {
      // Non-blocking: the pending row stays in Dexie and syncs when online.
    }
  }

  function formatContactTime(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleString();
  }

  onMount(() => {
    void (async () => {
      await flushPendingCommunicationLogs(session.user?.centerId ?? undefined).catch(() => 0);
      await loadAuxiliary();
    })();
  });
</script>

<div class="p-6 max-w-5xl mx-auto w-full">
  <CouponHead tab={labels.tab} title={labels.title} subtitle={labels.subtitle} />

  {#if offline}
    <div
      class="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-800 text-xs font-semibold"
    >
      {labels.offlineNotice}
    </div>
  {/if}

  {#if feedbackMessage}
    <div
      class="mb-4 p-3 rounded-xl text-sm {feedbackIsError
        ? 'bg-red-500/10 border border-red-500/20 text-red-700'
        : 'bg-green-500/10 border border-green-500/20 text-green-700'}"
    >
      {feedbackMessage}
    </div>
  {/if}

  <Card class="p-4 mb-4">
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-[160px]">
        <label
          for="pending-month"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
          >{labels.month}</label
        >
        <input
          id="pending-month"
          type="month"
          value={selectedMonth}
          onchange={(event) => {
            selectedMonth = event.currentTarget.value || currentMonth;
            void loadMonth(selectedMonth);
          }}
          class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
        />
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          aria-label={labels.prevMonth}
          onclick={() => shiftMonth(-1)}
          class="min-h-[44px] min-w-[44px] px-3 rounded-lg border border-black/10 dark:border-white/10 text-sm"
        >
          ←
        </button>
        <button
          type="button"
          aria-label={labels.nextMonth}
          onclick={() => shiftMonth(1)}
          class="min-h-[44px] min-w-[44px] px-3 rounded-lg border border-black/10 dark:border-white/10 text-sm"
        >
          →
        </button>
      </div>
      {#if upcomingVisible && selectedMonth !== nextMonth}
        <button
          type="button"
          onclick={jumpToUpcomingMonth}
          class="min-h-[44px] px-3 rounded-full text-xs font-semibold border border-amber-500/40 bg-amber-500/15 text-amber-800"
        >
          {labels.upcomingToggle}
        </button>
      {/if}
      <div class="flex flex-wrap items-center gap-2 sm:ml-auto">
        {#if canManage}
          <Button
            variant="default"
            class="min-h-[44px]"
            onclick={generateDues}
            disabled={generating}
          >
            {generating ? labels.generating : labels.generateDues}
          </Button>
        {/if}
        {#if canCreateHalfMonth}
          <Button variant="default" class="min-h-[44px]" onclick={openHalfMonth}>
            {labels.halfMonth}
          </Button>
        {/if}
      </div>
    </div>
  </Card>

  <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4">
    <div class="rounded-xl border border-black/10 dark:border-white/10 p-3 bg-[var(--surface)]">
      <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">{labels.summaryTotal}</p>
      <p class="text-xl font-bold tabular-nums">{summary.total}</p>
    </div>
    <div class="rounded-xl border border-black/10 dark:border-white/10 p-3 bg-[var(--surface)]">
      <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">{labels.summaryDone}</p>
      <p class="text-xl font-bold tabular-nums text-green-700">{summary.done}</p>
    </div>
    <div class="rounded-xl border border-black/10 dark:border-white/10 p-3 bg-[var(--surface)]">
      <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
        {labels.summaryPending}
      </p>
      <p class="text-xl font-bold tabular-nums text-red-600">{summary.pending}</p>
    </div>
    <div class="rounded-xl border border-black/10 dark:border-white/10 p-3 bg-[var(--surface)]">
      <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
        {labels.summaryOverdue}
      </p>
      <p class="text-xl font-bold tabular-nums text-red-700">{summary.overdue}</p>
    </div>
    <div class="rounded-xl border border-black/10 dark:border-white/10 p-3 bg-[var(--surface)]">
      <p class="text-[11px] uppercase tracking-wider text-[var(--muted)]">
        {labels.summaryUpcoming}
      </p>
      <p class="text-xl font-bold tabular-nums text-amber-700">{summary.upcoming}</p>
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-2 mb-3 text-xs">
    <Chip variant="default">
      {labels.collected}: {formatPoishaToBdt(BigInt(summary.collectedPoisha))}
    </Chip>
    <Chip variant="default">
      {labels.pendingAmount}: {formatPoishaToBdt(BigInt(summary.pendingPoisha))}
    </Chip>
  </div>

  <Card class="p-4 mb-4">
    <input
      type="search"
      bind:value={query}
      placeholder={labels.searchPlaceholder}
      aria-label={labels.searchPlaceholder}
      class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm mb-3"
    />
    <div class="flex flex-wrap gap-2">
      {#each statusFilters as option (option.value)}
        <button
          type="button"
          aria-pressed={statusFilter === option.value}
          onclick={() => (statusFilter = option.value)}
          class="min-h-[44px] px-3 rounded-full text-xs font-semibold border {statusFilter ===
          option.value
            ? 'bg-[var(--accent-2)] text-white border-transparent'
            : 'bg-white/40 border-black/10 text-[var(--ink)]'}"
        >
          {option.text}
        </button>
      {/each}
    </div>
  </Card>

  {#if loading}
    <Card class="p-6 text-center text-sm text-[var(--muted)]">{labels.loading}</Card>
  {:else if loadError}
    <Card class="p-6 text-center text-sm text-red-700">{loadError}</Card>
  {:else if visibleDues.length === 0}
    <Card class="p-6 text-center text-sm text-[var(--muted)]">
      {dues.length === 0 ? labels.empty : labels.emptyFiltered}
    </Card>
  {:else}
    <div class="flex flex-col gap-3">
      {#each visibleDues as due (due.id)}
        <div
          class="bg-[var(--surface)] border border-[var(--pearl-border)] rounded-[18px] p-4 flex flex-col gap-3"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="font-semibold text-[var(--ink)] truncate">
                {due.student?.name ?? labels.studentLabel}
              </p>
              <p class="text-xs text-[var(--muted)]">
                {due.student?.rollNo ?? '#PENDING'}
                {#if due.student?.guardianName}
                  · {labels.guardianLabel}: {due.student.guardianName}
                {/if}
              </p>
              <p class="text-xs text-[var(--muted)] mt-1">
                {due.feeHead?.name ?? ''} · {due.periodMonth}
                {#if due.isOneTimeHalfMonth}
                  · {labels.halfType}
                {/if}
              </p>
              {#if due.displayState === 'waived' && due.waiveReason}
                <p class="text-xs text-[var(--muted)] mt-1">
                  {labels.reasonLabel}: {due.waiveReason}
                </p>
              {/if}
            </div>
            <div class="text-right shrink-0">
              <p class="font-bold tabular-nums text-[var(--ink)]">
                {formatPoishaToBdt(BigInt(due.amountPoisha || '0'))}
              </p>
              <span
                class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border mt-1 {statusClass(
                  due.displayState,
                )}"
              >
                {statusLabel(due.displayState)}
              </span>
            </div>
          </div>

          {#if due.latestCommunication}
            <p class="text-[11px] text-[var(--muted)]">
              {labels.lastContact}: {due.latestCommunication.channel} ·
              {formatContactTime(due.latestCommunication.sent_at)}
            </p>
          {/if}

          {#if due.displayState === 'done' && due.paidEntryId}
            <a
              href={`/receipts/${due.paidEntryId}`}
              class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold {rowButtonClass(
                due.displayState,
              )}"
            >
              {labels.statusDone} · {labels.viewReceipt}
            </a>
          {:else if due.displayState === 'waived'}
            <div
              class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold bg-black/5 text-[var(--muted)]"
            >
              {labels.statusWaived}
            </div>
          {:else}
            <button
              type="button"
              onclick={() => openActions(due)}
              class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold {rowButtonClass(
                due.displayState,
              )}"
            >
              {statusLabel(due.displayState)}
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

{#if actionDue}
  <Modal
    open={actionOpen}
    title={`${actionDue.student?.name ?? labels.studentLabel} · ${actionDue.periodMonth}`}
    onclose={() => (actionOpen = false)}
  >
    <div class="flex flex-col gap-4">
      <div class="flex items-center justify-between gap-2">
        <div>
          <p class="text-sm font-semibold text-[var(--ink)]">
            {formatPoishaToBdt(BigInt(actionDue.amountPoisha || '0'))}
          </p>
          <p class="text-xs text-[var(--muted)]">
            {labels.guardianLabel}: {actionDue.student?.guardianName ?? '—'} ·
            {actionDue.student?.guardianPhone1 ?? '—'}
          </p>
        </div>
        <span
          class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border {statusClass(
            actionDue.displayState,
          )}"
        >
          {statusLabel(actionDue.displayState)}
        </span>
      </div>

      <a
        href={`/entries/new?studentId=${encodeURIComponent(
          actionDue.studentId,
        )}&feeHeadId=${encodeURIComponent(actionDue.feeHeadId)}&periodMonth=${encodeURIComponent(
          actionDue.periodMonth,
        )}${actionDue.id.startsWith('local:') ? '' : `&dueId=${encodeURIComponent(actionDue.id)}`}`}
        class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold bg-[var(--accent-2)] text-white"
      >
        {labels.takePayment}
      </a>

      <div class="border-t border-black/10 dark:border-white/10 pt-4">
        <div class="flex items-center justify-between gap-2 mb-2">
          <h3 class="text-sm font-semibold text-[var(--ink)]">{labels.actionCommunication}</h3>
          <div class="flex items-center gap-1" role="group" aria-label={labels.language}>
            <button
              type="button"
              aria-pressed={commLanguage === 'en'}
              onclick={() => (commLanguage = 'en')}
              class="min-h-[36px] px-3 rounded-full text-xs font-semibold border {commLanguage ===
              'en'
                ? 'bg-[var(--accent-2)] text-white border-transparent'
                : 'bg-white/40 border-black/10'}"
            >
              EN
            </button>
            <button
              type="button"
              aria-pressed={commLanguage === 'bn'}
              onclick={() => (commLanguage = 'bn')}
              class="min-h-[36px] px-3 rounded-full text-xs font-semibold border {commLanguage ===
              'bn'
                ? 'bg-[var(--accent-2)] text-white border-transparent'
                : 'bg-white/40 border-black/10'}"
            >
              BN
            </button>
          </div>
        </div>

        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)] mb-1">
          {labels.messagePreview}
        </p>
        <p
          class="text-sm text-[var(--ink)] whitespace-pre-wrap rounded-lg border border-black/10 dark:border-white/10 p-3 bg-white/40 mb-2"
        >
          {previewBody(actionDue)}
        </p>

        <p class="text-[11px] text-[var(--muted)] mb-3">
          {#if actionDue.latestCommunication}
            {labels.lastContact}: {actionDue.latestCommunication.channel} ·
            {formatContactTime(actionDue.latestCommunication.sent_at)}
          {:else}
            {labels.noContact}
          {/if}
        </p>

        <div class="grid grid-cols-2 gap-2">
          {#each commChannels as item (item.channel)}
            {@const uri = communicationUri(actionDue, item.channel)}
            {#if uri}
              <a
                href={uri}
                target={item.channel === 'whatsapp' ? '_blank' : undefined}
                rel={item.channel === 'whatsapp' ? 'noopener noreferrer' : undefined}
                onclick={() => {
                  if (actionDue) void logCommunication(actionDue, item.channel);
                }}
                class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold border border-black/10 dark:border-white/10 bg-white/50"
              >
                {item.label}
              </a>
            {:else}
              <button
                type="button"
                disabled
                title={item.missingNote}
                class="min-h-[44px] inline-flex flex-col items-center justify-center rounded-xl px-3 py-2 text-xs font-semibold border border-black/10 dark:border-white/10 opacity-50 cursor-not-allowed"
              >
                <span>{item.label}</span>
                <span class="text-[10px] font-normal">{item.missingNote}</span>
              </button>
            {/if}
          {/each}
        </div>
      </div>

      {#if canManage}
        <div
          class="border-t border-black/10 dark:border-white/10 pt-4 flex items-center justify-between gap-2"
        >
          <span class="text-xs text-[var(--muted)]">{labels.actionWaive}</span>
          <button
            type="button"
            onclick={() => {
              actionOpen = false;
              if (actionDue) openWaive(actionDue);
            }}
            class="min-h-[44px] px-4 rounded-xl text-sm font-semibold border border-red-500/30 text-red-700 bg-red-500/10"
          >
            {labels.actionWaive}
          </button>
        </div>
      {/if}
    </div>
  </Modal>
{/if}

<Modal open={halfMonthOpen} title={labels.halfMonthTitle} onclose={() => (halfMonthOpen = false)}>
  <div class="flex flex-col gap-3">
    <p class="text-xs text-[var(--muted)]">{labels.halfMonthHint}</p>
    {#if halfError}
      <p class="text-xs font-semibold text-red-700">{halfError}</p>
    {/if}
    <div>
      <label for="half-student" class="block text-xs font-semibold text-[var(--muted)] mb-1"
        >{labels.student}</label
      >
      {#if students.length === 0}
        <p class="text-xs text-[var(--muted)]">{labels.noStudents}</p>
      {:else}
        <select
          id="half-student"
          bind:value={halfStudentId}
          class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="">{labels.selectStudent}</option>
          {#each students as student (student.id)}
            <option value={student.id}>{student.name} ({student.roll_no ?? '#PENDING'})</option>
          {/each}
        </select>
      {/if}
    </div>
    <div>
      <label for="half-head" class="block text-xs font-semibold text-[var(--muted)] mb-1"
        >{labels.halfType}</label
      >
      <select
        id="half-head"
        bind:value={halfHeadId}
        class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
      >
        {#each halfHeads as head (head.id)}
          <option value={head.id}>
            {head.code === 'HALF_2' ? labels.halfSecond : labels.halfFirst}
          </option>
        {/each}
      </select>
    </div>
    <div>
      <label for="half-month" class="block text-xs font-semibold text-[var(--muted)] mb-1"
        >{labels.month}</label
      >
      <input
        id="half-month"
        type="month"
        bind:value={halfMonth}
        class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
      />
    </div>
    <div class="flex justify-end gap-2">
      <Button variant="default" class="min-h-[44px]" onclick={() => (halfMonthOpen = false)}>
        {labels.close}
      </Button>
      <Button
        variant="default"
        class="min-h-[44px]"
        onclick={createHalfMonth}
        disabled={halfBusy || !halfStudentId || !halfHeadId}
      >
        {halfBusy ? labels.creating : labels.createHalfMonth}
      </Button>
    </div>
  </div>
</Modal>

<Modal
  open={waiveOpen}
  title={`${labels.waiveTitle} · ${waiveDue?.student?.name ?? ''}`}
  onclose={() => (waiveOpen = false)}
>
  <div class="flex flex-col gap-3">
    {#if waiveError}
      <p class="text-xs font-semibold text-red-700">{waiveError}</p>
    {/if}
    <label for="waive-reason" class="block text-xs font-semibold text-[var(--muted)]">
      {labels.waiveReason}
    </label>
    <textarea
      id="waive-reason"
      bind:value={waiveReason}
      rows="3"
      maxlength="300"
      placeholder={labels.waiveReasonPlaceholder}
      class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
    ></textarea>
    <div class="flex justify-end gap-2">
      <Button variant="default" class="min-h-[44px]" onclick={() => (waiveOpen = false)}>
        {labels.close}
      </Button>
      <Button
        variant="default"
        class="min-h-[44px]"
        onclick={submitWaive}
        disabled={waiveBusy || waiveReason.trim().length < 5}
      >
        {waiveBusy ? labels.waiving : labels.waiveSubmit}
      </Button>
    </div>
  </div>
</Modal>
