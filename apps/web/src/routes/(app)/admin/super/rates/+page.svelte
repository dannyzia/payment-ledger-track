<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { formatPoishaToBdt } from '@clt/shared';
  import { hasCapability } from '$lib/capabilities';
  import { session } from '$lib/auth/session.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { messages } from '$lib/i18n/messages';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';

  /**
   * CLT-T-180 (CLT-D-061) — the franchisor sets commission.
   *
   * Center admins edit Base and VAT amounts on their own rate panel; commission is set
   * here, by the platform seat, as integer basis points per rate profile and per fee
   * head. Saving writes a draft through `/api/v1/admin/super/rates`; publishing is a
   * second, explicit step. A published profile is never edited in place: the draft
   * becomes the next version.
   */

  interface CenterOption {
    id: string;
    code: string;
    name: string;
    status?: string;
  }

  interface ProfileSummary {
    id: string;
    version: number | null;
    status: string;
    effective_from: string;
    vat_mode: string;
    vat_bp: number;
    commission_base: 'gross_minus_vat' | 'gross';
    commission_bp: number;
  }

  interface HeadRow {
    fee_head_id: string;
    code: string;
    name: string;
    has_rate: boolean;
    amount_poisha: string | null;
    vat_poisha: string | null;
    commission_bp: number | null;
  }

  const labels = messages.seatRates;
  const canEdit = $derived(hasCapability(session.user?.role ?? 'staff', 'center.edit'));

  let centers = $state<CenterOption[]>([]);
  let centerId = $state('');
  let published = $state<ProfileSummary | null>(null);
  let draft = $state<ProfileSummary | null>(null);
  let heads = $state<HeadRow[]>([]);
  let headBp = $state<Record<string, string>>({});
  let commissionBp = $state('');
  let loading = $state(false);
  let saving = $state(false);
  let publishing = $state(false);
  let errorMessage = $state('');
  let actionMessage = $state('');
  let assuranceRequired = $state(false);

  const activeProfile = $derived(published);
  const profileForHeads = $derived(draft ?? published);

  function pctText(bp: number | null): string {
    if (bp === null) return '—';
    return `${(bp / 100).toFixed(2)}%`;
  }

  async function ensureOk(res: Response): Promise<boolean> {
    if (res.ok) return true;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const code = body.error ?? '';
    if (res.status === 403 && code.includes('assurance_required')) {
      assuranceRequired = true;
      return false;
    }
    throw new Error(code || `HTTP ${res.status}`);
  }

  async function loadCenters(): Promise<void> {
    const res = await authFetch('/api/v1/admin/super/centers');
    if (!(await ensureOk(res))) return;
    const body = (await res.json()) as { centers?: CenterOption[] };
    centers = (body.centers ?? []).map((center) => ({
      id: center.id,
      code: center.code,
      name: center.name,
      ...(center.status ? { status: center.status } : {}),
    }));
  }

  async function loadCenter(): Promise<void> {
    if (!centerId) return;
    loading = true;
    errorMessage = '';
    actionMessage = '';
    assuranceRequired = false;
    try {
      const res = await authFetch(
        `/api/v1/admin/super/rates?centerId=${encodeURIComponent(centerId)}`,
      );
      if (!(await ensureOk(res))) return;
      const body = (await res.json()) as {
        published?: ProfileSummary | null;
        draft?: ProfileSummary | null;
        feeHeads?: HeadRow[];
      };
      published = body.published ?? null;
      draft = body.draft ?? null;
      heads = body.feeHeads ?? [];
      const source = draft ?? published;
      commissionBp = String(source?.commission_bp ?? 0);
      headBp = Object.fromEntries(
        heads.map((head) => [head.fee_head_id, String(head.commission_bp ?? 0)]),
      );
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  /**
   * Whole basis points only: "4200", never "42.00" or "0.42" (Rule 2, Rule 11).
   *
   * CLT-T-183: `value` is typed `unknown` and normalised with `String()` because a
   * `type="number"` binding hands Svelte-built inputs a number, and the old
   * `value.trim()` threw `value.trim is not a function` on both save and render.
   * The inputs are text inputs with a numeric inputmode, so the bound state is a
   * string as well; this is the second layer of defence.
   */
  function parseBp(value: unknown): number | null {
    const trimmed = String(value ?? '').trim();
    if (!/^\d{1,5}$/.test(trimmed)) return null;
    const bp = Number(trimmed);
    return bp >= 0 && bp <= 10000 ? bp : null;
  }

  async function saveDraft(): Promise<void> {
    errorMessage = '';
    actionMessage = '';
    const bp = parseBp(commissionBp);
    if (bp === null) {
      errorMessage = labels.invalidCommission;
      return;
    }

    const headCommissions: Array<{ feeHeadId: string; commissionBp: number }> = [];
    for (const head of heads) {
      const headValue = parseBp(headBp[head.fee_head_id] ?? '');
      if (headValue === null) {
        errorMessage = labels.invalidCommission;
        return;
      }
      headCommissions.push({ feeHeadId: head.fee_head_id, commissionBp: headValue });
    }

    saving = true;
    try {
      const res = await authFetch('/api/v1/admin/super/rates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          centerId,
          commissionBp: bp,
          headCommissions,
        }),
      });
      if (!(await ensureOk(res))) return;
      actionMessage = labels.savedDraft;
      await loadCenter();
    } catch (e) {
      errorMessage = e instanceof Error && e.message ? e.message : labels.errorSave;
    } finally {
      saving = false;
    }
  }

  async function publishDraft(): Promise<void> {
    if (!draft) return;
    errorMessage = '';
    actionMessage = '';
    publishing = true;
    try {
      const res = await authFetch('/api/v1/admin/super/rates/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ centerId, profileId: draft.id }),
      });
      if (!(await ensureOk(res))) return;
      actionMessage = labels.published;
      await loadCenter();
    } catch (e) {
      errorMessage = e instanceof Error && e.message ? e.message : labels.errorPublish;
    } finally {
      publishing = false;
    }
  }

  onMount(() => {
    if (!canEdit) return;
    void loadCenters();
  });
