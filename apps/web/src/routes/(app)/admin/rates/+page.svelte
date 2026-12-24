<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import {
    formatPoishaToBdt,
    parseBdtToPoisha,
    parsePercentToBp,
    formatBpToPercent,
  } from '@clt/shared';
  import { mulBp, roundHalfUp } from '@clt/calc';
  import { messages } from '$lib/i18n/messages';

  /**
   * CLT-D-062 (CLT-T-193): every center owns its own Commission, VAT and Payment
   * Method Charge. Each is entered as EITHER a fixed BDT amount OR a percentage.
   * Entering an amount clears the percentage and entering a percentage clears the
   * amount, so a component is never both (Hard Rule 2: integer poisha or integer bp).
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
    commission_mode?: 'percent' | 'fixed';
    commission_bp: number;
    commission_poisha?: string;
  }

  interface FeeHeadRateRow {
    fee_head_id: string;
    code: string;
    name: string;
    kind: string;
    amountInput: string;
    vatPercentMode: 'percent_of_gross' | 'percent_inclusive';
    vatRateInput: string;
    vatAmountInput: string;
    commissionRateInput: string;
    commissionAmountInput: string;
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
    charge_mode?: 'percent' | 'fixed';
    charge_poisha?: string;
    charges_borne_by: 'business' | 'customer';
  }

  interface MethodRateRow {
    payment_method_id: string;
    code: string;
    name: string;
    amountInput: string;
    rateInput: string;
    charges_borne_by: 'business' | 'customer';
  }

  interface RateProfileView {
    id: string;
    version: number;
    effective_from: string;
    vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vat_bp: number;
    vat_poisha?: string;
    commission_base: 'gross_minus_vat' | 'gross';
    commission_bp: number;
    commission_mode?: 'percent' | 'fixed';
    commission_poisha?: string;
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

  function getDhakaToday(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
  }
  let effectiveFrom = $state(getDhakaToday());
  let draftNote = $state('');

  // Profile-level VAT: Amount (BDT) OR Rate (%).
  let vatAmountInput = $state('0.00');
  let vatRateInput = $state('');
  let vatPercentMode = $state<'percent_of_gross' | 'percent_inclusive'>('percent_of_gross');

  // Profile-level Commission: Amount (BDT) OR Rate (%).
  let commissionAmountInput = $state('0.00');
  let commissionRateInput = $state('');
  let commissionBase = $state<'gross_minus_vat' | 'gross'>('gross_minus_vat');

  let methodRatesList = $state<MethodRateRow[]>([]);
  let feeHeadRows = $state<FeeHeadRateRow[]>([]);
  let activeHeads = $state<FeeHeadItem[]>([]);

  function stripMoney(value: string): string {
    return value.replace(/৳/g, '').replace(/,/g, '').trim();
  }
  function tryMoney(value: string): bigint | null {
    const clean = stripMoney(value);
    if (!clean) return null;
    try {
      const amount = parseBdtToPoisha(clean);
      return amount >= 0n ? amount : null;
    } catch {
      return null;
    }
  }
  function tryPct(value: string): number | null {
    const clean = value.trim();
    if (!clean) return null;
    try {
      return parsePercentToBp(clean);
    } catch {
      return null;
    }
  }
  // Profile VAT/commission derived modes from the non-empty input.
  const vatIsPercent = $derived(vatRateInput.trim() !== '');
  const profileVatBp = $derived(vatIsPercent ? tryPct(vatRateInput) : 0);
  const profileCommissionIsPercent = $derived(commissionRateInput.trim() !== '');
  const profileCommissionBp = $derived(
    profileCommissionIsPercent ? tryPct(commissionRateInput) : 0,
  );

  const methodRowsInvalid = $derived(
    methodRatesList.some((m) =>
      m.rateInput.trim() !== '' ? tryPct(m.rateInput) === null : tryMoney(m.amountInput) === null,
    ),
  );
  const profileRatesInvalid = $derived(
    (vatIsPercent ? profileVatBp === null : tryMoney(vatAmountInput) === null) ||
      (profileCommissionIsPercent
        ? profileCommissionBp === null
        : tryMoney(commissionAmountInput) === null),
  );

  let maxMethodChargePct = $derived.by(() => {
    let max = 0;
    for (const m of methodRatesList) {
      if (m.rateInput.trim() !== '') {
        const bp = tryPct(m.rateInput);
        if (bp !== null) max = Math.max(max, bp);
      }
    }
    return max;
  });

  let totalDeductionsBp = $derived(
    (vatIsPercent ? (profileVatBp ?? 0) : 0) +
      (profileCommissionIsPercent ? (profileCommissionBp ?? 0) : 0) +
      maxMethodChargePct,
  );
  let exceeds100Percent = $derived(totalDeductionsBp > 10000);

  function rowVatInvalid(row: FeeHeadRateRow): boolean {
    return row.vatRateInput.trim() === ''
      ? tryMoney(row.vatAmountInput) === null
      : tryPct(row.vatRateInput) === null;
  }
  function rowCommissionInvalid(row: FeeHeadRateRow): boolean {
    return row.commissionRateInput.trim() === ''
      ? tryMoney(row.commissionAmountInput) === null
      : tryPct(row.commissionRateInput) === null;
  }

  function rowBaseAndVat(row: FeeHeadRateRow): { gross: bigint; vat: bigint } | null {
    const base = tryMoney(row.amountInput);
    if (base === null) return null;
    if (row.vatRateInput.trim() === '') {
      const vat = tryMoney(row.vatAmountInput);
      if (vat === null) return null;
      return { gross: base + vat, vat };
    }
    const bp = tryPct(row.vatRateInput);
    if (bp === null) return null;
    if (row.vatPercentMode === 'percent_inclusive') {
      const gross = base;
      const baseExVat = roundHalfUp(gross * 10000n, 10000n + BigInt(bp));
      return { gross, vat: gross - baseExVat };
    }
    if (bp >= 10000) return null;
    const gross = roundHalfUp(base * 10000n, 10000n - BigInt(bp));
    return { gross, vat: mulBp(gross, bp) };
  }

  function rowGrossPoisha(row: FeeHeadRateRow): bigint | null {
    return rowBaseAndVat(row)?.gross ?? null;
  }
  function rowCommissionPoisha(row: FeeHeadRateRow): bigint | null {
    const amounts = rowBaseAndVat(row);
    if (!amounts) return null;
    if (row.commissionRateInput.trim() === '') {
      return tryMoney(row.commissionAmountInput);
    }
    const bp = tryPct(row.commissionRateInput);
    if (bp === null) return null;
    const commBase = commissionBase === 'gross' ? amounts.gross : amounts.gross - amounts.vat;
    return mulBp(commBase, bp);
  }
  function formatPoishaOrDash(value: bigint | null): string {
    return value === null ? '—' : formatPoishaToBdt(value);
  }

  let feeHeadsInvalid = $derived(
    feeHeadRows.some(
      (row) =>
        tryMoney(row.amountInput) === null || rowVatInvalid(row) || rowCommissionInvalid(row),
    ),
  );
  // Every active head must appear, or publication is refused by the database.
  let feeHeadsIncomplete = $derived(
    feeHeadRows.length === 0 || feeHeadRows.length < activeHeads.filter((h) => h.active).length,
  );
  let ratesInvalid = $derived(profileRatesInvalid || methodRowsInvalid);
  let cannotPublish = $derived(
    exceeds100Percent || ratesInvalid || feeHeadsInvalid || feeHeadsIncomplete,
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
        const vatIsManual = !rate || rate.vat_mode === 'manual';
        const commMode = rate?.commission_mode ?? 'percent';
        return {
          fee_head_id: head.id,
          code: head.code,
          name: head.name,
          kind: head.kind,
          amountInput: rate ? formatPoishaToBdt(BigInt(rate.amount_poisha)) : '',
          vatPercentMode:
            rate?.vat_mode === 'percent_inclusive' ? 'percent_inclusive' : 'percent_of_gross',
          vatRateInput: rate && !vatIsManual ? formatBpToPercent(rate.vat_bp) : '',
          vatAmountInput: rate && vatIsManual ? formatPoishaToBdt(BigInt(rate.vat_poisha)) : '0.00',
          commissionRateInput:
            rate && commMode === 'percent' ? formatBpToPercent(rate.commission_bp) : '',
          commissionAmountInput:
            rate && commMode === 'fixed'
              ? formatPoishaToBdt(BigInt(rate.commission_poisha ?? '0'))
              : '0.00',
        };
      });
  }

  function buildMethodRows(
    source: MethodRateItem[],
    fallbackMethods: { id: string; code: string; name: string }[],
  ): MethodRateRow[] {
    const rows: MethodRateRow[] = [];
    const seen = new Set<string>();
    for (const mr of source) {
      seen.add(mr.payment_method_id);
      const mode = mr.charge_mode ?? 'percent';
      rows.push({
        payment_method_id: mr.payment_method_id,
        code: mr.code,
        name: mr.name,
        rateInput: mode === 'percent' ? formatBpToPercent(mr.fee_bp) : '',
        amountInput: mode === 'fixed' ? formatPoishaToBdt(BigInt(mr.charge_poisha ?? '0')) : '0.00',
        charges_borne_by: mr.charges_borne_by === 'customer' ? 'customer' : 'business',
      });
    }
    // Include methods that exist in the center but are not yet in the draft/published set.
    for (const m of fallbackMethods) {
      if (seen.has(m.id)) continue;
      rows.push({
        payment_method_id: m.id,
        code: m.code,
        name: m.name,
        rateInput: '0',
        amountInput: '0.00',
        charges_borne_by: 'business',
      });
    }
    return rows;
  }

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

        const source = draftProfile ?? publishedProfile;
        if (draftProfile) {
          effectiveFrom = draftProfile.effective_from;
          draftNote = draftProfile.note ?? '';
        } else {
          effectiveFrom = getDhakaToday();
          draftNote = '';
        }

        if (source) {
          if (source.vat_mode === 'manual') {
            vatRateInput = '';
            vatAmountInput = formatPoishaToBdt(BigInt(source.vat_poisha ?? '0'));
            vatPercentMode = 'percent_of_gross';
          } else {
            vatAmountInput = '';
            vatRateInput = formatBpToPercent(source.vat_bp);
            vatPercentMode = source.vat_mode;
          }
          commissionBase = source.commission_base;
          const commMode = source.commission_mode ?? 'percent';
          if (commMode === 'fixed') {
            commissionRateInput = '';
            commissionAmountInput = formatPoishaToBdt(BigInt(source.commission_poisha ?? '0'));
          } else {
            commissionAmountInput = '';
            commissionRateInput = formatBpToPercent(source.commission_bp);
          }
          methodRatesList = buildMethodRows(source.method_rates ?? [], []);
        } else {
          vatRateInput = '';
          vatAmountInput = '0.00';
          vatPercentMode = 'percent_of_gross';
          commissionBase = 'gross_minus_vat';
          commissionRateInput = '0';
          commissionAmountInput = '';
          methodRatesList = buildMethodRows([], methods);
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
      errorMessage = 'Total deductions exceed 100%. Adjust rates before saving.';
      return;
    }
    if (ratesInvalid || feeHeadsInvalid) {
      errorMessage = 'Enter a valid amount or percentage for every rate.';
      return;
    }

    saving = true;
    errorMessage = '';
    try {
      const vatIsManual = vatRateInput.trim() === '';
      const vatBp = vatIsManual ? 0 : (tryPct(vatRateInput) ?? 0);
      const vatPoisha = vatIsManual ? (tryMoney(vatAmountInput) ?? 0n).toString() : '0';

      const commIsFixed = commissionRateInput.trim() === '';
      const commBp = commIsFixed ? 0 : (tryPct(commissionRateInput) ?? 0);
      const commPoisha = commIsFixed ? (tryMoney(commissionAmountInput) ?? 0n).toString() : '0';

      const payload = {
        draftId: draftProfile?.id,
        effectiveFrom,
        vat: {
          mode: vatIsManual ? 'manual' : vatPercentMode,
          rateBp: vatBp,
          amountPoisha: vatPoisha,
        },
        commission: {
          mode: commIsFixed ? 'fixed' : 'percent',
          rateBp: commBp,
          amountPoisha: commPoisha,
          base: commissionBase,
        },
        methodRates: methodRatesList.map((m) => {
          const isPercent = m.rateInput.trim() !== '';
          return {
            payment_method_id: m.payment_method_id,
            charge_mode: isPercent ? 'percent' : 'fixed',
            fee_bp: isPercent ? (tryPct(m.rateInput) ?? 0) : 0,
            charge_poisha: isPercent ? '0' : (tryMoney(m.amountInput) ?? 0n).toString(),
            charges_borne_by: m.charges_borne_by,
          };
        }),
        feeHeadRates: feeHeadRows.map((row) => {
          const vatIsPercent = row.vatRateInput.trim() !== '';
          const commIsPercent = row.commissionRateInput.trim() !== '';
          return {
            fee_head_id: row.fee_head_id,
            amount_poisha: (tryMoney(row.amountInput) ?? 0n).toString(),
            vat_mode: vatIsPercent ? row.vatPercentMode : ('manual' as const),
            vat_bp: vatIsPercent ? (tryPct(row.vatRateInput) ?? 0) : 0,
            vat_poisha: vatIsPercent ? '0' : (tryMoney(row.vatAmountInput) ?? 0n).toString(),
            commission_mode: commIsPercent ? 'percent' : 'fixed',
            commission_bp: commIsPercent ? (tryPct(row.commissionRateInput) ?? 0) : 0,
            commission_poisha: commIsPercent
              ? '0'
              : (tryMoney(row.commissionAmountInput) ?? 0n).toString(),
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

  function publishedVatText(profile: RateProfileView): string {
    return profile.vat_mode === 'manual'
      ? formatPoishaToBdt(BigInt(profile.vat_poisha ?? '0'))
      : `${formatBpToPercent(profile.vat_bp)}%`;
  }
  function publishedCommissionText(profile: RateProfileView): string {
    if ((profile.commission_mode ?? 'percent') === 'fixed') {
      return formatPoishaToBdt(BigInt(profile.commission_poisha ?? '0'));
    }
    return `${formatBpToPercent(profile.commission_bp)}% (${profile.commission_base})`;
  }

  onMount(loadData);
</script>

<div class="p-6 max-w-6xl mx-auto w-full">
  <CouponHead
    tab="Admin"
    title="Rate Profiles & Rules"
    subtitle="Set commission, VAT and payment method charges as a BDT amount or a percentage."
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
        <span class="font-semibold">Deduction Boundary Violation:</span> Total percentage deductions
        equal {(totalDeductionsBp / 100).toFixed(2)}%, which exceeds 100.00%. Entries cannot yield
        negative merchant net.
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
          <span class="text-[var(--muted)] block">VAT</span>
          <span class="font-semibold text-[var(--ink)]">{publishedVatText(publishedProfile)}</span>
        </div>
        <div>
          <span class="text-[var(--muted)] block">Commission</span>
          <span class="font-semibold text-[var(--ink)]"
            >{publishedCommissionText(publishedProfile)}</span
          >
        </div>
        <div>
          <span class="text-[var(--muted)] block">Commission Base</span>
          <span class="font-semibold text-[var(--ink)]"
            >{publishedProfile.commission_base === 'gross'
              ? 'Gross total'
              : 'Gross minus VAT'}</span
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
          class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
        <p class="text-[11px] text-[var(--muted)] mt-1">
          Must be today or in the future; past dates will be rejected upon publishing.
        </p>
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
          class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>
    </div>

    <!-- Profile default VAT and Commission (dual-mode) -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div class="rounded-xl border border-black/10 dark:border-white/10 p-4">
        <h3 class="text-sm font-bold text-[var(--ink)] mb-1">VAT</h3>
        <p class="text-[11px] text-[var(--muted)] mb-3">
          Enter a fixed BDT amount or a percentage. Entering one clears the other.
        </p>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col text-xs text-[var(--muted)]">
            Amount (BDT)
            <input
              type="text"
              inputmode="decimal"
              data-testid="profile-vat-amount"
              aria-label="Default VAT amount in BDT"
              class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
              value={vatAmountInput}
              oninput={(e) => {
                vatAmountInput = e.currentTarget.value;
                if (vatAmountInput.trim() !== '') vatRateInput = '';
              }}
            />
          </label>
          <label class="flex flex-col text-xs text-[var(--muted)]">
            Rate (%)
            <input
              type="text"
              inputmode="decimal"
              data-testid="profile-vat-rate"
              aria-label="Default VAT rate as a percentage"
              class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
              value={vatRateInput}
              oninput={(e) => {
                vatRateInput = e.currentTarget.value;
                if (vatRateInput.trim() !== '') vatAmountInput = '';
              }}
            />
          </label>
        </div>
        {#if vatIsPercent}
          <label class="mt-3 flex flex-col text-xs text-[var(--muted)]">
            Percentage basis
            <select
              bind:value={vatPercentMode}
              class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
            >
              <option value="percent_of_gross">{messages.rates.percentOfGross}</option>
              <option value="percent_inclusive">{messages.rates.percentInclusive}</option>
            </select>
          </label>
        {/if}
      </div>

      <div class="rounded-xl border border-black/10 dark:border-white/10 p-4">
        <h3 class="text-sm font-bold text-[var(--ink)] mb-1">Commission</h3>
        <p class="text-[11px] text-[var(--muted)] mb-3">
          Enter a fixed BDT amount or a percentage. Entering one clears the other.
        </p>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col text-xs text-[var(--muted)]">
            Amount (BDT)
            <input
              type="text"
              inputmode="decimal"
              data-testid="profile-commission-amount"
              aria-label="Default commission amount in BDT"
              class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
              value={commissionAmountInput}
              oninput={(e) => {
                commissionAmountInput = e.currentTarget.value;
                if (commissionAmountInput.trim() !== '') commissionRateInput = '';
              }}
            />
          </label>
          <label class="flex flex-col text-xs text-[var(--muted)]">
            Rate (%)
            <input
              type="text"
              inputmode="decimal"
              data-testid="profile-commission-rate"
              aria-label="Default commission rate as a percentage"
              class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
              value={commissionRateInput}
              oninput={(e) => {
                commissionRateInput = e.currentTarget.value;
                if (commissionRateInput.trim() !== '') commissionAmountInput = '';
              }}
            />
          </label>
        </div>
        <label class="mt-3 flex flex-col text-xs text-[var(--muted)]">
          Commission base
          <select
            bind:value={commissionBase}
            class="mt-1 min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          >
            <option value="gross_minus_vat">{messages.rates.grossMinusVat}</option>
            <option value="gross">{messages.rates.grossTotal}</option>
          </select>
        </label>
      </div>
    </div>

    <!-- Fee Head Rates Table -->
    <div class="mt-8 border-t border-black/10 dark:border-white/10 pt-6">
      <h3 class="text-sm font-bold text-[var(--ink)] mb-1">{messages.rates.feeHeadsTitle}</h3>
      <p class="text-[11px] text-[var(--muted)] mb-4">
        Each head takes its amount, VAT and commission from its own row. Gross is Base + VAT; enter
        a BDT amount or a percentage for VAT and commission (one clears the other).
      </p>
      {#if feeHeadRows.length === 0}
        <p class="text-xs text-[var(--muted)]">
          No fee heads found. Reload once the connection is back.
        </p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs" data-testid="fee-heads-table">
            <thead class="border-b border-black/10 dark:border-white/10 text-[var(--muted)]">
              <tr>
                <th class="py-2 px-2 font-semibold">{messages.rates.feeHead}</th>
                <th class="py-2 px-2 font-semibold">{messages.rates.amountBdt}</th>
                <th class="py-2 px-2 font-semibold">VAT Amount (BDT)</th>
                <th class="py-2 px-2 font-semibold">VAT Rate (%)</th>
                <th class="py-2 px-2 font-semibold">{messages.rates.gross}</th>
                <th class="py-2 px-2 font-semibold">Commission Amount (BDT)</th>
                <th class="py-2 px-2 font-semibold">Commission Rate (%)</th>
                <th class="py-2 px-2 font-semibold">{messages.rates.commissionBdt}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-black/5 dark:divide-white/5">
              {#each feeHeadRows as row (row.fee_head_id)}
                <tr>
                  <td class="py-3 px-2 font-medium text-[var(--ink)]">
                    {row.name} <span class="font-mono text-[var(--muted)]">({row.code})</span>
                  </td>
                  <td class="py-3 px-2">
                    <input
                      type="text"
                      inputmode="decimal"
                      aria-label={`Base amount in BDT for ${row.name}`}
                      bind:value={row.amountInput}
                      class="w-28 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                    />
                  </td>
                  <td class="py-3 px-2">
                    <input
                      type="text"
                      inputmode="decimal"
                      data-testid={`head-vat-amount-${row.code}`}
                      aria-label={`VAT amount in BDT for ${row.name}`}
                      class="w-24 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                      value={row.vatAmountInput}
                      oninput={(e) => {
                        row.vatAmountInput = e.currentTarget.value;
                        if (row.vatAmountInput.trim() !== '') row.vatRateInput = '';
                      }}
                    />
                  </td>
                  <td class="py-3 px-2">
                    <input
                      type="text"
                      inputmode="decimal"
                      data-testid={`head-vat-rate-${row.code}`}
                      aria-label={`VAT rate as a percentage for ${row.name}`}
                      class="w-24 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                      value={row.vatRateInput}
                      oninput={(e) => {
                        row.vatRateInput = e.currentTarget.value;
                        if (row.vatRateInput.trim() !== '') row.vatAmountInput = '';
                      }}
                    />
                    {#if row.vatRateInput.trim() !== ''}
                      <select
                        aria-label={`VAT percentage basis for ${row.name}`}
                        bind:value={row.vatPercentMode}
                        class="mt-1 w-32 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-[11px]"
                      >
                        <option value="percent_of_gross">{messages.rates.percentOfGross}</option>
                        <option value="percent_inclusive">{messages.rates.percentInclusive}</option>
                      </select>
                    {/if}
                  </td>
                  <td class="py-3 px-2 font-mono tabular-nums text-[var(--ink)]">
                    {formatPoishaOrDash(rowGrossPoisha(row))}
                  </td>
                  <td class="py-3 px-2">
                    <input
                      type="text"
                      inputmode="decimal"
                      data-testid={`head-commission-amount-${row.code}`}
                      aria-label={`Commission amount in BDT for ${row.name}`}
                      class="w-24 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                      value={row.commissionAmountInput}
                      oninput={(e) => {
                        row.commissionAmountInput = e.currentTarget.value;
                        if (row.commissionAmountInput.trim() !== '') row.commissionRateInput = '';
                      }}
                    />
                  </td>
                  <td class="py-3 px-2">
                    <input
                      type="text"
                      inputmode="decimal"
                      data-testid={`head-commission-rate-${row.code}`}
                      aria-label={`Commission rate as a percentage for ${row.name}`}
                      class="w-24 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                      value={row.commissionRateInput}
                      oninput={(e) => {
                        row.commissionRateInput = e.currentTarget.value;
                        if (row.commissionRateInput.trim() !== '') row.commissionAmountInput = '';
                      }}
                    />
                  </td>
                  <td
                    class="py-3 px-2 font-mono tabular-nums text-[var(--muted)]"
                    data-testid="commission-readonly"
                    aria-label={`Computed commission in BDT for ${row.name}`}
                  >
                    {formatPoishaOrDash(rowCommissionPoisha(row))}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if feeHeadsInvalid}
          <p class="mt-2 text-xs text-red-600 dark:text-red-400">
            Enter a valid amount and VAT/commission for every fee head.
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
              <th class="py-2 px-3 font-semibold">Charge Amount (BDT)</th>
              <th class="py-2 px-3 font-semibold">Charge Rate (%)</th>
              <th class="py-2 px-3 font-semibold">Charges Borne By</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-black/5 dark:divide-white/5">
            {#each methodRatesList as mr (mr.payment_method_id)}
              <tr>
                <td class="py-3 px-3 font-medium text-[var(--ink)]">
                  {mr.name} <span class="font-mono text-[var(--muted)]">({mr.code})</span>
                </td>
                <td class="py-3 px-3">
                  <input
                    type="text"
                    inputmode="decimal"
                    data-testid={`method-charge-amount-${mr.code}`}
                    aria-label={`Charge amount in BDT for ${mr.name}`}
                    class="w-28 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                    value={mr.amountInput}
                    oninput={(e) => {
                      mr.amountInput = e.currentTarget.value;
                      if (mr.amountInput.trim() !== '') mr.rateInput = '';
                    }}
                  />
                </td>
                <td class="py-3 px-3">
                  <input
                    type="text"
                    inputmode="decimal"
                    data-testid={`method-charge-rate-${mr.code}`}
                    aria-label={`Charge rate as a percentage for ${mr.name}`}
                    class="w-28 min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs font-mono"
                    value={mr.rateInput}
                    oninput={(e) => {
                      mr.rateInput = e.currentTarget.value;
                      if (mr.rateInput.trim() !== '') mr.amountInput = '';
                    }}
                  />
                </td>
                <td class="py-3 px-3">
                  <select
                    bind:value={mr.charges_borne_by}
                    data-testid={`method-borne-${mr.code}`}
                    aria-label={`Charges borne by for ${mr.name}`}
                    class="min-h-[44px] px-2 py-1 rounded border border-black/10 dark:border-white/10 bg-white/50 text-xs"
                  >
                    <option value="business">{messages.rates.businessBorne}</option>
                    <option value="customer">{messages.rates.customerBorne}</option>
                  </select>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if methodRowsInvalid}
        <p class="mt-2 text-xs text-red-600 dark:text-red-400">
          Enter a valid charge amount or rate for every payment method.
        </p>
      {/if}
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
