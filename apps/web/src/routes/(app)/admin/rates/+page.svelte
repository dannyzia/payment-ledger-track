<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { formatPoishaToBdt, parseBdtToPoisha } from '@clt/shared';
  import { mulBp } from '@clt/calc';
  import { messages } from '$lib/i18n/messages';

  /**
   * CLT-T-105 (plan 024 §7 step 9): the per-head fee table inside the draft. Amounts are
   * entered in BDT and stored as integer poisha; a draft cannot publish until every active
   * head has a row, which the database enforces with `422 fee_head_rates_incomplete`.
   */
  interface FeeHeadRateItem {
    fee_head_id: string;
    fee_head_code?: string;
    fee_head_name?: string;
    kind?: string;
    amount_poisha: string;
    vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vat_bp: number;
    vat_poisha: string;
    commission_bp: number;
  }

  interface FeeHeadRateRow {
    fee_head_id: string;
    code: string;
    name: string;
    kind: string;
    amountInput: string;
    vatMode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vatBp: number;
    vatAmountInput: string;
    commissionPctInput: string;
  }

  interface FeeHeadItem {
    id: string;
    code: string;
    name: string;
    kind: string;
    active: boolean;
    sort_order: number;
  }

  interface MethodRateItem {
    payment_method_id: string;
    code: string;
    name: string;
    fee_bp: number;
    charges_borne_by: 'business' | 'customer';
  }

  interface RateProfileView {
    id: string;
    version: number;
    effective_from: string;
    vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vat_bp: number;
    commission_base: 'gross_minus_vat' | 'gross';
    commission_bp: number;
    note?: string;
    method_rates: MethodRateItem[];
    fee_head_rates?: FeeHeadRateItem[];
  }

  let publishedProfile = $state<RateProfileView | null>(null);
  let draftProfile = $state<RateProfileView | null>(null);
  let methods = $state<{ id: string; code: string; name: string }[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- read in template via svelte compile (CLT-D-013)
  let loading = $state(true);
  let saving = $state(false);
  let publishing = $state(false);
  let showPublishModal = $state(false);
  let errorMessage = $state('');

  // Draft editing state
  function getDhakaToday(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
  }
  let effectiveFrom = $state(getDhakaToday());
  // Profile-level VAT defaults are kept as stored (no dropdown is shown). Fee-head VAT
  // is edited as amounts per head; percent-mode heads stay percent and render read-only.
  let vatMode = $state<'manual' | 'percent_of_gross' | 'percent_inclusive'>('manual');
  let vatBp = $state(0);
  let commissionBase = $state<'gross_minus_vat' | 'gross'>('gross_minus_vat');
  let commissionPctInput = $state('42');
  let draftNote = $state('');
  let methodRatesList = $state<MethodRateItem[]>([]);
  let feeHeadRows = $state<FeeHeadRateRow[]>([]);
  let activeHeads = $state<FeeHeadItem[]>([]);

  // Computed total deductions
  let maxMethodCharge = $derived(
    methodRatesList.length > 0 ? Math.max(...methodRatesList.map((m) => m.fee_bp)) : 0,
  );
  // Basis points must be whole numbers in 0..10000; an empty number input binds undefined.
  function isValidBp(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10000;
  }
  // A percent input carries up to 2 decimals; hundredths of a percent are basis points.
  function parseCommissionPct(value: string): number | null {
    try {
      const bp = Number(parseBdtToPoisha(value));
      return Number.isInteger(bp) && bp >= 0 && bp <= 10000 ? bp : null;
    } catch {
      return null;
    }
  }
  function bpToPct(bp: number): string {
    return (bp / 100).toFixed(2).replace(/\.?0+$/, '');
  }
  let commissionBp = $derived(parseCommissionPct(commissionPctInput) ?? 0);
  let commissionPctInvalid = $derived(parseCommissionPct(commissionPctInput) === null);
  let methodRatesInvalid = $derived(methodRatesList.some((m) => !isValidBp(m.fee_bp)));
  let ratesInvalid = $derived(commissionPctInvalid || methodRatesInvalid);

  // Loaded inputs carry the taka sign and group separators from formatPoishaToBdt.
  function parsePanelMoney(value: string): bigint {
    return parseBdtToPoisha(value.replace(/৳/g, '').replace(/,/g, '').trim());
  }
  function validMoneyInput(value: string): boolean {
    if (!value.trim()) return false;
    try {
      return parsePanelMoney(value) >= 0n;
    } catch {
      return false;
    }
  }

  let feeHeadsInvalid = $derived(
    feeHeadRows.some(
      (row) =>
        !validMoneyInput(row.amountInput) ||
        (row.vatMode === 'manual' ? !validMoneyInput(row.vatAmountInput) : !isValidBp(row.vatBp)) ||
        parseCommissionPct(row.commissionPctInput) === null,
    ),
  );

  function rowGrossPoisha(row: FeeHeadRateRow): bigint | null {
    if (row.vatMode !== 'manual' || !validMoneyInput(row.amountInput)) return null;
    if (!validMoneyInput(row.vatAmountInput)) return null;
    try {
      return parsePanelMoney(row.amountInput) + parsePanelMoney(row.vatAmountInput);
    } catch {
      return null;
    }
  }
  function rowCommissionPoisha(row: FeeHeadRateRow): bigint | null {
    const bp = parseCommissionPct(row.commissionPctInput);
    if (bp === null || !validMoneyInput(row.amountInput)) return null;
    try {
      return mulBp(parsePanelMoney(row.amountInput), bp);
    } catch {
      return null;
    }
  }
  function formatPoishaOrDash(value: bigint | null): string {
    return value === null ? '—' : formatPoishaToBdt(value);
  }
  function vatModeLabel(mode: FeeHeadRateRow['vatMode']): string {
    return mode === 'percent_of_gross'
      ? messages.rates.percentOfGross
      : mode === 'percent_inclusive'
        ? messages.rates.percentInclusive
        : messages.rates.vatBdt;
  }
  // Every active head must appear, or publication is refused by the database.
  let feeHeadsIncomplete = $derived(
    feeHeadRows.length === 0 || feeHeadRows.length < activeHeads.filter((h) => h.active).length,
  );

  function buildFeeRows(
    heads: FeeHeadItem[],
    draftRates: FeeHeadRateItem[] | undefined,
    publishedRates: FeeHeadRateItem[] | undefined,
  ): FeeHeadRateRow[] {
    return heads
      .filter((head) => head.active)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((head) => {
        const rate =
          draftRates?.find((row) => row.fee_head_id === head.id) ??
          publishedRates?.find((row) => row.fee_head_id === head.id);
        return {
          fee_head_id: head.id,
          code: head.code,
          name: head.name,
          kind: head.kind,
          amountInput: rate ? formatPoishaToBdt(BigInt(rate.amount_poisha)) : '',
          vatMode: rate?.vat_mode ?? 'manual',
          vatBp: rate?.vat_bp ?? 0,
          vatAmountInput: rate ? formatPoishaToBdt(BigInt(rate.vat_poisha)) : '0.00',
          commissionPctInput: bpToPct(rate?.commission_bp ?? 0),
        };
      });
  }
  let totalDeductionsBp = $derived(
    (vatMode === 'manual' ? 0 : vatBp) + commissionBp + maxMethodCharge,
  );
  let exceeds100Percent = $derived(ratesInvalid || totalDeductionsBp > 10000);
  let cannotPublish = $derived(
    exceeds100Percent || ratesInvalid || feeHeadsInvalid || feeHeadsIncomplete,
  );

  async function loadData() {
    loading = true;
    errorMessage = '';
    try {
      const [ratesRes, methodsRes, catalogRes] = await Promise.all([
        authFetch('/api/v1/admin/rates/draft'),
        authFetch('/api/v1/admin/methods'),
        authFetch('/api/v1/fees/catalog'),
      ]);

      if (catalogRes.ok) {
        const cData = await catalogRes.json();
        activeHeads = cData.feeHeads ?? [];
      }

      if (methodsRes.ok) {
        const mData = await methodsRes.json();
        methods = mData.methods ?? [];
      }

      if (ratesRes.ok) {
        const rData = await ratesRes.json();
        publishedProfile = rData.published;
        draftProfile = rData.draft;

        feeHeadRows = buildFeeRows(
          activeHeads,
          draftProfile?.fee_head_rates,
          publishedProfile?.fee_head_rates,
        );

        if (draftProfile) {
          effectiveFrom = draftProfile.effective_from;
          vatMode = draftProfile.vat_mode;
          vatBp = draftProfile.vat_bp;
          commissionBase = draftProfile.commission_base;
          commissionPctInput = bpToPct(draftProfile.commission_bp);
          draftNote = draftProfile.note ?? '';
          methodRatesList = draftProfile.method_rates ?? [];
        } else if (publishedProfile) {
          effectiveFrom = getDhakaToday();
          vatMode = publishedProfile.vat_mode;
          vatBp = publishedProfile.vat_bp;
          commissionBase = publishedProfile.commission_base;
          commissionPctInput = bpToPct(publishedProfile.commission_bp);
          draftNote = '';
          methodRatesList = publishedProfile.method_rates.map((mr) => ({ ...mr }));
        } else {
          methodRatesList = methods.map((m) => ({
            payment_method_id: m.id,
            code: m.code,
            name: m.name,
            fee_bp: 150,
            charges_borne_by: 'business',
          }));
        }
      }
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function saveDraft() {
    if (exceeds100Percent) {
      errorMessage =
        'Total deductions exceed 100% (10,000 basis points). Adjust rates before saving.';
      return;
    }
    if (feeHeadsInvalid) {
      errorMessage = 'Enter a valid amount, VAT and commission for every fee head.';
      return;
    }

    saving = true;
    errorMessage = '';
    try {
      const payload = {
        draftId: draftProfile?.id,
        effectiveFrom,
        vat: { mode: vatMode, rateBp: vatBp },
        commission: { rateBp: commissionBp, base: commissionBase },
        methodRates: methodRatesList.map((m) => ({
          payment_method_id: m.payment_method_id,
          fee_bp: m.fee_bp,
          charges_borne_by: m.charges_borne_by,
        })),
        feeHeadRates: feeHeadRows.map((row) => {
          const commissionBpValue = parseCommissionPct(row.commissionPctInput) ?? 0;
          if (row.vatMode === 'manual') {
            return {
              fee_head_id: row.fee_head_id,
              amount_poisha: parsePanelMoney(row.amountInput).toString(),
              vat_mode: 'manual' as const,
              vat_bp: 0,
              vat_poisha: parsePanelMoney(row.vatAmountInput).toString(),
              commission_bp: commissionBpValue,
            };
          }
          // Stored percent-mode heads keep their mode and rate untouched; only Amount and
          // Commission are editable for them.
          return {
            fee_head_id: row.fee_head_id,
            amount_poisha: parsePanelMoney(row.amountInput).toString(),
            vat_mode: row.vatMode,
            vat_bp: row.vatBp,
            vat_poisha: '0',
            commission_bp: commissionBpValue,
          };
        }),
        note: draftNote || undefined,
      };

      const res = await authFetch('/api/v1/admin/rates/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || err.error || 'Failed to save draft');
      }

      await loadData();
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      saving = false;
    }
  }

  async function publishDraft() {
    if (!draftProfile?.id) return;
    publishing = true;
    errorMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/rates/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId: draftProfile.id }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || err.error || 'Failed to publish profile');
      }

      showPublishModal = false;
      await loadData();
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      publishing = false;
    }
  }

  onMount(loadData);
