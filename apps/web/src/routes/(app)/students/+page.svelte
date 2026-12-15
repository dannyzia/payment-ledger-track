<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import {
    listLocalStudents,
    refreshStudentsFromServer,
    retryRejectedStudent,
  } from '$lib/db/students';
  import { cachedFeeHeads, refreshFeeCatalog } from '$lib/fees/catalog';
  import type { CachedFeeHead, LocalStudent } from '$lib/db';

  /**
   * CLT-T-105 (plan 024 §7 step 10): the student register.
   *
   * The list reads Dexie first, so it opens offline. A background refresh copies the
   * server's rows in, which is how a roll number assigned at sync replaces `#PENDING`.
   */
  const labels = messages.students;
  const PENDING = '#PENDING';

  let query = $state('');
  let statusFilter = $state<'active' | 'all' | 'withdrawn'>('active');
  let students = $state<LocalStudent[]>([]);
  let heads = $state<CachedFeeHead[]>([]);
  let loading = $state(true);
  let retrying = $state<string | null>(null);
  let retryMessage = $state('');

  const visible = $derived(
    students.filter((student) => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'withdrawn') return student.status === 'withdrawn';
      return student.status !== 'withdrawn';
    }),
  );

  function headName(headId: string | undefined): string {
    if (!headId) return '—';
    return heads.find((head) => head.id === headId)?.name ?? '—';
  }

  async function load(): Promise<void> {
    students = await listLocalStudents(query);
    loading = false;
  }

  async function search(): Promise<void> {
    await load();
  }

  async function retry(studentId: string): Promise<void> {
    retrying = studentId;
    retryMessage = '';
    try {
      const queued = await retryRejectedStudent(studentId);
      retryMessage = queued ? labels.retryQueued : labels.rejectedUnknown;
      await load();
    } finally {
      retrying = null;
    }
  }

  onMount(() => {
    void (async () => {
      heads = await cachedFeeHeads();
      await load();
      // Online-only top-up: one failure is offline, not an error the user must act on.
      await Promise.all([refreshFeeCatalog(), refreshStudentsFromServer()]);
      heads = await cachedFeeHeads();
      await load();
    })();
  });
</script>

<svelte:head>
  <title>{labels.pageTitle}</title>
</svelte:head>

<div class="p-6 max-w-4xl mx-auto w-full">
  <CouponHead tab={labels.tab} title={labels.pageTitle} subtitle={labels.pageSubtitle} />

  <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div class="flex flex-1 flex-col gap-2 sm:flex-row">
      <div class="flex-1">
        <label for="student-search" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.search}</label
        >
        <input
          id="student-search"
          type="search"
          bind:value={query}
          oninput={search}
          placeholder={labels.searchPlaceholder}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>
      <div>
        <label for="student-status" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.status}</label
        >
        <select
          id="student-status"
          bind:value={statusFilter}
          class="px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="active">{labels.statusActive}</option>
          <option value="withdrawn">{labels.statusWithdrawn}</option>
          <option value="all">{labels.statusAll}</option>
        </select>
      </div>
    </div>
    <a href="/students/new" class="shrink-0">
      <Button variant="default">{labels.register}</Button>
    </a>
  </div>

  <Card class="p-0 overflow-hidden">
    {#if loading}
      <p class="p-6 text-sm text-[var(--muted)]">{labels.loading}</p>
    {:else if visible.length === 0}
      <p class="p-6 text-sm text-[var(--muted)]">{labels.empty}</p>
    {:else}
      <ul class="divide-y divide-black/5">
        {#each visible as student (student.id)}
          <li class="p-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div class="min-w-0">
              <p class="font-semibold text-[var(--ink)] truncate">{student.name}</p>
              <p class="text-xs text-[var(--muted)]">
                <span class="font-mono">{student.roll_no ?? PENDING}</span>
                · {student.guardian_name} · {student.guardian_phone_1}
              </p>
              <p class="text-xs text-[var(--muted)]">
                {headName(student.tuition_fee_head_id)}
                {#if student.status === 'withdrawn'}· {labels.statusWithdrawn}{/if}
              </p>
              {#if student.sync_status === 'rejected'}
                <p class="text-xs font-semibold text-rose-700">
                  {labels.rejected}: {student.sync_rejection_reason ?? labels.rejectedUnknown}
                </p>
              {/if}
            </div>
            {#if student.sync_status === 'rejected'}
              <Button
                variant="default"
                onclick={() => void retry(student.id)}
                disabled={retrying === student.id}
              >
                {labels.retry}
              </Button>
            {:else if student.status !== 'withdrawn'}
              <a href={`/entries/new?student=${student.id}`} class="shrink-0">
                <Button variant="default">{labels.takeFee}</Button>
              </a>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Card>

  {#if retryMessage}
    <p class="mt-4 text-center text-xs text-[var(--muted)]">{retryMessage}</p>
  {/if}

  {#if session.user?.centerCode}
    <p class="mt-4 text-center text-xs text-[var(--muted)]">
      {labels.centerHint}: {session.user.centerCode}
    </p>
  {/if}
</div>
