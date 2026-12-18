<script lang="ts">
  import { onMount } from 'svelte';
  import { liveQuery } from 'dexie';
  import { goto } from '$app/navigation';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { db, type CachedExpenseHead } from '$lib/db';
  import { session } from '$lib/auth/session.svelte';
  import { hasCenterCapability } from '$lib/capabilities';
  import { syncRunner } from '$lib/sync/runner.svelte';
  import { messages } from '$lib/i18n/messages';

  /**
   * Plan 026 Step 3 (CLT-T-130): expense head manager.
   * Admin and Owner (settings.manage) create, rename, reorder and toggle heads.
   */
  const labels = messages.expenseHeads;

  let heads = $state<CachedExpenseHead[]>([]);
  let loading = $state(true);
  let errorMessage = $state('');
  let successMessage = $state('');

  let modalOpen = $state(false);
  let editingId = $state<string | null>(null);
  let code = $state('');
  let name = $state('');
  let sortOrder = $state(100);
  let active = $state(true);
  let saving = $state(false);
  let togglingId = $state<string | null>(null);

  const isAuthorized = $derived(
    hasCenterCapability(session.user?.role ?? 'staff', 'settings.manage'),
  );

  function sortHeads(rows: CachedExpenseHead[]): CachedExpenseHead[] {
    return [...rows].sort(
      (left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name),
    );
  }

  function fromApiHead(raw: Record<string, unknown>): CachedExpenseHead {
    return {
      id: String(raw.id ?? ''),
      code: String(raw.code ?? ''),
      name: String(raw.name ?? ''),
      sort_order: Number(raw.sortOrder ?? raw.sort_order ?? 0),
      active: Boolean(raw.active),
    };
  }

  async function refreshHeads(): Promise<void> {
    loading = true;
    errorMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/expense-heads');
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string; message?: string }).error ?? 'load_failed');
      }
      const data = (await res.json()) as { heads?: Array<Record<string, unknown>> };
      const rows = (data.heads ?? []).map(fromApiHead);
      await db.expenseHeads.clear();
      if (rows.length > 0) await db.expenseHeads.bulkPut(rows);
      heads = sortHeads(rows);
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (!isAuthorized) return;
    const sub = liveQuery(() => db.expenseHeads.toArray()).subscribe((rows) => {
      heads = sortHeads(rows);
    });
    return () => sub.unsubscribe();
  });

  onMount(() => {
    if (isAuthorized) void refreshHeads();
  });

  function openCreateModal() {
    editingId = null;
    code = '';
    name = '';
    sortOrder = heads.reduce((max, head) => Math.max(max, head.sort_order), 0) + 10;
    active = true;
    errorMessage = '';
    modalOpen = true;
  }

  function openEditModal(head: CachedExpenseHead) {
    editingId = head.id;
    code = head.code;
    name = head.name;
    sortOrder = head.sort_order;
    active = head.active;
    errorMessage = '';
    modalOpen = true;
  }

  async function saveHead() {
    if (!name.trim() || (!editingId && !code.trim())) {
      errorMessage = labels.failed;
      return;
    }
    saving = true;
    errorMessage = '';
    successMessage = '';
    try {
      const res = editingId
        ? await authFetch('/api/v1/admin/expense-heads', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'update',
              headId: editingId,
              name: name.trim(),
              sortOrder,
            }),
          })
        : await authFetch('/api/v1/admin/expense-heads', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: code.trim().toLowerCase(),
              name: name.trim(),
              sortOrder,
              active,
            }),
          });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(
          (err as { error?: string; message?: string }).message ??
            (err as { error?: string }).error ??
            'save_failed',
        );
      }

      const data = (await res.json()) as { head?: Record<string, unknown> | null };
      if (data.head) {
        await db.expenseHeads.put(fromApiHead(data.head));
      }
      modalOpen = false;
      successMessage = labels.saved;
      await refreshHeads();
      void syncRunner.triggerCycle().catch(() => {});
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      saving = false;
    }
  }

  async function toggleHead(head: CachedExpenseHead) {
    togglingId = head.id;
    errorMessage = '';
    successMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/expense-heads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'toggle',
          headId: head.id,
          active: !head.active,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(
          (err as { error?: string; message?: string }).message ??
            (err as { error?: string }).error ??
            'save_failed',
        );
      }
      const data = (await res.json()) as { head?: Record<string, unknown> | null };
      if (data.head) {
        await db.expenseHeads.put(fromApiHead(data.head));
      } else {
        await db.expenseHeads.put({ ...head, active: !head.active });
      }
      successMessage = labels.toggled;
      await refreshHeads();
      void syncRunner.triggerCycle().catch(() => {});
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      togglingId = null;
    }
  }
