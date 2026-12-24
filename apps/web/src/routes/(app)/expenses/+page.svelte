<script lang="ts">
  import { onMount } from 'svelte';
  import { liveQuery } from 'dexie';
  import { goto } from '$app/navigation';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import {
    db,
    type CachedExpenseHead,
    type CachedPaymentMethod,
    type CachedRateProfile,
    type LocalExpenseEntry,
  } from '$lib/db';
  import { session } from '$lib/auth/session.svelte';
  import { hasCenterCapability } from '$lib/capabilities';
  import { saveExpenseOffline, flushPendingExpenses } from '$lib/db/expenses';
  import { computeExpenseCharge, formatExpenseNumber } from '$lib/expenses/calc';
  import { formatPoishaToBdt, parseBdtToPoisha } from '@clt/shared';
  import { authFetch } from '$lib/api/client';
  import { syncRunner } from '$lib/sync/runner.svelte';
  import { messages } from '$lib/i18n/messages';

  /**
   * Plan 026 Step 3 (CLT-T-130): center expenses.
   * Staff, Admin and Owner (entry.create) record offline-first expenses; Admin
   * and Owner (entry.void) may void or supersede synced expenses.
   */
  const labels = messages.expenses;

  function dhakaToday(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
  }
  function currentDhakaMonth(): string {
    return dhakaToday().slice(0, 7);
  }
  function poishaToInput(value: string): string {
    const poisha = BigInt(value);
    const sign = poisha < 0n ? '-' : '';
    const abs = poisha < 0n ? -poisha : poisha;
    return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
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

  let expenseHeads = $state<CachedExpenseHead[]>([]);
  let methods = $state<CachedPaymentMethod[]>([]);
  let profiles = $state<CachedRateProfile[]>([]);
  let expenseEntries = $state<LocalExpenseEntry[]>([]);
  let loading = $state(true);

  const isAuthorized = $derived(hasCenterCapability(session.user?.role ?? 'staff', 'entry.create'));
  const canVoid = $derived(hasCenterCapability(session.user?.role ?? 'staff', 'entry.void'));

  const activeHeads = $derived(
    [...expenseHeads]
      .filter((head) => head.active)
      .sort(
        (left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name),
      ),
  );
  const activeMethods = $derived(
    [...methods]
      .filter((method) => method.active)
      .sort((left, right) => left.display_order - right.display_order),
  );
  const headMap = $derived.by(() => {
    const map: Record<string, CachedExpenseHead> = {};
    for (const head of expenseHeads) map[head.id] = head;
    return map;
  });
  const methodMap = $derived.by(() => {
    const map: Record<string, CachedPaymentMethod> = {};
    for (const method of methods) map[method.id] = method;
    return map;
  });

  $effect(() => {
    if (!isAuthorized) return;
    const subs = [
      liveQuery(() => db.expenseHeads.toArray()).subscribe((rows) => {
        expenseHeads = rows;
      }),
      liveQuery(() => db.methods.toArray()).subscribe((rows) => {
        methods = rows;
      }),
      liveQuery(() => db.rateProfiles.toArray()).subscribe((rows) => {
        profiles = rows;
      }),
      liveQuery(() => db.expenseEntries.toArray()).subscribe((rows) => {
        expenseEntries = rows;
        loading = false;
      }),
    ];
    return () => {
      for (const sub of subs) sub.unsubscribe();
    };
  });

  onMount(() => {
    if (isAuthorized) {
      void db.expenseEntries.count().then(() => {
        loading = false;
      });
    }
  });

  // ---- Expense entry form ----
  let expenseHeadId = $state('');
  let entryDate = $state(dhakaToday());
  let amountInput = $state('');
  let vatInput = $state('');
  let methodId = $state('');
  let remark = $state('');
  let txnRef = $state('');
  let saving = $state(false);
  let formError = $state('');
  let formSuccess = $state('');

  $effect(() => {
    if (!expenseHeadId && activeHeads.length > 0) {
      expenseHeadId = activeHeads[0]?.id ?? '';
    }
  });
  $effect(() => {
    if (!methodId && activeMethods.length > 0) {
      methodId = activeMethods[0]?.id ?? '';
    }
  });

  const selectedMethod = $derived(methodMap[methodId] ?? null);
  const requiresTxnRef = $derived(selectedMethod?.requires_txn_ref ?? false);

  const parsedAmount = $derived.by<bigint | null>(() => {
    if (!amountInput.trim()) return null;
    try {
      const value = parseBdtToPoisha(amountInput);
      return value > 0n ? value : null;
    } catch {
      return null;
    }
  });
  const parsedVat = $derived.by<bigint | null>(() => {
    if (!vatInput.trim()) return 0n;
    try {
      const value = parseBdtToPoisha(vatInput);
      return value >= 0n ? value : null;
    } catch {
      return null;
    }
  });

  const applicableProfile = $derived.by<CachedRateProfile | null>(() => {
    const date = entryDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const candidates = profiles
      .filter((profile) => profile.status === 'published' && profile.effective_from <= date)
      .sort(
        (left, right) =>
          right.effective_from.localeCompare(left.effective_from) || right.version - left.version,
      );
    return candidates[0] ?? null;
  });
  const previewMethodRate = $derived(applicableProfile?.method_rates?.[methodId]);
  const previewChargeMode = $derived(previewMethodRate?.charge_mode ?? 'percent');
  const previewChargeBp = $derived(
    previewChargeMode === 'fixed' ? 0 : (previewMethodRate?.fee_bp ?? 0),
  );
  const preview = $derived.by(() => {
    if (parsedAmount === null) return null;
    if (previewChargeMode === 'fixed') {
      const fixed = BigInt(previewMethodRate?.charge_poisha ?? '0');
      return { chargePoisha: fixed, totalOutflowPoisha: parsedAmount + fixed };
    }
    return computeExpenseCharge(parsedAmount, previewChargeBp);
  });

  async function submitExpense() {
    formError = '';
    formSuccess = '';
    if (!expenseHeadId || !methodId || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
      formError = labels.saveFailed;
      return;
    }
    if (parsedAmount === null) {
      formError = amountInput.trim() ? labels.invalidAmount : labels.amountPositive;
      return;
    }
    if (parsedVat === null || parsedVat > parsedAmount) {
      formError = labels.invalidVat;
      return;
    }
    if (!remark.trim()) {
      formError = labels.remarkRequired;
      return;
    }
    if (requiresTxnRef && !txnRef.trim()) {
      formError = labels.txnRefRequired;
      return;
    }

    saving = true;
    try {
      await saveExpenseOffline({
        expenseHeadId,
        entryDate,
        amountPoisha: parsedAmount,
        vatPoisha: parsedVat,
        methodId,
        remark: remark.trim(),
        txnRef: txnRef.trim() || null,
      });
      amountInput = '';
      vatInput = '';
      remark = '';
      txnRef = '';
      formSuccess = labels.savedPending;
      if (typeof navigator === 'undefined' || navigator.onLine) {
        const synced = await flushPendingExpenses();
        if (synced > 0) {
          formSuccess = labels.savedSynced;
          void syncRunner.triggerCycle().catch(() => {});
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      formError = message.includes('no_rate_profile_for_date')
        ? labels.missingRate
        : labels.saveFailed;
    } finally {
      saving = false;
    }
  }

  // ---- Ledger filters ----
  let ledgerMonth = $state(currentDhakaMonth());
  let searchQuery = $state('');

  const visibleExpenses = $derived.by(() => {
    const query = searchQuery.trim().toLowerCase();
    return expenseEntries
      .filter((row) => !ledgerMonth || row.entry_date.startsWith(ledgerMonth))
      .filter((row) => {
        if (!query) return true;
        const haystack = [
          row.remark,
          row.txn_ref ?? '',
          row.expense_number ?? row.local_id,
          headMap[row.expense_head_id]?.name ?? '',
          methodMap[row.method_id]?.name ?? '',
          row.amount_poisha,
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      })
      .sort(
        (left, right) =>
          right.entry_date.localeCompare(left.entry_date) ||
          right.created_at.localeCompare(left.created_at),
      );
  });

  function displayNumber(row: LocalExpenseEntry): string {
    if (row.expense_number) {
      try {
        return formatExpenseNumber(row.expense_number, row.entry_date);
      } catch {
        return row.expense_number;
      }
    }
    return row.local_id;
  }

  function statusLabel(row: LocalExpenseEntry): string {
    if (row.status === 'voided') return labels.statusVoided;
    if (row.status === 'superseded') return labels.statusSuperseded;
    if (row.void_requested_at) return labels.voidRequested;
    return labels.statusActive;
  }

  function mapApiExpense(
    api: Record<string, unknown>,
    base?: LocalExpenseEntry,
  ): LocalExpenseEntry {
    const pick = (snake: string, camel: string): unknown => api[camel] ?? api[snake];
    const text = (snake: string, camel: string, fallback: string): string => {
      const value = pick(snake, camel);
      return value === undefined || value === null ? fallback : String(value);
    };
    const nullableText = (
      snake: string,
      camel: string,
      fallback: string | null | undefined,
    ): string | null => {
      const value = pick(snake, camel);
      if (value === null) return null;
      if (value === undefined) return fallback ?? null;
      return String(value);
    };
    const id = text('id', 'id', base?.id ?? crypto.randomUUID());
    const rawStatus = pick('status', 'status');
    const status: LocalExpenseEntry['status'] =
      rawStatus === 'voided' || rawStatus === 'superseded'
        ? rawStatus
        : rawStatus === 'active'
          ? 'active'
          : (base?.status ?? 'active');
    return {
      id,
      center_id: base?.center_id,
      local_id: base?.local_id ?? `#EXP-${id.substring(0, 6).toUpperCase()}`,
      expense_number:
        text('expense_number', 'expenseNumber', base?.expense_number ?? '') || undefined,
      expense_head_id: text('expense_head_id', 'expenseHeadId', base?.expense_head_id ?? ''),
      entry_date: text('entry_date', 'entryDate', base?.entry_date ?? dhakaToday()),
      amount_poisha: text('amount_poisha', 'amountPoisha', base?.amount_poisha ?? '0'),
      vat_poisha: text('vat_poisha', 'vatPoisha', base?.vat_poisha ?? '0'),
      method_id: text('method_id', 'methodId', base?.method_id ?? ''),
      rate_profile_id:
        text('rate_profile_id', 'rateProfileId', base?.rate_profile_id ?? '') || undefined,
      charge_bp: Number(pick('charge_bp', 'chargeBp') ?? base?.charge_bp ?? 0),
      charge_poisha: text('charge_poisha', 'chargePoisha', base?.charge_poisha ?? '0'),
      total_outflow_poisha: text(
        'total_outflow_poisha',
        'totalOutflowPoisha',
        base?.total_outflow_poisha ?? '0',
      ),
      remark: text('remark', 'remark', base?.remark ?? ''),
      txn_ref: nullableText('txn_ref', 'txnRef', base?.txn_ref ?? null),
      status,
      void_requested_by: nullableText(
        'void_requested_by',
        'voidRequestedBy',
        base?.void_requested_by,
      ),
      void_requested_at: nullableText(
        'void_requested_at',
        'voidRequestedAt',
        base?.void_requested_at,
      ),
      void_request_reason: nullableText(
        'void_request_reason',
        'voidRequestReason',
        base?.void_request_reason,
      ),
      voided_by: nullableText('voided_by', 'voidedBy', base?.voided_by),
      voided_at: nullableText('voided_at', 'voidedAt', base?.voided_at),
      void_reason: nullableText('void_reason', 'voidReason', base?.void_reason),
      supersedes_id: nullableText('supersedes_id', 'supersedesId', base?.supersedes_id),
      superseded_at: nullableText('superseded_at', 'supersededAt', base?.superseded_at),
      created_by: text('created_by', 'createdBy', base?.created_by ?? session.user?.id ?? ''),
      created_at: text('created_at', 'createdAt', base?.created_at ?? new Date().toISOString()),
      updated_at: text('updated_at', 'updatedAt', new Date().toISOString()),
      sync_status: 'synced',
      sync_error: null,
    };
  }

  // ---- Void request / void modal ----
  let reasonModalOpen = $state(false);
  let reasonAction = $state<'request-void' | 'void'>('void');
  let reasonTarget = $state<LocalExpenseEntry | null>(null);
  let reasonInput = $state('');
  let reasonSaving = $state(false);
  let reasonError = $state('');

  function openReasonModal(row: LocalExpenseEntry, action: 'request-void' | 'void') {
    reasonTarget = row;
    reasonAction = action;
    reasonInput = '';
    reasonError = '';
    reasonModalOpen = true;
  }

  async function submitReason() {
    const target = reasonTarget;
    if (!target) return;
    const reason = reasonInput.trim();
    if (!reason) {
      reasonError = labels.reasonRequired;
      return;
    }
    reasonSaving = true;
    reasonError = '';
    try {
      const res = await authFetch(
        `/api/v1/expenses/${encodeURIComponent(target.id)}/${reasonAction}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(
          (err as { error?: string; message?: string }).error ??
            (err as { message?: string }).message ??
            'action_failed',
        );
      }
      const data = (await res.json()) as { expense?: Record<string, unknown> | null };
      const updated = data.expense
        ? mapApiExpense(data.expense, target)
        : {
            ...target,
            ...(reasonAction === 'request-void'
              ? {
                  void_requested_at: new Date().toISOString(),
                  void_request_reason: reason,
                }
              : {
                  status: 'voided' as const,
                  void_reason: reason,
                  voided_at: new Date().toISOString(),
                }),
          };
      await db.expenseEntries.put(updated);
      reasonModalOpen = false;
      formSuccess = reasonAction === 'request-void' ? labels.requestVoidDone : labels.voidDone;
      void syncRunner.triggerCycle().catch(() => {});
    } catch {
      reasonError = labels.actionFailed;
    } finally {
      reasonSaving = false;
    }
  }

  // ---- Supersede modal ----
  let supersedeOpen = $state(false);
  let supersedeTarget = $state<LocalExpenseEntry | null>(null);
  let supHeadId = $state('');
  let supDate = $state('');
  let supAmount = $state('');
  let supVat = $state('');
  let supMethodId = $state('');
  let supRemark = $state('');
  let supTxnRef = $state('');
  let supSaving = $state(false);
  let supError = $state('');

  function openSupersede(row: LocalExpenseEntry) {
    supersedeTarget = row;
    supHeadId = row.expense_head_id;
    supDate = row.entry_date;
    supAmount = poishaToInput(row.amount_poisha);
    supVat = poishaToInput(row.vat_poisha);
    supMethodId = row.method_id;
    supRemark = row.remark;
    supTxnRef = row.txn_ref ?? '';
    supError = '';
    supersedeOpen = true;
  }

  async function submitSupersede() {
    const target = supersedeTarget;
    if (!target) return;
    supError = '';
    let supAmountPoisha: bigint;
    let supVatPoisha: bigint;
    try {
      supAmountPoisha = parseBdtToPoisha(supAmount);
      supVatPoisha = supVat.trim() ? parseBdtToPoisha(supVat) : 0n;
    } catch {
      supError = labels.invalidAmount;
      return;
    }
    if (supAmountPoisha <= 0n) {
      supError = labels.amountPositive;
      return;
    }
    if (supVatPoisha < 0n || supVatPoisha > supAmountPoisha) {
      supError = labels.invalidVat;
      return;
    }
    if (!supHeadId || !supMethodId || !supDate || !supRemark.trim()) {
      supError = labels.saveFailed;
      return;
    }
    supSaving = true;
    try {
      const res = await authFetch(`/api/v1/expenses/${encodeURIComponent(target.id)}/supersede`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newId: crypto.randomUUID(),
          expenseHeadId: supHeadId,
          entryDate: supDate,
          amountPoisha: supAmountPoisha.toString(),
          vatPoisha: supVatPoisha.toString(),
          methodId: supMethodId,
          remark: supRemark.trim(),
          txnRef: supTxnRef.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(
          (err as { error?: string; message?: string }).error ??
            (err as { message?: string }).message ??
            'action_failed',
        );
      }
      const data = (await res.json()) as {
        original?: Record<string, unknown> | null;
        replacement?: Record<string, unknown> | null;
      };
      const original = data.original ? mapApiExpense(data.original, target) : null;
      const replacement = data.replacement ? mapApiExpense(data.replacement) : null;
      if (original) await db.expenseEntries.put(original);
      if (replacement) await db.expenseEntries.put(replacement);
      if (!original && !replacement) {
        await db.expenseEntries.put({
          ...target,
          status: 'superseded',
          superseded_at: new Date().toISOString(),
        });
      }
      supersedeOpen = false;
      formSuccess = labels.supersedeDone;
      void syncRunner.triggerCycle().catch(() => {});
    } catch {
      supError = labels.actionFailed;
    } finally {
      supSaving = false;
    }
  }
</script>

<div class="expenses-page p-6 max-w-6xl mx-auto w-full">
  {#if !isAuthorized}
    <div
      class="p-8 text-center bg-amber-500/10 border border-amber-500/20 rounded-2xl max-w-md mx-auto mt-12"
    >
      <span class="text-3xl mb-2 block">🔒</span>
      <h2 class="text-base font-bold text-amber-900 dark:text-amber-200">Access Restricted</h2>
      <p class="text-xs text-amber-700 dark:text-amber-300 mt-1">{labels.restricted}</p>
      <Button variant="default" class="mt-4" onclick={() => goto('/dashboard')}>
        Back to Dashboard
      </Button>
    </div>
  {:else}
    <CouponHead tab={labels.tab} title={labels.title} subtitle={labels.subtitle} />

    {#if formSuccess}
      <div
        class="mb-4 p-3 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm"
      >
        {formSuccess}
      </div>
    {/if}
    {#if formError}
      <div class="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
        {formError}
      </div>
    {/if}

    <Card class="p-6 mb-6">
      <div class="pb-3 border-b border-black/10 dark:border-white/10 mb-4">
        <h2 class="text-base font-bold text-[var(--ink)]">{labels.formTitle}</h2>
        <p class="text-xs text-[var(--muted)]">{labels.subtitle}</p>
      </div>

      <form
        class="space-y-4"
        onsubmit={(event) => {
          event.preventDefault();
          void submitExpense();
        }}
      >
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              for="expense-head"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.expenseHead}</label
            >
            {#if activeHeads.length === 0}
              <p class="text-xs text-amber-700 dark:text-amber-300">{labels.noHeads}</p>
            {:else}
              <select
                id="expense-head"
                bind:value={expenseHeadId}
                class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
              >
                {#each activeHeads as head (head.id)}
                  <option value={head.id}>{head.name}</option>
                {/each}
              </select>
            {/if}
          </div>

          <div>
            <label
              for="expense-date"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.date}</label
            >
            <input
              id="expense-date"
              type="date"
              bind:value={entryDate}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            />
          </div>

          <div>
            <label
              for="expense-amount"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.amount}</label
            >
            <input
              id="expense-amount"
              type="text"
              inputmode="decimal"
              placeholder="0.00"
              bind:value={amountInput}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
          </div>

          <div>
            <label
              for="expense-vat"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.vat}</label
            >
            <input
              id="expense-vat"
              type="text"
              inputmode="decimal"
              placeholder="0.00"
              bind:value={vatInput}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
          </div>
        </div>

        <div>
          <span
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.method}</span
          >
          {#if activeMethods.length === 0}
            <p class="text-xs text-amber-700 dark:text-amber-300">{labels.noMethods}</p>
          {:else}
            <div class="flex flex-wrap gap-2">
              {#each activeMethods as method (method.id)}
                <button
                  type="button"
                  onclick={() => (methodId = method.id)}
                  aria-pressed={methodId === method.id}
                  class="min-h-[44px] px-2 rounded-full border transition-colors {methodId ===
                  method.id
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
                    : 'border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/5'}"
                >
                  <Chip variant={getChipVariant(method.code)}>{method.name}</Chip>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              for="expense-remark"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.remark}</label
            >
            <input
              id="expense-remark"
              type="text"
              maxlength="500"
              bind:value={remark}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            />
          </div>
          <div>
            <label
              for="expense-txn-ref"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.txnRef}{#if requiresTxnRef}
                *{/if}</label
            >
            <input
              id="expense-txn-ref"
              type="text"
              maxlength="120"
              bind:value={txnRef}
              required={requiresTxnRef}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
            {#if requiresTxnRef}
              <p class="text-[11px] text-[var(--muted)] mt-1">{labels.txnRefRequired}</p>
            {/if}
          </div>
        </div>

        {#if preview}
          <div
            class="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-black/[0.03] dark:bg-white/[0.03] text-xs"
          >
            <div class="flex items-center justify-between gap-3">
              <span class="text-[var(--muted)]">{labels.chargePreview}</span>
              <span class="font-bold tabular-nums text-[var(--ink)]">
                {formatPoishaToBdt(preview.chargePoisha)}
              </span>
            </div>
            <div class="flex items-center justify-between gap-3">
              <span class="text-[var(--muted)]">{labels.totalOutflow}</span>
              <span class="font-bold tabular-nums text-[var(--ink)]">
                {formatPoishaToBdt(preview.totalOutflowPoisha)}
              </span>
            </div>
          </div>
        {/if}

        <div class="flex justify-end">
          <Button
            type="submit"
            variant="default"
            class="min-h-[44px]"
            disabled={saving || activeHeads.length === 0 || activeMethods.length === 0}
          >
            {saving ? labels.saving : labels.save}
          </Button>
        </div>
      </form>
    </Card>

    <Card class="p-6">
      <div
        class="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-black/10 dark:border-white/10 mb-4"
      >
        <div>
          <h2 class="text-base font-bold text-[var(--ink)]">{labels.ledgerTitle}</h2>
          <p class="text-xs text-[var(--muted)]">{visibleExpenses.length} entries</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <label for="expense-ledger-month" class="text-xs text-[var(--muted)]"
            >{labels.ledgerMonth}</label
          >
          <input
            id="expense-ledger-month"
            type="month"
            bind:value={ledgerMonth}
            class="min-h-[44px] px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-bold text-[var(--ink)]"
          />
          <input
            type="search"
            aria-label={labels.search}
            placeholder={labels.searchPlaceholder}
            bind:value={searchQuery}
            class="min-h-[44px] px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          />
        </div>
      </div>

      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead>
            <tr
              class="text-[var(--muted)] border-b border-black/5 dark:border-white/5 uppercase tracking-wider"
            >
              <th class="py-2 pr-2">Expense #</th>
              <th class="py-2 pr-2">Date</th>
              <th class="py-2 pr-2">Head</th>
              <th class="py-2 pr-2">Method</th>
              <th class="py-2 pr-2 text-right">Amount</th>
              <th class="py-2 pr-2 text-right">Charge</th>
              <th class="py-2 pr-2 text-right">Outflow</th>
              <th class="py-2 pr-2">Remark</th>
              <th class="py-2 pr-2">Status</th>
              <th class="py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-black/5 dark:divide-white/5">
            {#each visibleExpenses as row (row.id)}
              {@const method = methodMap[row.method_id]}
              <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] align-top">
                <td class="py-2 pr-2 font-mono font-bold text-[var(--ink)] whitespace-nowrap">
                  {displayNumber(row)}
                  {#if row.sync_status === 'pending'}
                    <span
                      class="ml-1 inline-block px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 font-bold"
                      >{labels.pendingBadge}</span
                    >
                  {:else if row.sync_status === 'rejected'}
                    <span
                      class="ml-1 inline-block px-1.5 py-0.5 rounded text-[10px] bg-red-500/10 text-red-600 font-bold"
                      >{labels.rejectedBadge}</span
                    >
                  {/if}
                </td>
                <td class="py-2 pr-2 text-[var(--muted)] whitespace-nowrap">{row.entry_date}</td>
                <td class="py-2 pr-2 text-[var(--ink)]">
                  {headMap[row.expense_head_id]?.name ?? row.expense_head_id}
                </td>
                <td class="py-2 pr-2">
                  <Chip variant={getChipVariant(method?.code)}>
                    {method?.code ?? row.method_id}
                  </Chip>
                </td>
                <td class="py-2 pr-2 text-right tabular-nums text-[var(--ink)]">
                  {formatPoishaToBdt(BigInt(row.amount_poisha))}
                </td>
                <td class="py-2 pr-2 text-right tabular-nums text-[var(--muted)]">
                  {formatPoishaToBdt(BigInt(row.charge_poisha))}
                </td>
                <td class="py-2 pr-2 text-right tabular-nums font-bold text-[var(--ink)]">
                  {formatPoishaToBdt(BigInt(row.total_outflow_poisha))}
                </td>
                <td class="py-2 pr-2 text-[var(--muted)] max-w-[220px]">
                  <div class="text-[var(--ink)]">{row.remark}</div>
                  {#if row.txn_ref}
                    <div class="font-mono text-[10px]">{row.txn_ref}</div>
                  {/if}
                  {#if row.sync_status === 'rejected' && row.sync_error}
                    <div
                      class="mt-1 p-1.5 rounded bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-300 text-[10px]"
                    >
                      {labels.rejectedBanner}
                      {row.sync_error}
                    </div>
                  {/if}
                </td>
                <td class="py-2 pr-2 whitespace-nowrap">
                  <span class="text-[var(--ink)]">{statusLabel(row)}</span>
                </td>
                <td class="py-2 text-right whitespace-nowrap">
                  {#if row.status === 'active' && row.sync_status === 'synced'}
                    {#if !canVoid}
                      <button
                        type="button"
                        onclick={() => openReasonModal(row, 'request-void')}
                        class="min-h-[44px] px-2 text-xs text-[var(--accent)] hover:underline font-medium cursor-pointer"
                      >
                        {labels.requestVoid}
                      </button>
                    {:else}
                      <button
                        type="button"
                        onclick={() => openReasonModal(row, 'void')}
                        class="min-h-[44px] px-2 text-xs text-red-600 hover:underline font-medium cursor-pointer"
                      >
                        {labels.void}
                      </button>
                      <button
                        type="button"
                        onclick={() => openSupersede(row)}
                        class="min-h-[44px] px-2 text-xs text-[var(--accent)] hover:underline font-medium cursor-pointer"
                      >
                        {labels.supersede}
                      </button>
                    {/if}
                  {:else}
                    <span class="text-[var(--muted)]">—</span>
                  {/if}
                </td>
              </tr>
            {/each}
            {#if visibleExpenses.length === 0 && !loading}
              <tr>
                <td colspan="10" class="py-8 text-center text-sm text-[var(--muted)]">
                  {labels.empty}
                </td>
              </tr>
            {/if}
          </tbody>
        </table>
      </div>
    </Card>

    <Modal
      bind:open={reasonModalOpen}
      title={reasonAction === 'request-void' ? labels.requestVoid : labels.void}
      onclose={() => (reasonModalOpen = false)}
    >
      <div class="space-y-4">
        {#if reasonError}
          <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
            {reasonError}
          </div>
        {/if}
        <div>
          <label
            for="expense-reason"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.reasonTitle}</label
          >
          <textarea
            id="expense-reason"
            rows="3"
            maxlength="300"
            placeholder={labels.reasonPlaceholder}
            bind:value={reasonInput}
            class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          ></textarea>
        </div>
        <div class="flex justify-end gap-3">
          <Button variant="default" onclick={() => (reasonModalOpen = false)}>
            {labels.cancel}
          </Button>
          <Button
            variant="default"
            onclick={submitReason}
            disabled={reasonSaving || !reasonInput.trim()}
          >
            {reasonSaving ? labels.saving : labels.confirm}
          </Button>
        </div>
      </div>
    </Modal>

    <Modal
      bind:open={supersedeOpen}
      title={labels.supersedeTitle}
      onclose={() => (supersedeOpen = false)}
    >
      <div class="space-y-4">
        {#if supError}
          <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
            {supError}
          </div>
        {/if}
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              for="sup-head"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.expenseHead}</label
            >
            <select
              id="sup-head"
              bind:value={supHeadId}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            >
              {#each activeHeads as head (head.id)}
                <option value={head.id}>{head.name}</option>
              {/each}
            </select>
          </div>
          <div>
            <label
              for="sup-date"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.date}</label
            >
            <input
              id="sup-date"
              type="date"
              bind:value={supDate}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            />
          </div>
          <div>
            <label
              for="sup-amount"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.amount}</label
            >
            <input
              id="sup-amount"
              type="text"
              inputmode="decimal"
              bind:value={supAmount}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
          </div>
          <div>
            <label
              for="sup-vat"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.vat}</label
            >
            <input
              id="sup-vat"
              type="text"
              inputmode="decimal"
              bind:value={supVat}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
          </div>
          <div>
            <label
              for="sup-method"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.method}</label
            >
            <select
              id="sup-method"
              bind:value={supMethodId}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            >
              {#each activeMethods as method (method.id)}
                <option value={method.id}>{method.name}</option>
              {/each}
            </select>
          </div>
          <div>
            <label
              for="sup-ref"
              class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
              >{labels.txnRef}</label
            >
            <input
              id="sup-ref"
              type="text"
              maxlength="120"
              bind:value={supTxnRef}
              class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
            />
          </div>
        </div>
        <div>
          <label
            for="sup-remark"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.remark}</label
          >
          <input
            id="sup-remark"
            type="text"
            maxlength="500"
            bind:value={supRemark}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          />
        </div>
        <div class="flex justify-end gap-3 pt-2">
          <Button variant="default" onclick={() => (supersedeOpen = false)}>
            {labels.cancel}
          </Button>
          <Button variant="default" onclick={submitSupersede} disabled={supSaving}>
            {supSaving ? labels.saving : labels.supersedeSave}
          </Button>
        </div>
      </div>
    </Modal>
  {/if}
</div>
