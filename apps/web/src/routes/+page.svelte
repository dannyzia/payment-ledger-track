<script lang="ts">
  import { goto } from '$app/navigation';
  import { session } from '$lib/auth/session.svelte';

  $effect(() => {
    if (session.loading) return;

    if (session.user && session.user.active && !session.authMissing) {
      if (session.user.role === 'super_admin' && session.aal !== 'aal2') {
        goto('/admin/super/security');
      } else {
        goto('/dashboard');
      }
    } else {
      goto('/login');
    }
  });
</script>

<!-- The first in-app screen: the brand mark and name on the splash's dark blue, so the
     hand-off from the native splash shows no change of colour. Static image, no animation,
     so it cannot slow the redirect. -->
<main
  class="min-h-screen flex flex-col items-center justify-center gap-4 px-6"
  style="background: #004E98"
>
  <img
    src="/images/brand-logo-group.png"
    alt="dp Ledger Track"
    class="w-72 max-w-[64vw]"
    width="1134"
    height="827"
  />
  <p class="sr-only">Loading ledger workspace…</p>
</main>
