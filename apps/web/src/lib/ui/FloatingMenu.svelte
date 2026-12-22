<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import { draggable } from './actions/draggable';
  import { MOBILE_DOCK_HEIGHT } from './mobile-dock';
  import { messages } from '../i18n/messages';
  import { triggerHapticTick } from '$lib/native/haptics';
  import { session } from '$lib/auth/session.svelte';
  import { hasCapability, hasCenterCapability } from '$lib/capabilities';
  import type { UserRole } from '@clt/shared';

  interface Props {
    role?: UserRole;
    positionMode?: 'free' | 'bottom' | 'left' | 'right';
  }

  let { role = 'staff', positionMode = 'free' }: Props = $props();

  let expanded = $state(false);
  // Head-office (franchisor) mobile links are gated on the franchisor-only capability.
  const isFranchisor = $derived(hasCapability(role, 'franchisor.view'));

  function toggleMenu() {
    expanded = !expanded;
  }

  // CLT-T-170: the layout keeps this component mounted across navigations, so an open
  // panel stayed over the dock (and the ☰ button) after a link was tapped. Close it
  // whenever a navigation commits.
  afterNavigate(() => {
    expanded = false;
  });

  async function handleSnap(pos: { source?: string }) {
    // PRD §14.5: buzz only on a physical drag-release snap, never on
    // keyboard navigation (no source) or double-tap resets (Plan 019 §10.4)
    if (pos.source === 'drag') {
      await triggerHapticTick();
    }
  }

  // PRD §9.3: signing out must be reachable at every width. The sidebar action
  // is `hidden md:flex`, so before this the only way out at phone width was to
  // clear storage; CLT-R-019.
  async function handleSignOut() {
    expanded = false;
    await session.signOut();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && expanded) {
      expanded = false;
      return;
    }
    // CLT-T-050: only the region itself owns Enter/Space. Keys that bubble from
    // the New Entry link or the ☰ button must keep their native activation —
    // preventDefault() here cancelled the anchor's navigation and the button's
    // onclick. Both children are already keyboard-operable on their own.
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleMenu();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- Justification: the region is a draggable, keyboard-operable floating menu; Svelte's static rule cannot model tabindex on role="region" (see DECISIONS.md CLT-D-010) -->
<!-- The transform lives on this anchor, but the drag action lives on the pill-sized box below:
     the expanded panel is absolutely positioned, so it never changes the node's measured height.
     When the panel was inside the measured node, opening the menu tripled its height, the dock
     re-docked against that height and pushed the pill and the panel's links off-screen — taps
     aimed from the accessibility tree then landed on empty chrome. -->
