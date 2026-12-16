<script lang="ts">
  import { onMount } from 'svelte';
  import { apiFetch, resolveApiUrl } from '$lib/api';
  import {
    APP_VERSION,
    updateState,
    type PublishedRelease,
    type UpdateState,
  } from '$lib/app-version';
  import { messages } from '$lib/i18n/messages';
  import { openExternallyInApp } from '$lib/native/external-link';

  /**
   * The update notice for a hand-installed APK (Phase 0, step 2).
   *
   * One request on mount; offline it stays silent and tries again on the next page load.
   *  - a newer build exists  → dismissible band, remembered per version;
   *  - this build is below the supported floor → the band stays until the app is updated.
   */
  const DISMISS_KEY = 'clt_update_dismissed_version';

  let release = $state<PublishedRelease | null>(null);
  let update = $state<UpdateState>('current');
  let dismissed = $state(false);

  const downloadHref = $derived(release ? resolveApiUrl(release.downloadUrl) : '#');

  onMount(async () => {
    try {
      const res = await apiFetch('/api/v1/app/version');
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data?.latestVersion !== 'string' || typeof data?.minimumVersion !== 'string') {
        return;
      }
      const published: PublishedRelease = {
        latestVersion: data.latestVersion,
        minimumVersion: data.minimumVersion,
        downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : '',
        notes: typeof data.notes === 'string' ? data.notes : null,
      };
      release = published;
      update = updateState(APP_VERSION, published);
      try {
        dismissed = localStorage.getItem(DISMISS_KEY) === published.latestVersion;
      } catch {
        // Private mode: the band simply stays for this session.
      }
    } catch {
      // No network: nothing to compare against yet.
    }
  });

  function dismiss() {
    dismissed = true;
    try {
      if (release) localStorage.setItem(DISMISS_KEY, release.latestVersion);
    } catch {
      // Ignore storage errors.
    }
  }

  function followDownload(event: MouseEvent) {
    // Inside the APK a target="_blank" anchor is inert; the helper hands the URL to the
    // phone's browser instead.
    if (release && openExternallyInApp(downloadHref)) event.preventDefault();
  }
</script>

{#if release && downloadHref && update === 'required'}
  <div
    role="alert"
    class="sticky top-0 z-30 flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-red-500/40 bg-red-500/15 px-4 py-2 text-center text-[11px] font-semibold text-red-800 dark:text-red-300"
  >
    <span>{messages.update.requiredTitle} — {messages.update.requiredBody}</span>
    <a
      href={downloadHref}
      target="_blank"
      rel="noopener"
      onclick={followDownload}
      class="rounded-lg bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white min-h-[32px] inline-flex items-center"
    >
      {messages.update.download}
    </a>
  </div>
{:else if release && downloadHref && update === 'available' && !dismissed}
  <div
    role="status"
    class="sticky top-0 z-30 flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-[11px] font-semibold text-amber-800 dark:text-amber-300"
  >
    <span>{messages.update.availableTitle} — {messages.update.availableBody}</span>
    <a
      href={downloadHref}
      target="_blank"
      rel="noopener"
      onclick={followDownload}
      class="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white min-h-[32px] inline-flex items-center"
    >
      {messages.update.download}
    </a>
    <button
      type="button"
      onclick={dismiss}
      aria-label={messages.update.dismissAria}
      class="px-2 py-1.5 text-[11px] underline min-h-[32px]"
    >
      {messages.update.dismiss}
    </button>
  </div>
{/if}