</script>

<div class="p-6 max-w-5xl mx-auto w-full flex flex-col gap-4">
  <CouponHead tab={labels.tab} title={labels.title} subtitle={labels.subtitle} />

  {#if !canEdit}
    <Card class="p-6">
      <h2 class="text-lg font-bold text-[var(--ink)]">{labels.accessDenied}</h2>
    </Card>
  {:else if assuranceRequired}
    <Card class="p-6">
      <h2 class="text-lg font-bold text-[var(--ink)]">{labels.assuranceTitle}</h2>
      <p class="text-sm text-[var(--muted)] mt-2">{labels.assuranceBody}</p>
      <Button class="mt-3" variant="commission" onclick={() => goto('/admin/super/security')}>
        {labels.assuranceCta}
      </Button>
    </Card>
  {:else}
    <Card class="p-4">
      <div class="flex flex-col sm:flex-row gap-2 sm:items-center">
        <label class="text-sm text-[var(--ink)]" for="seat-rates-center">{labels.center}</label>
        <select
          id="seat-rates-center"
          class="px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm min-h-[44px]"
          bind:value={centerId}
          onchange={() => void loadCenter()}
        >
          <option value="">{labels.chooseCenter}</option>
          {#each centers as center (center.id)}
            <option value={center.id}>{center.code} — {center.name}</option>
          {/each}
        </select>
        {#if loading}
          <span class="text-sm text-[var(--muted)]">{labels.loading}</span>
        {/if}
      </div>
    </Card>

    {#if errorMessage}
      <Card class="p-4"><p class="text-sm text-red-600">{errorMessage}</p></Card>
    {/if}
    {#if actionMessage}
      <Card class="p-4"><p class="text-sm text-[var(--ink)]">{actionMessage}</p></Card>
    {/if}

    {#if activeProfile}
      <Card class="p-5">
        <div class="flex flex-wrap items-center gap-3">
          <h2 class="text-base font-bold text-[var(--ink)]">{labels.publishedTitle}</h2>
          <Chip variant="default" class="tabular-nums">
            {labels.version}
            {activeProfile.version ?? '—'}
          </Chip>
          <Chip variant="commission" class="tabular-nums">
            {pctText(activeProfile.commission_bp)}
          </Chip>
          <span class="text-xs text-[var(--muted)]">
            {labels.effectiveFrom}: {activeProfile.effective_from}
          </span>
        </div>
        <p class="text-xs text-[var(--muted)] mt-2">{labels.closedNotice}</p>

        <div class="mt-4 flex flex-col sm:flex-row gap-3 sm:items-end">
          <label class="flex flex-col text-sm text-[var(--ink)]">
            <span>{labels.commissionBp}</span>
            <input
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              autocomplete="off"
              class="mt-1 w-40 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm tabular-nums min-h-[44px]"
              data-testid="commission-bp-input"
              bind:value={commissionBp}
            />
          </label>
          <div class="text-sm text-[var(--muted)]">
            {labels.commissionPct}: {pctText(parseBp(commissionBp))} ·
            {labels.commissionBase}:
            {activeProfile.commission_base === 'gross'
              ? labels.baseGross
              : labels.baseGrossMinusVat}
          </div>
        </div>

        <div class="mt-4 flex flex-wrap gap-2">
          <Button variant="default" onclick={() => void saveDraft()} disabled={saving}>
            {saving ? labels.saving : labels.saveDraft}
          </Button>
          <Button
            variant="commission"
            onclick={() => void publishDraft()}
            disabled={publishing || draft === null}
          >
            {publishing ? labels.publishing : labels.publish}
          </Button>
          {#if draft}
            <Chip variant="commission" class="tabular-nums">
              {labels.draftTitle}: {labels.version}
              {draft.version ?? '—'}
            </Chip>
          {:else}
            <span class="text-sm text-[var(--muted)] self-center">{labels.noDraft}</span>
          {/if}
        </div>
      </Card>

      {#if profileForHeads && heads.length > 0}
        <Card class="p-0 overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left text-xs uppercase tracking-wider text-[var(--muted)]">
                <th class="px-4 py-3">{labels.headName}</th>
                <th class="px-4 py-3 text-right">{labels.headAmount}</th>
                <th class="px-4 py-3 text-right">{labels.headVat}</th>
                <th class="px-4 py-3 text-right">{labels.headCommission}</th>
              </tr>
            </thead>
            <tbody>
              {#each heads as head (head.fee_head_id)}
                <tr class="border-t border-black/10 dark:border-white/10">
                  <td class="px-4 py-3">
                    <p class="font-semibold text-[var(--ink)]">{head.name}</p>
                    <p class="text-xs text-[var(--muted)]">{head.code}</p>
                  </td>
                  <td class="px-4 py-3 text-right tabular-nums">
                    {head.amount_poisha === null
                      ? labels.headNoRate
                      : formatPoishaToBdt(BigInt(head.amount_poisha))}
                  </td>
                  <td class="px-4 py-3 text-right tabular-nums">
                    {head.vat_poisha === null
                      ? labels.headNoRate
                      : formatPoishaToBdt(BigInt(head.vat_poisha))}
                  </td>
                  <td class="px-4 py-3 text-right">
                    <input
                      type="text"
                      inputmode="numeric"
                      pattern="[0-9]*"
                      autocomplete="off"
                      class="w-28 px-2 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm tabular-nums text-right min-h-[44px]"
                      bind:value={headBp[head.fee_head_id]}
                      aria-label={`${labels.headCommission} ${head.name}`}
                    />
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
