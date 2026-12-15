<script lang="ts">
  import { onMount } from 'svelte';
  import { messages } from '$lib/i18n/messages';
  import { listLocalStudents } from '$lib/db/students';
  import type { LocalStudent } from '$lib/db';

  /**
   * CLT-T-105 (plan 024 §3.4, §7 step 10): pick the student a fee payment belongs to.
   *
   * The search reads Dexie, so it works with no network. Name, roll number and guardian
   * phone all match, because a counter staff member has whichever of the three the parent
   * gave them.
   */
  interface Props {
    selected?: LocalStudent | null;
    onSelect: (student: LocalStudent) => void;
  }

  let { selected = null, onSelect }: Props = $props();
  const labels = messages.students;
  const PENDING = '#PENDING';

  let query = $state('');
  let results = $state<LocalStudent[]>([]);
  let open = $state(false);

  async function search(term: string): Promise<void> {
    query = term;
    results = (await listLocalStudents(term)).filter((student) => student.status !== 'withdrawn');
    open = true;
  }

  function choose(student: LocalStudent): void {
    onSelect(student);
    query = '';
    results = [];
    open = false;
  }

  onMount(() => {
    void search('');
  });
</script>

<div class="relative">
  {#if selected}
    <div
      class="flex items-center justify-between gap-3 rounded-lg border border-black/10 px-3 py-2"
    >
      <div class="min-w-0">
        <p class="truncate text-sm font-semibold text-[var(--ink)]">{selected.name}</p>
        <p class="text-xs text-[var(--muted)]">
          <span class="font-mono">{selected.roll_no ?? PENDING}</span>
          · {selected.guardian_phone_1}
        </p>
      </div>
      <button
        type="button"
        class="text-xs font-semibold underline text-[var(--muted)]"
        onclick={() => {
          query = '';
          void search('');
        }}>{labels.changeStudent}</button
      >
    </div>
  {:else}
    <input
      id="student-picker"
      type="search"
      value={query}
      oninput={(event) => void search(event.currentTarget.value)}
      onfocus={() => (open = true)}
      placeholder={labels.pickerPlaceholder}
      autocomplete="off"
      class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
    />
    {#if open}
      <ul
        class="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-black/10 bg-white shadow-xl"
      >
        {#if results.length === 0}
          <li class="px-3 py-2 text-xs text-[var(--muted)]">{labels.pickerEmpty}</li>
        {:else}
          {#each results as student (student.id)}
            <li>
              <button
                type="button"
                class="w-full px-3 py-2 text-left text-sm hover:bg-black/5"
                onclick={() => choose(student)}
              >
                <span class="block font-medium">{student.name}</span>
                <span class="block text-xs text-[var(--muted)]">
                  {student.roll_no ?? PENDING} · {student.guardian_phone_1}
                </span>
              </button>
            </li>
          {/each}
        {/if}
      </ul>
    {/if}
  {/if}
</div>