<div class="fixed top-0 left-0 z-40 md:hidden">
  <div
    use:draggable={{
      storageKey: 'clt-floating-menu-pos',
      positionMode,
      reservedBottom: MOBILE_DOCK_HEIGHT,
      onSnap: handleSnap,
    }}
    class="relative touch-none select-none outline-none"
    id="floating-action-menu"
    tabindex="0"
    role="region"
    aria-label={messages.ui.mobileRegion}
    onkeydown={handleKeydown}
  >
    <div
      class="glass on-navy rounded-full p-2 flex items-center gap-2 shadow-xl border border-[var(--pearl-border)]"
    >
      <!-- PRD §14.5: the collapsed pill shows "the primary action plus a handle".
         The grip is a 44x44 touch target that is deliberately *not* a control,
         so a press on it is never retargeted to the link beside it (CLT-R-013).
         Purely an affordance: dragging works from any part of the pill. -->
      <span
        class="flex items-center justify-center gap-[3px] min-w-[44px] min-h-[44px] touch-none cursor-grab active:cursor-grabbing"
        data-drag-handle
        aria-hidden="true"
      >
        <span class="w-[2px] h-[14px] rounded-full bg-[var(--ink)] opacity-40"></span>
        <span class="w-[2px] h-[14px] rounded-full bg-[var(--ink)] opacity-40"></span>
      </span>

      <!-- draggable="false": a mouse press on this link started the browser's own
           link drag, which fires dragstart and then pointercancel, so the pill's drag
           gesture was cancelled after one move and the release snapped it back
           (CLT-T-050 g: it moved 6px instead of snapping to the far edge). -->
      {#if !isFranchisor}
        <a
          href="/entries/new"
          draggable="false"
          class="btn-glass btn-stamp rounded-full px-4 py-2 flex items-center gap-1.5 text-sm font-semibold"
          aria-label={messages.menu.newEntry}
        >
          <span aria-hidden="true">+</span>
          <span class="btn-label text-white">{messages.menu.newEntry}</span>
        </a>
      {/if}

      <button
        type="button"
        onclick={toggleMenu}
        class="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/10"
        aria-expanded={expanded}
        aria-controls="mobile-nav-panel"
        aria-label={messages.ui.toggleMenu}
      >
        <svg width="18" height="14" viewBox="0 0 18 14" fill="none" aria-hidden="true">
          <path
            d="M1 1h16M1 7h16M1 13h16"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
  </div>

  <!-- The panel is a fixed sheet anchored above the dock band rather than a child of the
       transformed pill: a transformed ancestor becomes the containing block for fixed
       descendants, and anchoring to the pill would push the panel off-screen whenever the
       pill sits at the left edge. -->
  {#if expanded}
    <nav
      id="mobile-nav-panel"
      aria-label={messages.ui.mainNav}
      style:bottom="{MOBILE_DOCK_HEIGHT}px"
      class="glass on-navy rounded-2xl p-3 fixed left-3 right-3 flex flex-col gap-1 shadow-2xl max-h-[60vh] overflow-y-auto"
    >
      <!-- Plan 027 §5: the franchisor keeps its own read-only mobile links; center
           destinations are hidden because the role has no sync or center surface. -->
      {#if isFranchisor}
        <a
          href="/franchisor"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.franchisorOverview}
        </a>
        <a
          href="/franchisor/students"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.franchisorStudents}
        </a>
        <a
          href="/franchisor/commission"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.franchisorCommission}
        </a>
        <a
          href="/franchisor/access-log"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.franchisorAccessLog}
        </a>
      {:else}
        <a
          href="/dashboard"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.dashboard}
        </a>
        <a
          href="/ledger"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.ledger}
        </a>
      {/if}
      <!-- Plan 024/025: the student register and monthly dues are center destinations
           for every role that may record a fee (the mobile menu keeps its own copy). -->
      {#if !isFranchisor && hasCenterCapability(role, 'entry.create')}
        <a
          href="/pending"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.pending}
        </a>
        <a
          href="/students"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.students}
        </a>
        <a
          href="/expenses"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.expenses}
        </a>
      {/if}
      {#if hasCenterCapability(role, 'report.read')}
        <!-- Reports is a center capability held by Admin and Owner; staff must not see
             the link (CLT-R-031). -->
        <a
          href="/reports"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.reports}
        </a>
        <a
          href="/settlements"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.settlements}
        </a>
        <a
          href="/reconcile"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.reconcile}
        </a>
        <a
          href="/admin"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          {messages.menu.admin}
        </a>
        <!-- /admin/settings is the only settings screen the app ships (PRD §13);
             the old /settings href led to a 404 (found by the E2E link sweep). -->
        <a
          href="/admin/settings"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center border-t border-black/10 dark:border-white/10 mt-1"
        >
          {messages.menu.settings}
        </a>
      {/if}
      <!-- Platform links follow the capability registry, not the role string. -->
      {#if hasCapability(role, 'center.read_all')}
        <a
          href="/admin/super"
          class="px-4 py-2.5 rounded-xl bg-white/10 text-sm font-semibold text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Fleet Dashboard
        </a>
        <a
          href="/admin/super/users"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Fleet Users
        </a>
        <a
          href="/admin/super/devices"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Fleet Devices
        </a>
        <a
          href="/admin/super/centers"
          class="px-4 py-2.5 rounded-xl bg-white/10 text-sm font-semibold text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Franchise Centers
        </a>
      {/if}
      {#if hasCapability(role, 'center.edit')}
        <a
          href="/admin/super/rates"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Franchise Rates
        </a>
      {/if}
      {#if hasCapability(role, 'ledger.read_all')}
        <a
          href="/admin/super/ledger"
          class="px-4 py-2.5 rounded-xl bg-white/10 text-sm font-semibold text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Cross-Center Ledger
        </a>
        <a
          href="/admin/super/search"
          class="px-4 py-2.5 rounded-xl bg-white/10 text-sm font-semibold text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Global Search
        </a>
      {/if}
      {#if hasCapability(role, 'audit.read_all')}
        <a
          href="/admin/audit"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          Audit Trail
        </a>
      {/if}
      {#if hasCapability(role, 'security.manage')}
        <a
          href="/admin/super/release"
          class="px-4 py-2.5 rounded-xl hover:bg-white/10 text-sm text-[var(--ink)] min-h-[44px] flex items-center"
        >
          App Release
        </a>
      {/if}
      <button
        type="button"
        id="btn-mobile-sign-out"
        onclick={handleSignOut}
        class="px-4 py-2.5 rounded-xl hover:bg-red-500/10 text-sm text-red-600 min-h-[44px] flex items-center text-left border-t border-black/10 dark:border-white/10 mt-1"
      >
        {messages.ui.signOut}
      </button>
    </nav>
  {/if}
</div>
