<script lang="ts">
  import { goto } from '$app/navigation';
  import { session } from '$lib/auth/session.svelte';
  import { messages } from '$lib/i18n/messages';

  // Signed-in seats keep today's redirects; an unauthenticated visitor stays on the
  // public landing page below instead of being sent to /login.
  $effect(() => {
    if (session.loading) return;

    if (session.user && session.user.active && !session.authMissing) {
      if (session.user.role === 'super_admin' && session.aal !== 'aal2') {
        goto('/admin/super/security');
      } else {
        goto('/dashboard');
      }
    }
  });

  const signedIn = $derived(
    !session.loading && session.user !== null && session.user.active && !session.authMissing,
  );
</script>

<svelte:head>
  <title>{messages.landing.pageTitle}</title>
</svelte:head>

{#if session.loading || signedIn}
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
{:else}
  <main class="min-h-screen app-bg px-4 py-8 sm:px-6 lg:px-10">
    <div class="mx-auto w-full max-w-4xl flex flex-col gap-6 my-auto">
      <section class="glass overflow-hidden">
        <div class="on-navy px-6 sm:px-8 py-4 flex items-center gap-3">
          <span class="coupon-tab shrink-0">{messages.landing.badge}</span>
          <h1 class="text-lg sm:text-xl font-bold tracking-tight text-[var(--ink)]">
            {messages.app.title}
          </h1>
        </div>
        <div class="p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center gap-5">
          <img
            src="/icons/icon-192.png"
            alt={messages.login.iconAlt}
            class="w-14 h-14 rounded-xl shadow-sm border border-[var(--pearl-border)] object-cover shrink-0"
          />
          <div class="min-w-0">
            <h2 class="text-base font-semibold text-[var(--ink)] mb-1">
              {messages.landing.aboutTitle}
            </h2>
            <p class="text-sm text-[var(--muted)] leading-relaxed">
              {messages.landing.about}
            </p>
          </div>
        </div>
      </section>

      <section aria-label={messages.landing.downloadsTitle}>
        <h2 class="tab-caps text-xs text-[var(--muted)] mb-3">
          {messages.landing.downloadsTitle}
        </h2>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <!-- Android APK -->
          <div class="glass p-5 flex flex-col gap-4" data-testid="landing-android">
            <div class="flex items-center gap-2.5 min-w-0">
              <div
                class="w-10 h-10 rounded-xl bg-[#83CDF4] text-white flex items-center justify-center shrink-0 shadow-sm"
              >
                <svg class="w-5 h-5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M17.523 15.3414c-.5511 0-.9993-.4486-.9993-.9997s.4482-.9993.9993-.9993c.551 0 .9993.4482.9993.9993.0001.5511-.4483.9997-.9993.9997m-11.046 0c-.5511 0-.9993-.4486-.9993-.9997s.4482-.9993.9993-.9993c.5511 0 .9993.4482.9993.9993 0 .5511-.4482.9997-.9993.9997m11.4045-6.02l1.9973-3.4592a.416.416 0 00-.1521-.5676.416.416 0 00-.5676.1521l-2.0223 3.503C15.5902 8.4116 13.8533 8.125 12 8.125c-1.8533 0-3.5902.2866-5.1368.8247L4.8409 5.4467a.4161.4161 0 00-.5677-.1521.4157.4157 0 00-.1521.5676l1.9973 3.4592C2.6889 11.1867.3432 14.6589 0 18.761h24c-.3432-4.1021-2.6889-7.5743-6.1185-9.4396"
                  />
                </svg>
              </div>
              <div class="min-w-0">
                <h3 class="text-sm font-bold text-[var(--ink)] leading-snug break-words">
                  {messages.landing.android.title}
                </h3>
                <p class="text-[11px] text-[var(--muted)] leading-snug break-words">
                  {messages.landing.android.meta}
                </p>
              </div>
            </div>
            <a
              href="/downloads/dp-ledger-track.apk"
              download="dp-ledger-track.apk"
              class="mt-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--ink)] text-[var(--bg)] hover:opacity-90 font-semibold text-xs transition-opacity shadow-sm min-h-[44px]"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="w-3.5 h-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                stroke-width="2.5"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
              <span>{messages.landing.android.action}</span>
            </a>
          </div>

          <!-- Windows MSI -->
          <div class="glass p-5 flex flex-col gap-4" data-testid="landing-windows">
            <div class="flex items-center gap-2.5 min-w-0">
              <div
                class="w-10 h-10 rounded-xl bg-[var(--accent-2)] text-white flex items-center justify-center shrink-0 shadow-sm"
              >
                <svg class="w-5 h-5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24L10.949 22.8z"
                  />
                </svg>
              </div>
              <div class="min-w-0">
                <h3 class="text-sm font-bold text-[var(--ink)] leading-snug break-words">
                  {messages.landing.windows.title}
                </h3>
                <p class="text-[11px] text-[var(--muted)] leading-snug break-words">
                  {messages.landing.windows.meta}
                </p>
              </div>
            </div>
            <a
              href="/downloads/dp-ledger-track.msi"
              download="dp-ledger-track.msi"
              class="mt-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--ink)] text-[var(--bg)] hover:opacity-90 font-semibold text-xs transition-opacity shadow-sm min-h-[44px]"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="w-3.5 h-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                stroke-width="2.5"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
              <span>{messages.landing.windows.action}</span>
            </a>
          </div>

          <!-- Login -->
          <div class="glass p-5 flex flex-col gap-4" data-testid="landing-login">
            <div class="flex items-center gap-2.5 min-w-0">
              <div
                class="w-10 h-10 rounded-xl bg-[var(--surface)] border border-[var(--pearl-border)] text-[var(--accent)] flex items-center justify-center shrink-0"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3"
                  />
                </svg>
              </div>
              <div class="min-w-0">
                <h3 class="text-sm font-bold text-[var(--ink)] leading-snug break-words">
                  {messages.landing.loginTitle}
                </h3>
                <p class="text-[11px] text-[var(--muted)] leading-snug break-words">
                  {messages.landing.loginMeta}
                </p>
              </div>
            </div>
            <a
              href="/login"
              class="btn-stamp mt-auto inline-flex items-center justify-center px-4 py-2 rounded-[var(--radius)] font-semibold text-xs min-h-[44px]"
            >
              <span class="btn-label">{messages.landing.loginAction}</span>
            </a>
          </div>
        </div>
      </section>
    </div>
  </main>
{/if}
