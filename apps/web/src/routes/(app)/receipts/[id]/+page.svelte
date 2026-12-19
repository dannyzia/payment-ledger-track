<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { liveQuery } from 'dexie';
  import {
    db,
    type CachedAppSettings,
    type CachedFeeHead,
    type CachedProfile,
    type LocalEntry,
    type LocalStudent,
  } from '$lib/db';
  import { session } from '$lib/auth/session.svelte';
  import { messages } from '$lib/i18n/messages';
  import { buildReceipt, periodLabelFor, type ReceiptModel } from '$lib/receipts/receipt';
  import { shareReceiptPdf } from '$lib/receipts/share';
  import Button from '$lib/ui/Button.svelte';

  /**
   * CLT-T-105 (plan 024 §8.5): the A5 receipt, read from the local entry so it works with
   * no network. "Share PDF" builds the file in the app and hands it to the phone's share
   * sheet; in a browser it downloads instead.
   */

  const entryId = $derived(page.params.id ?? '');
  const labels = messages.receipt;

  let entry = $state<LocalEntry | null>(null);
  let settings = $state<CachedAppSettings | null>(null);
  let profile = $state<CachedProfile | null>(null);
  // CLT-T-105: a fee entry's student, head and month print on the receipt.
  let student = $state<LocalStudent | null>(null);
  let head = $state<CachedFeeHead | null>(null);
  let priorPrints = $state(0);
  let busy = $state(false);
  let status = $state<string | null>(null);
  let error = $state<string | null>(null);

  const centerName = $derived(session.user?.centerName ?? session.user?.centerCode ?? '');
  let methodNames = $state<Record<string, string>>({});

  const model = $derived<ReceiptModel | null>(
    entry
      ? buildReceipt({
          centerName,
          legalName: settings?.organization_name ?? centerName,
          address: settings?.business_address ?? null,
          phone: null,
          entryNumber: entry.entry_number ?? null,
          localId: entry.local_id,
          entryDate: entry.entry_date,
          customerName: entry.customer_name,
          studentName: student?.name ?? entry.customer_name,
          guardianName: student?.guardian_name ?? null,
          rollNo: student?.roll_no ?? null,
          headName: head?.name ?? entry.sub_description ?? null,
          periodMonth: entry.period_month ?? null,
          periodLabel: periodLabelFor(entry.period_month, head?.kind),
          amountPoisha: entry.gross_poisha,
          // CLT-T-150 (CLT-D-056): the customer receipt is all-charges-inclusive; no VAT row.
          methodName: methodLabel(entry.method_id),
          txnRef: entry.txn_ref ?? null,
          issuedBy: profile?.display_name ?? '',
          footer: null,
          status: entry.status === 'voided' ? 'voided' : 'active',
          priorPrints,
        })
      : null,
  );

  function methodLabel(methodId: string): string {
    return methodNames[methodId] ?? methodId.substring(0, 8);
  }

  onMount(() => {
    const subscriptions = [
      liveQuery(() => db.entries.get(entryId)).subscribe((row) => {
        entry = row ?? null;
      }),
      liveQuery(() => db.appSettings.toArray()).subscribe((rows) => {
        settings = rows[0] ?? null;
      }),
      liveQuery(() => db.methods.toArray()).subscribe((rows) => {
        methodNames = {};
        for (const row of rows) methodNames[row.id] = row.name;
      }),
      liveQuery(() => db.receiptPrints.where('entry_id').equals(entryId).count()).subscribe(
        (count) => {
          priorPrints = count;
        },
      ),
    ];

    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  });

  // The issuer's name arrives with the entry, so read it whenever the entry changes.
  $effect(() => {
    const createdBy = entry?.created_by;
    if (!createdBy) return;
    void db.profiles.get(createdBy).then((row) => {
      profile = row ?? null;
    });
  });

  // A fee entry points at a student and a head; both are local, so this works offline.
  $effect(() => {
    const studentId = entry?.student_id;
    if (!studentId) {
      student = null;
      return;
    }
    void db.localStudents.get(studentId).then((row) => {
      student = row ?? null;
    });
  });

  $effect(() => {
    const headId = entry?.fee_head_id;
    if (!headId) {
      head = null;
      return;
    }
    void db.feeHeads.get(headId).then((row) => {
      head = row ?? null;
    });
  });

  async function recordPrint(): Promise<void> {
    await db.receiptPrints.put({
      id: `${entryId}-${Date.now()}`,
      entry_id: entryId,
      printed_at: new Date().toISOString(),
    });
  }

  async function handleShare(): Promise<void> {
    if (!model) return;
    busy = true;
    error = null;
    status = null;
    try {
      const pdf = await import('$lib/receipts/pdf');
      // The Bangla font must be loaded before the run is rasterised, or the receipt
      // prints with a system font that may not shape Bengali (plan 024 §14.3).
      const assets = await pdf.prepareReceiptAssets();
      const doc = pdf.buildReceiptPdf(model, labels, assets);
      const fileName = pdf.receiptFileName(entry?.entry_number, entry?.local_id ?? 'receipt');
      const result = await shareReceiptPdf(doc, fileName);
      if (result === 'cancelled') {
        status = labels.page.cancelled;
      } else {
        await recordPrint();
        status = result === 'saved' ? labels.page.saved : null;
      }
    } catch (cause) {
      const { ReceiptFontUnavailableError } = await import('$lib/receipts/pdf');
      error =
        cause instanceof ReceiptFontUnavailableError
          ? labels.page.fontUnavailable
          : cause instanceof Error
            ? cause.message
            : labels.page.failed;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{labels.page.heading} — {entry?.entry_number ?? entry?.local_id ?? ''}</title>
</svelte:head>

<div class="mx-auto flex max-w-2xl flex-col gap-4 p-4">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h1 class="text-xl font-bold text-[var(--ink)]">{labels.page.heading}</h1>
    <a class="text-sm text-[var(--muted)] underline" href="/ledger">{labels.page.backToLedger}</a>
  </div>

  {#if !entry}
    <p class="text-sm text-[var(--muted)]">—</p>
  {:else}
    <!-- A5 preview. The PDF is built from the same model, so what prints is what is here. -->
    <div
      class="receipt-sheet rounded-xl border border-[var(--pearl-border)] bg-white p-6 text-[var(--ink)]"
    >
      <div class="text-center">
        <p class="text-lg font-bold">{model?.legalName ?? centerName}</p>
        {#if model?.address}<p class="text-xs text-[var(--muted)]">{model.address}</p>{/if}
        <p class="mt-3 text-base font-semibold">{labels.bn.title}</p>
        <p class="text-[11px] uppercase tracking-wide text-[var(--muted)]">{labels.title}</p>
      </div>

      <hr class="my-3 border-black/10" />

      <dl class="flex flex-col gap-2">
        {#each model?.rows ?? [] as row (row.key)}
          <div class="flex items-baseline justify-between gap-3">
            <dt class="text-[11px] leading-tight text-[var(--muted)]">
              <span class="block text-sm text-[var(--ink)]">{labels.bn.labels[row.key]}</span>
              {labels.labels[row.key]}
            </dt>
            <dd class={row.emphasis ? 'text-base font-bold' : 'font-medium'}>
              {row.value}
            </dd>
          </div>
        {/each}
      </dl>

      <p class="mt-3 text-center text-xs text-[var(--muted)]">
        <span class="block">{labels.bn.inclusiveNote}</span>
        {labels.inclusiveNote}
      </p>

      {#if model?.pendingNumber}
        <p class="mt-3 text-[11px] text-[var(--muted)]">{labels.pendingNumber}</p>
      {/if}

      {#if priorPrints > 0}
        <p
          class="mt-3 rounded border border-black/20 px-2 py-1 text-center text-xs font-bold uppercase"
        >
          {labels.bn.duplicate} · {labels.duplicate}
        </p>
      {/if}

      {#if entry.status === 'voided'}
        <p
          class="mt-3 rounded border border-black/40 px-2 py-2 text-center text-lg font-bold uppercase"
        >
          {labels.bn.void} · {labels.void}
        </p>
      {/if}
    </div>

    <div class="flex flex-col gap-2">
      <Button variant="default" class="w-full" onclick={handleShare} disabled={busy}>
        {busy ? labels.page.sharing : labels.page.share}
      </Button>
      {#if priorPrints > 0}
        <p class="text-xs text-[var(--muted)]">{labels.page.printedOnce}</p>
      {/if}
      {#if status}<p class="text-xs text-[var(--muted)]">{status}</p>{/if}
      {#if error}<p role="alert" class="text-xs text-red-600">{error}</p>{/if}
    </div>

    <p class="text-center text-xs text-[var(--muted)]">
      {entry.entry_date} · {model?.centerName}
    </p>
  {/if}
</div>
