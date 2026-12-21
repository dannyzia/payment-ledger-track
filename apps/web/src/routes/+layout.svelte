<script lang="ts">
  import { onMount } from 'svelte';
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { handleClientGuard } from '$lib/auth/guard';
  import { session } from '$lib/auth/session.svelte';
  import InstallBanner from '$lib/ui/InstallBanner.svelte';
  import UpgradePromptModal from '$lib/ui/UpgradePromptModal.svelte';
  import { initStoragePersistence } from '$lib/pwa/storage';
  import { runDeadBackendGuard } from '$lib/pwa/update';
  import { initPersistentDeviceId } from '$lib/auth/device';
  import '../app.css';

  let { children } = $props();
  let showUpgradeModal = $state(false);

  // Synchronous client navigation guard (Plan 008, PRD §9.3)
  beforeNavigate(({ to, cancel }) => {
    if (to?.url) {
      handleClientGuard(to.url, cancel);
    }
  });

  // Initial page load guard check (Plan 008). Run after the load settles: a goto issued
  // while hydration is still committing the first navigation is dropped, which left a
  // refused deep link showing the Access Denied screen while the address bar still said
  // the refused path.
  afterNavigate(() => {
    handleClientGuard(new URL(window.location.href), () => {});
  });

  // Re-evaluate client guard once asynchronous session resolution settles (Plan 008, CLT-R-015)
  $effect(() => {
    if (!session.loading && typeof window !== 'undefined') {
      handleClientGuard(new URL(window.location.href), () => {});
    }
  });

  onMount(() => {
    // Request persistent storage on initialization (PRD §12)
    initStoragePersistence().catch(console.error);

    // Restore persistent device UUID from @capacitor/preferences across app
    // storage wipes (Plan 019, PRD §9.1); no-op on non-native platforms
    initPersistentDeviceId().catch(console.error);

    // Service worker registration with prompt lifecycle (PRD §9.2, §13; vite-pwa
    // SvelteKit docs: the virtual module must be imported dynamically in onMount)
    void (async () => {
      try {
        if (import.meta.env.DEV) {
          // Dev has no workbox precache (vite.config.ts devOfflineShell serves this
          // worker): network-first with a cached shell, so an offline reload can be
          // exercised locally. Production registration below is untouched.
          await navigator.serviceWorker?.register('/dev-offline-sw.js', { scope: '/' });
          return;
        }
        const { registerSW } = await import('virtual:pwa-register');
        // registerType is 'autoUpdate': a new worker activates (skipWaiting +
        // clientsClaim) and the virtual module reloads the page once (CLT-R-035).
        registerSW({
          immediate: true,
          onRegisterError(error) {
            console.warn('Service worker registration error:', error);
          },
        });

        // Dead-backend guard (CLT-R-035): if the device is online but the baked
        // Supabase origin no longer resolves, force one worker update + reload.
        // Never runs offline (Hard Rule 6) and cannot reload-loop (session flag).
        const supabaseUrl =
          (import.meta.env.PUBLIC_SUPABASE_URL as string | undefined) ||
          (import.meta.env.VITE_SUPABASE_URL as string | undefined) ||
          '';
        void runDeadBackendGuard({
          online: navigator.onLine,
          supabaseUrl,
          sessionStorage: window.sessionStorage,
          getRegistration: () =>
            'serviceWorker' in navigator
              ? navigator.serviceWorker.getRegistration()
              : Promise.resolve(undefined),
          hasController:
            'serviceWorker' in navigator && Boolean(navigator.serviceWorker.controller),
        }).catch((error) => console.warn('Dead-backend update guard failed:', error));
      } catch (error) {
        console.warn('PWA register module unavailable:', error);
      }
    })();

    // Engine version mismatch listener from sync rejection recovery (PRD §6.5, Test #56)
    const handleUpgrade = () => {
      showUpgradeModal = true;
    };
    window.addEventListener('clt:upgrade-required', handleUpgrade);

    return () => {
      window.removeEventListener('clt:upgrade-required', handleUpgrade);
    };
  });
</script>

<div class="min-h-screen bg-[var(--bg)] text-[var(--ink)] antialiased font-sans">
  <InstallBanner />
  <UpgradePromptModal bind:open={showUpgradeModal} />
  {@render children()}
</div>
