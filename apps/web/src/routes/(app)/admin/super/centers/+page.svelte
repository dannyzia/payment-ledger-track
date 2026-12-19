<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { hasCapability } from '$lib/capabilities';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { session } from '$lib/auth/session.svelte';

  interface Center {
    id: string;
    center_number: number;
    code: string;
    franchise_code: string | null;
    name: string;
    legal_entity_name: string;
    bin_number: string | null;
    trade_license_number: string | null;
    vat_circle: string | null;
    address: string;
    phone: string;
    status: 'active' | 'suspended' | 'archived';
    created_at: string;
    owner_id?: string | null;
    owner_name?: string | null;
    owner_email?: string | null;
  }

  // The panel is gated on the capability the routes enforce, not the role string.
  const canUsePanel = $derived(hasCapability(session.user?.role ?? 'staff', 'center.read_all'));

  let centers = $state<Center[]>([]);
  let loading = $state(true);
  let errorMessage = $state('');
  let statusFilter = $state('');

  let showModal = $state(false);
  let submitting = $state(false);
  let formError = $state('');
  let code = $state('');
  let name = $state('');
  let legalEntityName = $state('');
  let binNumber = $state('');
  let tradeLicense = $state('');
  let address = $state('');
  let phone = $state('');
  let ownerName = $state('');
  let ownerEmail = $state('');
  let ownerPassword = $state('');
  let showProvisionPassword = $state(false);
  // SA-CTR-08: empty means keep the 42% day-zero baseline instead of cloning.
  let cloneRatesFromCenterId = $state('');

  // Edit Center state
  let showEditModal = $state(false);
  let editingCenter = $state<Center | null>(null);
  let editSubmitting = $state(false);
  let editError = $state('');
  let editName = $state('');
  let editLegalEntityName = $state('');
  let editAddress = $state('');
  let editPhone = $state('');
  let editBinNumber = $state('');
  let editTradeLicense = $state('');
  let editFranchiseCode = $state('');
  let editOwnerEmail = $state('');
  let editOwnerName = $state('');
  let editOwnerPassword = $state('');
  let showEditPassword = $state(false);
  let editStatus = $state<'active' | 'suspended' | 'archived'>('active');

  function openEdit(c: Center) {
    editingCenter = c;
    editName = c.name;
    editLegalEntityName = c.legal_entity_name;
    editAddress = c.address;
    editPhone = c.phone;
    editBinNumber = c.bin_number ?? '';
    editTradeLicense = c.trade_license_number ?? '';
    editFranchiseCode = c.franchise_code ?? '';
    editOwnerEmail = c.owner_email ?? '';
    editOwnerName = c.owner_name ?? '';
    editOwnerPassword = '';
    showEditPassword = false;
    editStatus = c.status;
    editError = '';
    showEditModal = true;
  }

  async function saveCenterEdit() {
    if (!editingCenter) return;
    editSubmitting = true;
    editError = '';
    try {
      const res = await authFetch(`/api/v1/admin/super/centers/${editingCenter.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName.trim(),
          legalEntityName: editLegalEntityName.trim(),
          address: editAddress.trim(),
          phone: editPhone.trim(),
          binNumber: editBinNumber.trim() || null,
          tradeLicense: editTradeLicense.trim() || null,
          ownerEmail: editOwnerEmail.trim() || undefined,
          ownerName: editOwnerName.trim() || undefined,
          ownerPassword: editOwnerPassword.trim() || undefined,
          status: editStatus,
          // Plan 024: only sent while it is still unset. The route and the database
          // both refuse a change after the first save.
          franchiseCode: editingCenter.franchise_code
            ? undefined
            : editFranchiseCode.trim().toUpperCase() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || 'Failed to update center details');
      }
      showEditModal = false;
      editingCenter = null;
      await loadCenters();
    } catch (e) {
      editError = adminFetchError(e);
    } finally {
      editSubmitting = false;
    }
  }

  async function loadCenters() {
    loading = true;
    errorMessage = '';
    try {
      const q = statusFilter ? `?status=${statusFilter}` : '';
      const res = await authFetch(`/api/v1/admin/super/centers${q}`);
      if (res.ok) {
        const data = await res.json();
        centers = data.centers ?? [];
      } else {
        const err = await res.json().catch(() => ({}));
        errorMessage = err.message || err.error || 'Failed to load centers';
      }
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function provisionCenter() {
    submitting = true;
    formError = '';
    try {
      const res = await authFetch('/api/v1/admin/super/centers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          legalEntityName: legalEntityName.trim(),
          binNumber: binNumber.trim() || null,
          tradeLicense: tradeLicense.trim() || null,
          address: address.trim(),
          phone: phone.trim(),
          ownerEmail: ownerEmail.trim(),
          ownerName: ownerName.trim(),
          ownerPassword: ownerPassword.trim() || undefined,
          cloneRatesFromCenterId: cloneRatesFromCenterId || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 409) {
          throw new Error('A center with this code already exists.');
        }
        throw new Error(err.message || err.error || 'Provisioning failed');
      }
      // The centre is created even when the clone fails, so the clone answer is
      // reported rather than thrown away with the modal.
      const data = (await res.json().catch(() => ({}))) as { cloneError?: string | null };
      showModal = false;
      code =
        name =
        legalEntityName =
        binNumber =
        tradeLicense =
        address =
        phone =
        ownerName =
        ownerEmail =
        ownerPassword =
          '';
      cloneRatesFromCenterId = '';
      showProvisionPassword = false;
      await loadCenters();
      if (data.cloneError) {
        errorMessage = `Center created, but its rates could not be copied: ${data.cloneError}`;
      }
    } catch (e) {
      formError = adminFetchError(e);
    } finally {
      submitting = false;
    }
  }

  /**
   * Streams one center's export to disk. The file is fetched with the session token
   * rather than linked, because a plain `<a href>` to the API carries no Authorization
   * header and would land on the route's 401. The server names the file.
   */
  async function exportCenter(center: Center): Promise<void> {
    errorMessage = '';
    try {
      const res = await authFetch(`/api/v1/admin/super/centers/${center.id}/export`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || 'Export failed');
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const filename =
        /filename="([^"]+)"/.exec(disposition)?.[1] ?? `clt-center-${center.code}-export.csv`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      errorMessage = adminFetchError(e);
    }
  }

  async function setStatus(center: Center, status: Center['status']) {
    errorMessage = '';
    try {
      const res = await authFetch(`/api/v1/admin/super/centers/${center.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || 'Status update failed');
      }
      await loadCenters();
    } catch (e) {
      errorMessage = adminFetchError(e);
    }
  }

  onMount(loadCenters);
