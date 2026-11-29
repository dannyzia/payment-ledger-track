<script lang="ts">
  import type { LocalEntry, CachedPaymentMethod } from '$lib/db';
  import Chip from '$lib/ui/Chip.svelte';
  import Stamp from '$lib/ui/Stamp.svelte';
  import type { ChipVariant } from '$lib/ledger/types';
  import { formatPoishaToBdt } from '@clt/shared';

  interface Props {
    entry: LocalEntry;
    methodsMap: Record<string, CachedPaymentMethod>;
    onselect: (entry: LocalEntry) => void;
  }

  let { entry, methodsMap, onselect }: Props = $props();

  const isVoided = $derived(entry.status === 'voided');
  const isSuperseded = $derived(entry.status === 'superseded');

  const method = $derived(methodsMap[entry.method_id]);
  const methodName = $derived(
    method?.name ?? (entry.method_id ? entry.method_id.substring(0, 8) : 'Method'),
  );
  const chipVariant = $derived<ChipVariant>(
    method && ['bkash', 'visa', 'mastercard'].includes(method.code.toLowerCase())
      ? (method.code.toLowerCase() as 'bkash' | 'visa' | 'mastercard')
      : 'default',
  );

  const deductionsPoisha = $derived(BigInt(entry.gross_poisha) - BigInt(entry.net_poisha));
</script>

<div
  role="button"
  tabindex="0"
  onclick={() => onselect(entry)}
  onkeydown={(e) => {
    if (e.key === 'Enter' || e.key === ' ') onselect(entry);
  }}
  class="ledger-row p-4 rounded-[var(--radius)] glass flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 cursor-pointer hover:border-[var(--accent)] transition-colors {isSuperseded
    ? 'opacity-60'
    : ''}"
>
  <!-- Narrow screens stack these blocks: the entry number, customer and status
       badges get their own lines, so neither the number nor the name can end up
       underneath the method chip and amounts (360–390px counter phones). -->
  <div class="flex flex-col gap-1 min-w-0 w-full sm:flex-row sm:items-center sm:gap-3 sm:w-auto">
    <div class="carbon-nums text-xs font-bold text-[var(--muted)] shrink-0">
      {entry.entry_number ?? entry.local_id}
    </div>
    <div class="min-w-0">
      <div class="font-bold text-sm text-[var(--ink)] truncate flex items-center gap-2">
        <span class={isVoided ? 'line-through decoration-[var(--accent)] decoration-2' : ''}>
          {entry.customer_name}
        </span>
        {#if isVoided}
          <Stamp label="VOID" class="shrink-0 -rotate-6" />
        {:else if isSuperseded}
          <Stamp label="Superseded" tone="navy" class="shrink-0" />
        {/if}
        {#if entry.sync_status === 'pending'}
          <span
            class="tab-caps text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 font-medium shrink-0"
          >
            Pending Sync
          </span>
        {:else if entry.sync_status === 'rejected'}
          <span
            class="tab-caps text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-700 dark:text-red-400 font-medium shrink-0"
          >
            Sync Rejected
          </span>
        {/if}
        {#if entry.stale_rates}
          <span
            class="tab-caps text-[10px] px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-700 dark:text-orange-400 font-medium shrink-0"
          >
            Stale Rate
          </span>
        {/if}
        {#if entry.dup_txn_flag}
          <span
            class="tab-caps text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-600 dark:text-red-400 font-medium shrink-0"
          >
            Dup Txn
          </span>
        {/if}
      </div>
      <div class="text-xs text-[var(--muted)] flex items-center gap-2 min-w-0">
        <span class="shrink-0">Units: {entry.sub_qty}</span>
        {#if entry.txn_ref}
          <span class="carbon-nums truncate">Ref: {entry.txn_ref}</span>
        {/if}
        {#if entry.void_requested_by && !isVoided}
          <span class="text-amber-600 dark:text-amber-400 font-medium text-[11px]"
            >(Void Requested)</span
          >
        {/if}
      </div>
    </div>
  </div>

  <div
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 w-full sm:w-auto sm:shrink-0"
  >
    <div class="flex items-center gap-2 min-w-0">
      <Chip variant={chipVariant}>{methodName}</Chip>

      {#if entry.customer_charge_poisha && entry.customer_charge_poisha !== '0'}
        <span
          class="tab-caps text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-400 font-medium"
        >
          [Customer Fee]
        </span>
      {/if}
    </div>

    <div class="text-right shrink-0">
      <div
        class="font-bold text-sm carbon-nums text-[var(--carbon)] {isVoided
          ? 'line-through decoration-[var(--accent)] decoration-2'
          : ''}"
      >
        {formatPoishaToBdt(BigInt(entry.gross_poisha))}
      </div>
      <div class="text-xs carbon-nums text-[var(--carbon)] opacity-80">
        Deductions: -{formatPoishaToBdt(deductionsPoisha)}
      </div>
      <div class="text-xs carbon-nums font-semibold text-[var(--carbon)]">
        Net: {formatPoishaToBdt(BigInt(entry.net_poisha))}
      </div>
    </div>
  </div>
</div>
