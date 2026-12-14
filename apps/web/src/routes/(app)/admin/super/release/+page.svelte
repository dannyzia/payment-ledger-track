<script lang="ts">
  import { onMount } from 'svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { apiFetch } from '$lib/api';
  import { session } from '$lib/auth/session.svelte';
  import { hasCapability } from '$lib/capabilities';
  import { APP_VERSION } from '$lib/app-version';

  /**
   * Phase 0 of the student-fees plan: publish the newest APK and the oldest build the
   * app still supports (SA-CFG-04). Every install compares its own build against this
   * row and shows "Update available" or a notice it cannot dismiss.
   *
   * The route is the platform seat's (`/api/v1/admin/super/app-release`); this screen
   * only offers the form when the capability registry licenses it.
   */
  interface Release {
    latestVersion: string;
    minimumVersion: string;
    downloadUrl: string;
    notes: string | null;
    updatedAt: string | null;
  }

  const canManage = $derived(hasCapability(session.user?.role ?? 'staff', 'security.manage'));

  let loading = $state(true);
  let saving = $state(false);
  let errorMessage = $state('');
  let notice = $state('');
  let savedAt = $state<string | null>(null);

  let latestVersion = $state('1.0.2');
  let minimumVersion = $state('1.0.0');
  let downloadUrl = $state('/downloads/dp-ledger-track.apk');
  let notes = $state('');

  onMount(() => {
    if (canManage) void load();
  });

  async function load(): Promise<void> {
    loading = true;
    errorMessage = '';
    try {
      const res = await apiFetch('/api/v1/admin/super/app-release');
      if (!res.ok) {
        errorMessage = 'Could not read the published release.';
        return;
      }
      const data = await res.json();
      const release = data.release as Release | null;
      if (release) {
        latestVersion = release.latestVersion;
        minimumVersion = release.minimumVersion;
        downloadUrl = release.downloadUrl;
        notes = release.notes ?? '';
        savedAt = release.updatedAt;
      }
    } catch {
      errorMessage = 'Could not reach the server. Try again when you are online.';
    } finally {
      loading = false;
    }
  }

  async function save(): Promise<void> {
    saving = true;
    errorMessage = '';
    notice = '';
    try {
      const res = await apiFetch('/api/v1/admin/super/app-release', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          latestVersion: latestVersion.trim(),
          minimumVersion: minimumVersion.trim(),
          downloadUrl: downloadUrl.trim(),
          notes: notes.trim() === '' ? null : notes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errorMessage = typeof data.error === 'string' ? data.error : 'The release was not saved.';
        return;
      }
      notice = 'Release published. Every install below the newest build now sees the notice.';
      await load();
    } catch {
      errorMessage = 'Could not reach the server. Try again when you are online.';
    } finally {
      saving = false;
    }
  }
</script>

<CouponHead
  tab="PLATFORM"
  title="App Release"
  subtitle="Newest APK and the oldest build this app still supports"
/>

{#if !canManage}
  <Card>
    <p class="text-sm text-[var(--muted)]">The platform seat publishes the app release.</p>
  </Card>
{:else}
  <div class="grid gap-4 md:grid-cols-[minmax(0,1fr)_320px]">
    <Card>
      <h2 class="mb-3 text-sm font-semibold text-[var(--ink)]">Published release</h2>
      {#if loading}
        <p class="text-sm text-[var(--muted)]">Reading the published release…</p>
      {:else}
        <div class="flex flex-col gap-4">
          <label class="flex flex-col gap-1 text-xs text-[var(--muted)]">
            <span>Newest version (MAJOR.MINOR.PATCH)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"
              bind:value={latestVersion}
              inputmode="numeric"
              placeholder="1.0.3"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs text-[var(--muted)]">
            <span>Oldest supported version (below this, the notice cannot be dismissed)</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"
              bind:value={minimumVersion}
              inputmode="numeric"
              placeholder="1.0.0"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs text-[var(--muted)]">
            <span>Download path</span>
            <input
              class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"
              bind:value={downloadUrl}
              placeholder="/downloads/dp-ledger-track.apk"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs text-[var(--muted)]">
            <span>Note (optional)</span>
            <textarea
              class="min-h-[80px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)]"
              bind:value={notes}
              maxlength="500"
            ></textarea>
          </label>

          {#if errorMessage}
            <p role="alert" class="text-xs font-semibold text-red-700 dark:text-red-300">
              {errorMessage}
            </p>
          {/if}
          {#if notice}
            <p role="status" class="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              {notice}
            </p>
          {/if}

          <div class="flex items-center gap-3">
            <Button onclick={save} loading={saving} disabled={saving}>Publish release</Button>
            {#if savedAt}
              <span class="text-xs text-[var(--muted)]">Last changed {savedAt.slice(0, 10)}</span>
            {/if}
          </div>
        </div>
      {/if}
    </Card>

    <Card>
      <h2 class="mb-2 text-sm font-semibold text-[var(--ink)]">What each install sees</h2>
      <ul class="flex flex-col gap-2 text-xs text-[var(--muted)]">
        <li>On the newest version: no notice.</li>
        <li>
          Between the two numbers: “Update available”, with a download link. The staff member can
          dismiss it until the next release.
        </li>
        <li>Below the oldest supported version: a notice that stays until the app is updated.</li>
      </ul>
      <p class="mt-3 text-xs text-[var(--muted)]">
        This build is <span class="font-mono text-[var(--ink)]">{APP_VERSION}</span>. Raise
        <span class="font-mono">apps/web/src/lib/app-version.ts</span> when you build a new APK,
        copy it into <span class="font-mono">static/downloads/</span>, and publish the same number
        here.
      </p>
    </Card>
  </div>
{/if}