</script>

<div class="p-6 max-w-5xl mx-auto w-full">
  <CouponHead
    tab="Admin"
    title="Rate Profiles & Rules"
    subtitle="Configure versioned financial deductions, VAT modes, and channel charges."
  />

  <div class="mb-6 flex items-center justify-end gap-3">
    <div class="flex gap-3">
      <Button
        variant="default"
        onclick={saveDraft}
        disabled={saving || exceeds100Percent || ratesInvalid || feeHeadsInvalid}
      >
        {saving ? 'Saving...' : 'Save Draft'}
      </Button>
      {#if draftProfile}
        <Button
          variant="commission"
          onclick={() => (showPublishModal = true)}
          disabled={publishing || cannotPublish}
        >
          Publish Profile
        </Button>
      {/if}
    </div>
  </div>

  {#if errorMessage}
    <div class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
      {errorMessage}
    </div>
  {/if}

  {#if exceeds100Percent}
    <div
      class="mb-6 p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 text-sm flex items-center justify-between"
    >
      <div>
        <span class="font-semibold">Deduction Boundary Violation:</span> Total deductions equal {(
          totalDeductionsBp / 100
        ).toFixed(2)}%, which exceeds 100.00%. Entries cannot yield negative merchant net.
      </div>
      <Chip variant="default" class="bg-amber-500/20 text-amber-900 border border-amber-500/30"
        >{(totalDeductionsBp / 100).toFixed(2)}%</Chip
      >
    </div>
  {/if}

  <!-- Active Published Profile Summary -->
  {#if publishedProfile}
    <Card class="p-5 mb-8 border-l-4 border-l-[var(--c-commission)]">
      <div class="flex items-center justify-between mb-4">
        <div>
          <span class="text-xs font-semibold text-[var(--c-commission)] uppercase tracking-wider"
            >Active Published Profile</span
          >
          <h2 class="text-lg font-bold text-[var(--ink)]">
            Version {publishedProfile.version} (Effective: {publishedProfile.effective_from})
          </h2>
        </div>
        <Chip variant="commission">Published</Chip>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
        <div>
          <span class="text-[var(--muted)] block">VAT Mode</span>
          <span class="font-semibold capitalize text-[var(--ink)]"
            >{publishedProfile.vat_mode.replace('_', ' ')}</span
          >
        </div>
        <div>
          <span class="text-[var(--muted)] block">VAT Rate</span>
          <span class="font-semibold text-[var(--ink)]">{publishedProfile.vat_bp / 100}%</span>
        </div>
        <div>
          <span class="text-[var(--muted)] block">Commission</span>
          <span class="font-semibold text-[var(--ink)]"
            >{publishedProfile.commission_bp / 100}% ({publishedProfile.commission_base})</span
          >
        </div>
        <div>
          <span class="text-[var(--muted)] block">Channels Configured</span>
          <span class="font-semibold text-[var(--ink)]"
            >{publishedProfile.method_rates.length} methods</span
          >
        </div>
      </div>
    </Card>
  {/if}

  <!-- Draft Profile Editor Form -->
  <Card class="p-6">
    <div
      class="flex items-center justify-between border-b border-black/10 dark:border-white/10 pb-4 mb-6"
    >
      <div>
        <h2 class="text-lg font-semibold text-[var(--ink)]">Draft Rate Profile</h2>
        <p class="text-xs text-[var(--muted)]">
          Updates take effect on or after the effective date once published.
        </p>
      </div>
      <Chip variant="default">{draftProfile ? 'Draft in Progress' : 'New Draft'}</Chip>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
      <div>
        <label
          for="effective-date"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2"
          >Effective Date (Asia/Dhaka)</label
        >
        <input
          id="effective-date"
          type="date"
          bind:value={effectiveFrom}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
        <p class="text-[11px] text-[var(--muted)] mt-1">
          Must be today or in the future; past dates will be rejected upon publishing.
        </p>
      </div>

      <div>
        <label
          for="comm-pct-input"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2"
          >{messages.rates.defaultCommissionPct}</label
        >
        <input
          id="comm-pct-input"
          type="text"
          inputmode="decimal"
          bind:value={commissionPctInput}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
        />
        {#if commissionPctInvalid}
          <p class="mt-1 text-xs text-red-600 dark:text-red-400">
            Enter a percentage between 0 and 100 with up to 2 decimal places.
          </p>
        {/if}
      </div>

      <div>
        <label
          for="comm-base-select"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2"
          >Commission Base</label
        >
        <select
          id="comm-base-select"
          bind:value={commissionBase}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="gross_minus_vat">Gross Minus VAT (Standard)</option>
          <option value="gross">Gross Total</option>
        </select>
      </div>

      <div>
        <label
          for="draft-note-input"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2"
          >Draft Revision Note (Optional)</label
        >
        <input
          id="draft-note-input"
          type="text"
          placeholder="e.g. Q4 Updated Gateway Rates"
          bind:value={draftNote}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>
    </div>

    <!-- Fee Head Rates Table (CLT-T-105, plan 024 §7 step 9) -->
    <div class="mt-8 border-t border-black/10 dark:border-white/10 pt-6">
      <h3 class="text-sm font-bold text-[var(--ink)] mb-1">{messages.rates.feeHeadsTitle}</h3>
      <p class="text-[11px] text-[var(--muted)] mb-4">
        A fee entry takes its amount, VAT and commission from its head. A draft cannot publish until
        every active head has a row.
      </p>
      {#if feeHeadRows.length === 0}
        <p class="text-xs text-[var(--muted)]">
          No fee heads found. Reload once the connection is back.
        </p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="border-b border-black/10 dark:border-white/10 text-[var(--muted)]">
              <tr>
                <th class="py-2 px-3 font-semibold">{messages.rates.feeHead}</th>
                <th class="py-2 px-3 font-semibold">{messages.rates.amountBdt}</th>
                <th class="py-2 px-3 font-semibold">{messages.rates.vatBdt}</th>
                <th class="py-2 px-3 font-semibold">{messages.rates.gross}</th>
                <th class="py-2 px-3 font-semibold">{messages.rates.commissionPct}</th>
                <th class="py-2 px-3 font-semibold">{messages.rates.commissionBdt}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each feeHeadRows as row (row.fee_head_id)}
                <tr>
                  <td class="py-3 px-3 font-medium text-[var(--ink)]">
                    {row.name} <span class="font-mono text-[var(--muted)]">({row.code})</span>
                  </td>
                  <td class="py-3 px-3">
                    <input
                      type="text"
                      inputmode="decimal"
                      aria-label={`Amount in BDT for ${row.name}`}
                      bind:value={row.amountInput}
                      class="w-28 px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                    />
                  </td>
                  <td class="py-3 px-3">
                    {#if row.vatMode === 'manual'}
                      <input
                        type="text"
                        inputmode="decimal"
                        aria-label={`VAT amount in BDT for ${row.name}`}
                        bind:value={row.vatAmountInput}
                        class="w-24 px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                      />
                    {:else}
                      <span
                        class="font-mono text-[var(--muted)] whitespace-nowrap"
                        data-testid="vat-readonly"
                        aria-label={`VAT for ${row.name}`}
                      >
                        {vatModeLabel(row.vatMode)}: {bpToPct(row.vatBp)}%
                      </span>
                    {/if}
                  </td>
                  <td class="py-3 px-3 font-mono tabular-nums text-[var(--ink)]">
                    {formatPoishaOrDash(rowGrossPoisha(row))}
                  </td>
                  <td class="py-3 px-3">
                    <input
                      type="text"
                      inputmode="decimal"
                      aria-label={`Commission percent for ${row.name}`}
                      bind:value={row.commissionPctInput}
                      class="w-24 px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                    />
                  </td>
                  <td class="py-3 px-3 font-mono tabular-nums text-[var(--muted)]">
                    {formatPoishaOrDash(rowCommissionPoisha(row))}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if feeHeadsInvalid}
          <p class="mt-2 text-xs text-red-600 dark:text-red-400">
            Enter a valid amount, VAT and commission for every fee head.
          </p>
        {/if}
      {/if}
    </div>

    <!-- Payment Method Rates Table -->
    <div class="mt-8 border-t border-black/10 dark:border-white/10 pt-6">
      <h3 class="text-sm font-bold text-[var(--ink)] mb-4">Payment Method Charges & Liability</h3>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="border-b border-black/10 dark:border-white/10 text-[var(--muted)]">
            <tr>
              <th class="py-2 px-3 font-semibold">Channel</th>
              <th class="py-2 px-3 font-semibold">Charge (Basis Points)</th>
              <th class="py-2 px-3 font-semibold">Percentage</th>
              <th class="py-2 px-3 font-semibold">Charges Borne By</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-black/5 dark:divide-white/5">
            {#each methodRatesList as mr}
              <tr>
                <td class="py-3 px-3 font-medium text-[var(--ink)]">
                  {mr.name} <span class="font-mono text-[var(--muted)]">({mr.code})</span>
                </td>
                <td class="py-3 px-3">
                  <input
                    type="number"
                    min="0"
                    max="10000"
                    aria-label={`Fee in basis points for ${mr.name}`}
                    bind:value={mr.fee_bp}
                    class="w-28 px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                  />
                </td>
                <td class="py-3 px-3 font-mono text-[var(--muted)]">
                  {(mr.fee_bp / 100).toFixed(2)}%
                </td>
                <td class="py-3 px-3">
                  <select
                    bind:value={mr.charges_borne_by}
                    aria-label={`Charges borne by for ${mr.name}`}
                    class="px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs"
                  >
                    <option value="business">Business Borne</option>
                    <option value="customer">Customer Borne</option>
                  </select>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  </Card>
</div>

<!-- Publish Confirmation Modal -->
<Modal
  bind:open={showPublishModal}
  title="Confirm Rate Profile Publication"
  onclose={() => (showPublishModal = false)}
>
  <div class="space-y-4">
    <p class="text-sm text-[var(--ink)]">
      Publishing this rate profile will make it immutable and effective starting <strong
        class="font-mono">{effectiveFrom}</strong
      >.
    </p>
    <div
      class="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-800 space-y-1"
    >
      <p class="font-semibold">Immutability Notice:</p>
      <p>• Published profiles cannot be edited, deleted, or backdated.</p>
      <p>• Historical entries will NOT be retroactively recalculated.</p>
      <p>• Offline entries using older rates will be audited upon sync.</p>
    </div>
    <div class="flex justify-end gap-3 pt-4">
      <Button variant="default" onclick={() => (showPublishModal = false)}>Cancel</Button>
      <Button variant="commission" onclick={publishDraft} disabled={publishing || cannotPublish}>
        {publishing ? 'Publishing...' : 'Confirm Publication'}
      </Button>
    </div>
  </div>
</Modal>