</script>

{#if !canUsePanel}
  <div class="p-6 max-w-3xl mx-auto w-full">
    <Card class="p-6">
      <h1 class="text-xl font-bold text-[var(--ink)]">Access Denied</h1>
      <p class="text-sm text-[var(--muted)] mt-2">
        Franchise center management is restricted to the Platform Super-Admin.
      </p>
      <Button class="mt-4" onclick={() => goto('/dashboard')}>Go to Dashboard</Button>
    </Card>
  </div>
{:else}
  <div class="p-6 max-w-5xl mx-auto w-full">
    <CouponHead
      tab="Fleet"
      title="Franchise Centers"
      subtitle="Provision and monitor independent franchise learning centers (Head Office)."
    />

    <div class="mb-6 flex items-center justify-end gap-2">
      <div class="flex items-center gap-2">
        <select
          class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-2 text-sm text-[var(--ink)]"
          value={statusFilter}
          onchange={(e) => {
            statusFilter = e.currentTarget.value;
            loadCenters();
          }}
          aria-label="Filter by status"
        >
          <option value="">All Statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="archived">Archived</option>
        </select>
        <Button variant="commission" onclick={() => (showModal = true)}>Provision New Center</Button
        >
      </div>
    </div>

    {#if errorMessage}
      <div class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
        {errorMessage}
      </div>
    {/if}

    {#if loading}
      <p class="text-sm text-[var(--muted)]">Loading centers…</p>
    {:else if centers.length === 0}
      <Card class="p-6 text-sm text-[var(--muted)]">
        No centers yet. Provision the first franchise center to get started.
      </Card>
    {:else}
      <Card class="p-0 overflow-hidden">
        <table class="w-full text-left text-sm">
          <thead
            class="border-b border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] text-[var(--muted)] text-xs"
          >
            <tr>
              <th class="py-3 px-4 font-semibold">Code / Name</th>
              <th class="py-3 px-4 font-semibold">Phone</th>
              <th class="py-3 px-4 font-semibold">Address</th>
              <th class="py-3 px-4 font-semibold">Created</th>
              <th class="py-3 px-4 font-semibold">Status</th>
              <th class="py-3 px-4 font-semibold text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-black/5 dark:divide-white/5">
            {#each centers as c (c.id)}
              <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                <td class="py-3 px-4">
                  <button
                    type="button"
                    class="text-left font-semibold text-[var(--ink)] hover:underline focus:outline-none flex flex-col items-start cursor-pointer group"
                    onclick={() => openEdit(c)}
                    title="Click to edit center details"
                  >
                    <div class="flex items-center gap-1.5">
                      <span class="group-hover:text-[var(--accent)] transition-colors"
                        >{c.code}</span
                      >
                      <span
                        class="text-xs text-[var(--muted)] group-hover:text-[var(--accent)] font-normal transition-colors"
                        >✎ Edit</span
                      >
                    </div>
                    <div class="font-normal text-[var(--ink)]">{c.name}</div>
                    <div class="text-xs text-[var(--muted)]">{c.legal_entity_name}</div>
                    {#if c.owner_email}
                      <div class="text-xs text-[var(--accent)] mt-0.5 font-normal">
                        Owner: {c.owner_name ? `${c.owner_name} · ` : ''}{c.owner_email}
                      </div>
                    {/if}
                  </button>
                </td>
                <td class="py-3 px-4 text-[var(--ink)]">{c.phone}</td>
                <td class="py-3 px-4 text-[var(--ink)]">{c.address}</td>
                <td class="py-3 px-4 font-mono text-xs text-[var(--muted)]">
                  {c.created_at.slice(0, 10)}
                </td>
                <td class="py-3 px-4">
                  <Chip
                    variant={c.status === 'active'
                      ? 'commission'
                      : c.status === 'suspended'
                        ? 'vat'
                        : 'default'}
                  >
                    {c.status}
                  </Chip>
                </td>
                <td class="py-3 px-4">
                  <div class="flex justify-end gap-1">
                    <Button
                      variant="default"
                      class="text-xs min-h-[44px]"
                      onclick={() => openEdit(c)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="default"
                      class="text-xs min-h-[44px]"
                      onclick={() => exportCenter(c)}
                    >
                      Export Data
                    </Button>
                    {#if c.status !== 'active'}
                      <Button class="text-xs min-h-[44px]" onclick={() => setStatus(c, 'active')}>
                        Activate
                      </Button>
                    {/if}
                    {#if c.status !== 'suspended'}
                      <Button
                        class="text-xs min-h-[44px]"
                        onclick={() => setStatus(c, 'suspended')}
                      >
                        Suspend
                      </Button>
                    {/if}
                    {#if c.status !== 'archived'}
                      <Button class="text-xs min-h-[44px]" onclick={() => setStatus(c, 'archived')}>
                        Archive
                      </Button>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </Card>
    {/if}

    <Modal open={showModal} title="Provision New Center" onclose={() => (showModal = false)}>
      <form
        class="flex flex-col gap-3"
        onsubmit={(e) => {
          e.preventDefault();
          provisionCenter();
        }}
      >
        {#if formError}
          <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
            {formError}
          </div>
        {/if}
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Code (2–8 uppercase)</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={code}
            maxlength={8}
            required
          />
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Center Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={name}
            required
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Legal Entity Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={legalEntityName}
            required
          />
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">BIN (optional)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
              bind:value={binNumber}
              maxlength={16}
            />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">Trade License (optional)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
              bind:value={tradeLicense}
              maxlength={32}
            />
          </label>
        </div>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Address</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={address}
            required
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Phone</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={phone}
            required
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Initial Owner Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={ownerName}
            required
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Initial Owner Email</span>
          <input
            type="email"
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={ownerEmail}
            required
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Initial Owner Password</span>
          <div class="relative flex items-center">
            <input
              type={showProvisionPassword ? 'text' : 'password'}
              class="w-full min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] pl-3 pr-12 text-[var(--ink)]"
              bind:value={ownerPassword}
              placeholder="Min 8 characters (direct login)"
              minlength={8}
            />
            <button
              type="button"
              class="absolute right-1 w-10 h-10 flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)] focus:outline-none"
              onclick={() => (showProvisionPassword = !showProvisionPassword)}
              aria-label={showProvisionPassword ? 'Hide password' : 'Show password'}
              title={showProvisionPassword ? 'Hide password' : 'Show password'}
            >
              {#if showProvisionPassword}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18"
                  />
                </svg>
              {:else}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                  />
                </svg>
              {/if}
            </button>
          </div>
          <span class="text-xs text-[var(--muted)]"
            >If left blank, an invite link will be sent to the email address.</span
          >
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Copy initial rates from existing center (Optional)</span
          >
          <select
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={cloneRatesFromCenterId}
          >
            <option value="">Default (42% baseline)</option>
            {#each centers as c (c.id)}
              <option value={c.id}>{c.code} — {c.name}</option>
            {/each}
          </select>
          <span class="text-xs text-[var(--muted)]"
            >Copies the chosen center's latest published rates onto a new published version of this
            center. The default keeps the day-zero 42% profile.</span
          >
        </label>
        <div class="flex justify-end gap-2 mt-2">
          <Button type="button" onclick={() => (showModal = false)}>Cancel</Button>
          <Button type="submit" variant="commission" loading={submitting}>Provision Center</Button>
        </div>
      </form>
    </Modal>

    <Modal
      open={showEditModal}
      title="Edit Center: {editingCenter?.code ?? ''}"
      onclose={() => (showEditModal = false)}
    >
      <form
        class="flex flex-col gap-3"
        onsubmit={(e) => {
          e.preventDefault();
          saveCenterEdit();
        }}
      >
        {#if editError}
          <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
            {editError}
          </div>
        {/if}

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Center Code (Immutable)</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-black/5 dark:bg-white/5 px-3 text-[var(--muted)] cursor-not-allowed font-mono font-semibold"
            value={editingCenter?.code ?? ''}
            disabled
          />
        </label>

        {#if editingCenter?.franchise_code}
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">Center ID (Immutable)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-black/5 dark:bg-white/5 px-3 text-[var(--muted)] cursor-not-allowed font-mono font-semibold"
              value={editingCenter.franchise_code}
              disabled
            />
            <span class="text-xs text-[var(--muted)]">
              This center ID is set and cannot be changed. Every student ID already printed starts
              with it.
            </span>
          </label>
        {:else}
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">Center ID (4 letters + 1 digit)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)] font-mono uppercase"
              bind:value={editFranchiseCode}
              placeholder="BANS2"
              maxlength={5}
              pattern="[A-Za-z]{4}[0-9]"
              oninput={(e) => {
                editFranchiseCode = e.currentTarget.value.toUpperCase();
              }}
            />
            <span class="text-xs text-red-700">
              Not set yet. Enter the center ID once — it cannot be changed after you save, because
              every student ID will start with it. Leave it blank to keep it unset.
            </span>
          </label>
        {/if}

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Center Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editName}
            required
          />
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Legal Entity Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editLegalEntityName}
            required
          />
        </label>

        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">BIN (optional)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
              bind:value={editBinNumber}
              maxlength={16}
            />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-[var(--muted)]">Trade License (optional)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
              bind:value={editTradeLicense}
              maxlength={32}
            />
          </label>
        </div>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Address</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editAddress}
            required
          />
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Phone</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editPhone}
            required
          />
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Center Owner Email</span>
          <input
            type="email"
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editOwnerEmail}
            placeholder="owner@example.com"
            required={Boolean(editingCenter?.owner_email)}
          />
          {#if !editingCenter?.owner_email}
            <span class="text-xs text-[var(--muted)]"
              >Optional — this center currently has no owner assigned.</span
            >
          {/if}
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Center Owner Name</span>
          <input
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editOwnerName}
            placeholder="Owner Full Name"
          />
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Set / Reset Owner Password</span>
          <div class="relative flex items-center">
            <input
              type={showEditPassword ? 'text' : 'password'}
              class="w-full min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] pl-3 pr-12 text-[var(--ink)]"
              bind:value={editOwnerPassword}
              placeholder="Leave blank to keep existing password"
              minlength={8}
            />
            <button
              type="button"
              class="absolute right-1 w-10 h-10 flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)] focus:outline-none"
              onclick={() => (showEditPassword = !showEditPassword)}
              aria-label={showEditPassword ? 'Hide password' : 'Show password'}
              title={showEditPassword ? 'Hide password' : 'Show password'}
            >
              {#if showEditPassword}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18"
                  />
                </svg>
              {:else}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                  />
                </svg>
              {/if}
            </button>
          </div>
          <span class="text-xs text-[var(--muted)]"
            >Enter a new password (min 8 chars) to immediately overwrite the owner's login
            credentials.</span
          >
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-[var(--muted)]">Status</span>
          <select
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-[var(--ink)]"
            bind:value={editStatus}
          >
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="archived">Archived</option>
          </select>
        </label>

        <div class="flex justify-end gap-2 mt-2">
          <Button type="button" onclick={() => (showEditModal = false)}>Cancel</Button>
          <Button type="submit" variant="commission" loading={editSubmitting}>Save Changes</Button>
        </div>
      </form>
    </Modal>
  </div>
{/if}
