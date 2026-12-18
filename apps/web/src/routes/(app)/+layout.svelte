<script lang="ts">
  import { onMount } from 'svelte';
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import Sidebar from '$lib/ui/Sidebar.svelte';
  import FloatingMenu from '$lib/ui/FloatingMenu.svelte';
  import { MOBILE_DOCK_HEIGHT } from '$lib/ui/mobile-dock';
  import CommandPalette from '$lib/ui/CommandPalette.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { session } from '$lib/auth/session.svelte';
  import { syncRunner } from '$lib/sync/runner.svelte';
  import { invalidateInFlightPull, resetSuperCenterCache } from '$lib/sync/pull';
  import { authFetch } from '$lib/api/client';
  import Chip from '$lib/ui/Chip.svelte';
  import { hasCapability } from '$lib/capabilities';
  import { DEMO_BANNER_TEXT, isDemoMode } from '$lib/demo';
  import UpdateNotice from '$lib/ui/UpdateNotice.svelte';

  // CLT-T-096: build-time flag. Unset in production, so the band never renders there.
  const demoMode = isDemoMode();

  let { children } = $props();

  const userRole = $derived(session.user?.role ?? 'staff');
  const userEmail = $derived(session.user?.email ?? '');
  // Platform surface is a capability, not the role string (Plan 023 §6.1).
  const isPlatform = $derived(hasCapability(userRole, 'center.read_all'));
  const centerBadge = $derived(
    isPlatform
      ? 'PLATFORM SUPER-ADMIN'
      : session.user?.centerCode
        ? `${session.user.centerCode} - ${session.user.centerName ?? ''}`.trim()
        : null,
  );
  let isCommandPaletteOpen = $state(false);

  // Super-admin center switcher: 'all' means the global (cross-center) view.
  interface SwitchableCenter {
    id: string;
    code: string;
    name: string;
  }
  let switcherCenters = $state<SwitchableCenter[]>([]);
  let activeCenter = $state('all');

  // Plan 027 §5 client guard: the franchisor may stand only on `/franchisor/*` and its
  // own security screen; every other `(app)` route sends it back to `/franchisor`. Center
  // roles are kept out of `/franchisor/*` (the API routes refuse them too). Decided by
  // the franchisor capability, never by comparing the role string (§6.1).
  function confineFranchisor(pathname: string): boolean {
    if (!session.user) return false;
    const callerRole = session.user.role;
    const onFranchisor = pathname === '/franchisor' || pathname.startsWith('/franchisor/');
    const onSecurity = pathname.startsWith('/admin/super/security');
    if (hasCapability(callerRole, 'franchisor.view')) {
      if (!onFranchisor && !onSecurity) {
        goto('/franchisor');
        return true;
      }
      return false;
    }
    if (onFranchisor) {
      goto('/dashboard');
      return true;
    }
    return false;
  }

  beforeNavigate(({ to, cancel }) => {
    if (!to || !session.user) return;
    const onFranchisor =
      to.url.pathname === '/franchisor' || to.url.pathname.startsWith('/franchisor/');
    const onSecurity = to.url.pathname.startsWith('/admin/super/security');
    if (hasCapability(session.user.role, 'franchisor.view')) {
      if (!onFranchisor && !onSecurity) {
        cancel();
        confineFranchisor(to.url.pathname);
      }
      return;
    }
    if (onFranchisor) {
      cancel();
      confineFranchisor(to.url.pathname);
    }
  });

  // Hard loads skip beforeNavigate: run the same confinement once the first navigation
  // settles and again when the cached session resolves (Plan 027 §5, CLT-T-142 R3).
  afterNavigate(() => {
    if (typeof window !== 'undefined') confineFranchisor(new URL(window.location.href).pathname);
  });

  $effect(() => {
    if (!session.loading && session.user && typeof window !== 'undefined') {
      confineFranchisor(new URL(window.location.href).pathname);
    }
  });

  onMount(() => {
    // The franchisor never syncs: the role has no sync surface (Plan 027 §4, R4).
    if (hasCapability(session.user?.role ?? 'staff', 'franchisor.view')) {
      return () => syncRunner.stop();
    }
    syncRunner.start();
    try {
      activeCenter = sessionStorage.getItem('clt_super_center') || 'all';
    } catch {
      // Private mode: switcher falls back to in-memory state only.
    }
    if (hasCapability(session.user?.role ?? 'staff', 'center.read_all')) void loadSwitcherCenters();
    return () => syncRunner.stop();
  });

  async function loadSwitcherCenters(): Promise<void> {
    try {
      const res = await authFetch('/api/v1/admin/super/centers');
      if (res.ok) {
        const data = await res.json();
        switcherCenters = (data.centers ?? []).map((c: SwitchableCenter) => ({
          id: c.id,
          code: c.code,
          name: c.name,
        }));
      }
    } catch {
      // Switcher stays empty on network failure; badge still shows.
    }
  }

  // Plan 023 steps 6-7: the security screen that proves aal2 lives inside this layout,
  // so the mount-time fetch above runs on an aal1 token and the route refuses it with
  // `403 assurance_required`. Retry once this session has proven its second factor,
  // or the switcher stays empty until the user reloads.
  let centersLoadedForAal2 = $state(false);
  $effect(() => {
    if (!isPlatform || session.aal !== 'aal2' || centersLoadedForAal2) return;
    centersLoadedForAal2 = true;
    void loadSwitcherCenters();
  });

  async function handleCenterSwitch(value: string) {
    activeCenter = value;
    try {
      sessionStorage.setItem('clt_super_center', value);
    } catch {
      // Ignore storage errors
    }
    invalidateInFlightPull();
    await syncRunner.syncNow(() => resetSuperCenterCache());
  }

  function handleKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
      event.preventDefault();
      isCommandPaletteOpen = !isCommandPaletteOpen;
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="flex h-screen flex-col overflow-hidden bg-[var(--bg)] md:flex-row">
  <!-- Desktop Sidebar Navigation Rail — carrier-navy shell region -->
  <div
    class="hidden md:flex flex-col justify-between w-64 border-r border-[var(--pearl-border)] glass on-navy"
  >
    <div class="flex-1 overflow-y-auto">
      <Sidebar role={userRole} />
    </div>

    <!-- User Profile & Sign Out Action (PRD §9.3) -->
    <div
      class="p-4 border-t border-[var(--pearl-border)] flex flex-col gap-2 bg-black/5 dark:bg-white/5"
    >
      {#if centerBadge}
        <Chip>{centerBadge}</Chip>
      {/if}
      {#if isPlatform}
        <label class="flex flex-col gap-1 text-xs text-[var(--muted)]">
          <span>Center Context</span>
          <select
            class="min-h-[44px] rounded-lg border border-[var(--pearl-border)] bg-[var(--surface)] px-2 text-[var(--ink)]"
            value={activeCenter}
            onchange={(e) => handleCenterSwitch(e.currentTarget.value)}
          >
            <option value="all">All Centers (Global)</option>
            {#each switcherCenters as c (c.id)}
              <option value={c.id}>{c.code} - {c.name}</option>
            {/each}
          </select>
        </label>
      {/if}
      <div class="text-xs text-[var(--muted)] truncate font-mono" title={userEmail}>
        {userEmail}
      </div>
      <Button
        variant="default"
        class="w-full text-xs text-[#f0a9ac] hover:bg-white/10 hover:text-[#ffd7d9] min-h-[44px]"
        onclick={() => session.signOut()}
      >
        Sign Out
      </Button>
    </div>
  </div>

  <!-- Mobile Floating Menu Navigation -->
  <div class="md:hidden">
    <FloatingMenu role={userRole} />
  </div>

  <!-- Sync status docks inside the shared coupon head (CouponHead.svelte); the
       shell no longer floats a pill, which rode over every band's top edge. -->

  <!-- Desktop Command Palette Overlay (PRD §14.5) -->
  <CommandPalette
    role={userRole}
    open={isCommandPaletteOpen}
    onclose={() => (isCommandPaletteOpen = false)}
  />

  <!-- Primary Content Landmark. On mobile this column ends above the action dock below, so
       page content is never scrolled underneath the fixed floating pill. -->
  <main id="main-content" class="flex-1 overflow-y-auto">
    <!-- Phase 0: a hand-installed APK learns about a newer build here. -->
    <UpdateNotice />
    {#if demoMode}
      <div
        role="status"
        class="sticky top-0 z-20 w-full border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-[11px] font-semibold text-amber-800 dark:text-amber-300"
      >
        {DEMO_BANNER_TEXT}
      </div>
    {/if}
    {@render children()}
  </main>

  <!-- Mobile action dock. The pill itself is fixed to the viewport; this band is reserved as
       real layout space so the pill always sits on empty chrome instead of on a card. The
       height is shared with the pill's drag bounds through lib/ui/mobile-dock.ts. -->
  <div class="shrink-0 md:hidden" style:height="{MOBILE_DOCK_HEIGHT}px" aria-hidden="true"></div>
</div>