</script>

<div class="p-6 max-w-5xl mx-auto w-full">
  <CouponHead tab={labels.tab} title={labels.title} subtitle={labels.subtitle} />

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
    <div class="mb-6 flex items-center justify-end">
      <Button variant="default" onclick={openCreateModal}>{labels.add}</Button>
    </div>

    {#if successMessage}
      <div
        class="mb-6 p-4 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm"
      >
        {successMessage}
      </div>
    {/if}

    {#if errorMessage}
      <div class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
        {errorMessage}
      </div>
    {/if}

    <Card class="p-0 overflow-hidden">
      <table class="w-full text-left text-sm">
        <thead
          class="border-b border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] text-[var(--muted)] text-xs"
        >
          <tr>
            <th class="py-3 px-4 font-semibold">{labels.name}</th>
            <th class="py-3 px-4 font-semibold">{labels.code}</th>
            <th class="py-3 px-4 font-semibold">{labels.sortOrder}</th>
            <th class="py-3 px-4 font-semibold">{labels.status}</th>
            <th class="py-3 px-4 font-semibold text-right">{labels.actions}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-black/5 dark:divide-white/5">
          {#each heads as head (head.id)}
            <tr class="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
              <td class="py-3 px-4 font-medium text-[var(--ink)]">{head.name}</td>
              <td class="py-3 px-4 font-mono text-xs text-[var(--muted)]">{head.code}</td>
              <td class="py-3 px-4 font-mono text-xs text-[var(--muted)]">{head.sort_order}</td>
              <td class="py-3 px-4">
                <Chip variant={head.active ? 'commission' : 'default'}>
                  {head.active ? labels.active : labels.inactive}
                </Chip>
              </td>
              <td class="py-3 px-4 text-right">
                <div class="inline-flex items-center gap-2">
                  <Button
                    variant="default"
                    class="text-xs py-1 px-3"
                    onclick={() => openEditModal(head)}
                  >
                    {labels.rename}
                  </Button>
                  <Button
                    variant="default"
                    class="text-xs py-1 px-3"
                    onclick={() => toggleHead(head)}
                    disabled={togglingId === head.id}
                  >
                    {labels.toggle}
                  </Button>
                </div>
              </td>
            </tr>
          {/each}
          {#if heads.length === 0 && !loading && !errorMessage}
            <tr>
              <td colspan="5" class="py-8 text-center text-sm text-[var(--muted)]">
                {labels.empty}
              </td>
            </tr>
          {/if}
        </tbody>
      </table>
    </Card>

    <Modal
      bind:open={modalOpen}
      title={editingId ? labels.editTitle : labels.createTitle}
      onclose={() => (modalOpen = false)}
    >
      <div class="space-y-4">
        <div>
          <label
            for="expense-head-name"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.name}</label
          >
          <input
            id="expense-head-name"
            type="text"
            maxlength="120"
            bind:value={name}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          />
        </div>

        <div>
          <label
            for="expense-head-code"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.code}</label
          >
          <input
            id="expense-head-code"
            type="text"
            maxlength="32"
            placeholder="e.g. rent"
            bind:value={code}
            disabled={editingId !== null}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono disabled:opacity-50"
          />
          {#if editingId}
            <p class="text-[11px] text-[var(--muted)] mt-1">{labels.codeHint}</p>
          {/if}
        </div>

        <div>
          <label
            for="expense-head-sort"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{labels.sortOrder}</label
          >
          <input
            id="expense-head-sort"
            type="number"
            step="1"
            bind:value={sortOrder}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
          />
        </div>

        {#if !editingId}
          <div class="pt-2">
            <label class="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                bind:checked={active}
                class="rounded border-black/20 text-black"
              />
              <span class="text-sm font-medium text-[var(--ink)]">{labels.active}</span>
            </label>
          </div>
        {/if}

        <div class="flex justify-end gap-3 pt-4">
          <Button variant="default" onclick={() => (modalOpen = false)}>{labels.cancel}</Button>
          <Button
            variant="default"
            onclick={saveHead}
            disabled={saving || !name.trim() || (!editingId && !code.trim())}
          >
            {saving ? labels.saving : labels.save}
          </Button>
        </div>
      </div>
    </Modal>
  {/if}
</div>
