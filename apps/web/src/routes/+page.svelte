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
      <!-- Hero -->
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
          <p class="text-sm text-[var(--muted)] leading-relaxed min-w-0 sm:flex-1">
            {messages.app.subtitle}
          </p>
          <a
            href="/login"
            data-testid="landing-login"
            class="btn-stamp w-full sm:w-auto inline-flex items-center justify-center px-6 py-2 rounded-[var(--radius)] font-semibold text-sm min-h-[44px] shrink-0"
          >
            <span class="btn-label">{messages.landing.loginAction}</span>
          </a>
        </div>
      </section>

      <!-- About -->
      <section class="glass p-6 sm:p-8">
        <h2 class="text-base font-semibold text-[var(--ink)] mb-2">
          {messages.landing.aboutTitle}
        </h2>
        <p class="text-sm text-[var(--muted)] leading-relaxed">
          {messages.landing.about}
        </p>
      </section>

      <!-- Key features -->
      <section aria-label={messages.landing.featuresTitle}>
        <h2 class="tab-caps text-xs text-[var(--muted)] mb-3">
          {messages.landing.featuresTitle}
        </h2>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div class="glass p-3 flex flex-col gap-1">
            <span class="text-base" aria-hidden="true">⚡</span>
            <span class="text-xs font-semibold text-[var(--ink)]">
              {messages.landing.features.fastEntryValue}
            </span>
            <span class="text-[10px] text-[var(--muted)]">
              {messages.landing.features.fastEntry}
            </span>
          </div>
          <div class="glass p-3 flex flex-col gap-1">
            <span class="text-base" aria-hidden="true">📴</span>
            <span class="text-xs font-semibold text-[var(--ink)]">
              {messages.landing.features.offline}
            </span>
            <span class="text-[10px] text-[var(--muted)]">
              {messages.landing.features.offlineValue}
            </span>
          </div>
          <div class="glass p-3 flex flex-col gap-1">
            <span class="text-base" aria-hidden="true">🧮</span>
            <span class="text-xs font-semibold text-[var(--ink)]">
              {messages.landing.features.splits}
            </span>
            <span class="text-[10px] text-[var(--muted)]">
              {messages.landing.features.splitsValue}
            </span>
          </div>
          <div class="glass p-3 flex flex-col gap-1">
            <span class="text-base" aria-hidden="true">⚖️</span>
            <span class="text-xs font-semibold text-[var(--ink)]">
              {messages.landing.features.reconciliation}
            </span>
            <span class="text-[10px] text-[var(--muted)]">
              {messages.landing.features.reconciliationValue}
            </span>
          </div>
        </div>
      </section>

      <!-- Downloads -->
      <section aria-label={messages.landing.downloadsTitle}>
        <h2 class="tab-caps text-xs text-[var(--muted)] mb-3">
          {messages.landing.downloadsTitle}
        </h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 items-stretch">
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
            <!-- QR scan: phone downloads the same APK. The button above stays the primary path. -->
            <div
              class="flex items-center gap-3 p-2.5 rounded-xl bg-white/70 dark:bg-black/30 border border-[var(--pearl-border)]"
            >
              <div class="p-1 rounded-lg bg-white shrink-0 border border-slate-200/80 shadow-sm">
                <img
                  src="/images/apk-qr.svg"
                  alt={messages.landing.qrAlt}
                  class="w-16 h-16 sm:w-18 sm:h-18"
                  width="72"
                  height="72"
                />
              </div>
              <div class="text-xs text-[var(--muted)] leading-tight min-w-0">
                <div class="font-bold text-[var(--ink)] mb-0.5">{messages.landing.qrTitle}</div>
                <p class="text-[11px] text-[var(--muted)] leading-relaxed">
                  {messages.landing.qrBody}
                </p>
              </div>
            </div>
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
        </div>
      </section>

      <!-- Contact -->
      <section aria-label={messages.landing.contactTitle}>
        <h2 class="tab-caps text-xs text-[var(--muted)] mb-3">
          {messages.landing.contactTitle}
        </h2>
        <p class="text-xs text-[var(--muted)] mb-3">{messages.landing.contactMeta}</p>
        <div class="flex flex-col sm:flex-row gap-2">
          <a
            href="https://wa.me/8801613249520?text=Hello%2C%20I%20would%20like%20to%20register%20a%20new%20center%20for%20dp%20Ledger%20Track."
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs shadow-sm transition-colors min-h-[44px]"
          >
            <svg class="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"
              />
            </svg>
            <span>+8801613249520</span>
          </a>

          <a
            href="mailto:admin@klt.digital-papyrus.com?subject=dp%20Ledger%20Track%20-%20Center%20Registration%20%2F%20Support"
            class="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-medium text-xs shadow-sm transition-colors min-h-[44px]"
          >
            <svg
              class="w-4 h-4 fill-none stroke-current"
              stroke-width="2"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
              />
            </svg>
            <span>admin@klt.digital-papyrus.com</span>
          </a>
        </div>
      </section>
    </div>
  </main>
{/if}
