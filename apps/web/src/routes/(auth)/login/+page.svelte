<script lang="ts">
  import { supabase } from '$lib/supabase/client';
  import { session } from '$lib/auth/session.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { messages } from '$lib/i18n/messages';
  import { goto } from '$app/navigation';
  import {
    DEMO_BANNER_TEXT,
    DEMO_LOGIN_EMAIL,
    DEMO_LOGIN_PASSWORD,
    demoLinkUrl,
    isDemoMode,
  } from '$lib/demo';
  import { openExternallyInApp } from '$lib/native/external-link';

  // CLT-T-096: build-time flag; false in production, so nothing below renders there.
  const demoMode = isDemoMode();
  // CLT-T-100: the demo address for this build, or null when it must not be offered.
  const demoLink = demoLinkUrl();

  let email = $state('');
  let password = $state('');
  let showPassword = $state(false);
  let loading = $state(false);
  let errorMessage = $state('');

  async function handleLogin(e: SubmitEvent) {
    e.preventDefault();
    loading = true;
    errorMessage = '';

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        throw new Error(error.message);
      }

      if (data.session) {
        await session.syncFromSupabaseSession(data.session);
        // A withheld center is signed out during revalidation (Plan 023 step 3);
        // navigating on would open the shell with no session behind it.
        if (session.user) {
          await session.refreshAssurance();
          // Plan 023 step 6: the platform seat proves its factor before the panel opens.
          if (session.user.role === 'super_admin' && session.aal !== 'aal2') {
            goto('/admin/super/security');
          } else {
            goto('/dashboard');
          }
        }
      }
    } catch (err: unknown) {
      errorMessage =
        err instanceof Error
          ? err.message || messages.login.invalidCredentials
          : messages.login.invalidCredentials;
    } finally {
      loading = false;
    }
  }
</script>

<div class="min-h-screen flex items-center justify-center p-4 sm:p-6 lg:p-10 app-bg">
  <div class="w-full max-w-5xl flex flex-col lg:flex-row gap-6 lg:gap-8 items-stretch my-auto">
    <!-- Portion 1: Sign In (Mobile: Top, Desktop: Left) -->
    <div class="w-full lg:w-5/12 flex flex-col">
      <div
        class="glass p-6 sm:p-8 rounded-2xl border border-[var(--pearl-border)] shadow-xl flex-1 flex flex-col justify-between"
      >
        <div>
          <!-- Header -->
          <div class="flex items-center gap-3 mb-6">
            <img
              src="/icons/icon-192.png"
              alt={messages.login.iconAlt}
              class="w-11 h-11 rounded-xl shadow-sm border border-[#83CDF4]/40 object-cover"
            />
            <div>
              <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">
                {messages.app.title}
              </h1>
              <p class="text-xs text-[var(--muted)]">{messages.app.subtitle}</p>
            </div>
          </div>

          <!-- Coupon head: navy band with the SIGN IN tab-cap -->
          <div class="on-navy -mx-6 sm:-mx-8 px-6 sm:px-8 py-3 mb-5">
            <div class="flex items-center gap-3">
              <span class="coupon-tab shrink-0">{messages.login.tab}</span>
              <div class="min-w-0">
                <h2 class="text-base font-semibold text-[var(--ink)]">{messages.login.heading}</h2>
                <p class="text-xs text-[var(--muted)] mt-0.5">{messages.login.subheading}</p>
              </div>
            </div>
          </div>

          <!-- The public demo prints its fixed login: same every month, so the text never goes stale. -->
          <!-- CLT-T-100: the production login offers the demo. `demoLink` is null when
               PUBLIC_DEMO_URL is unset, unparsable or not https, and always null on the
               demo deployment, so this block is simply absent wherever it does not belong. -->
          {#if demoLink}
            <a
              href={demoLink}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="demo-link"
              class="mb-4 flex w-full items-center justify-between gap-3 min-h-[44px] px-4 py-4 rounded-xl border border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--ink)] font-semibold text-sm hover:bg-[var(--accent)]/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 transition-colors"
              onclick={(event) => {
                if (!demoLink) return;
                if (openExternallyInApp(demoLink)) event.preventDefault();
              }}
            >
              <span>
                {messages.login.tryDemo}
                <span class="block text-[11px] font-normal text-[var(--muted)] mt-0.5">
                  {messages.login.tryDemoHint}
                </span>
              </span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="w-4 h-4 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M14 5h5v5m0-5l-9 9M19 14v5a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h5"
                />
              </svg>
            </a>
          {/if}

          {#if demoMode}
            <div
              class="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5"
              data-testid="demo-login-panel"
            >
              <p
                class="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400"
              >
                {messages.demo.loginHeading}
              </p>
              <p class="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                {messages.demo.loginBody}
              </p>
              <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt class="font-semibold text-[var(--muted)]">{messages.demo.emailLabel}</dt>
                <dd class="font-mono text-[var(--ink)] break-all">{DEMO_LOGIN_EMAIL}</dd>
                <dt class="font-semibold text-[var(--muted)]">{messages.demo.passwordLabel}</dt>
                <dd class="font-mono text-[var(--ink)] break-all">{DEMO_LOGIN_PASSWORD}</dd>
              </dl>
              <p class="mt-2 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                {DEMO_BANNER_TEXT}
              </p>
            </div>
          {/if}

          {#if errorMessage}
            <div
              role="alert"
              class="p-3 mb-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs font-medium"
            >
              {errorMessage}
            </div>
          {/if}

          <form onsubmit={handleLogin} class="flex flex-col gap-4">
            <div>
              <label for="login-email" class="block text-xs font-semibold text-[var(--muted)] mb-1">
                {messages.login.emailLabel}
              </label>
              <input
                id="login-email"
                type="email"
                required
                autocomplete="email"
                bind:value={email}
                class="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--pearl-border)] bg-white/50 dark:bg-black/20 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                placeholder={messages.login.emailPlaceholder}
              />
            </div>

            <div>
              <label
                for="login-password"
                class="block text-xs font-semibold text-[var(--muted)] mb-1"
              >
                {messages.login.passwordLabel}
              </label>
              <div class="relative flex items-center">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autocomplete="current-password"
                  bind:value={password}
                  class="w-full pl-4 pr-12 py-2.5 min-h-[44px] rounded-xl border border-[var(--pearl-border)] bg-white/50 dark:bg-black/20 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  class="absolute right-0.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)] focus:outline-none"
                  onclick={() => (showPassword = !showPassword)}
                  aria-label={showPassword
                    ? messages.login.hidePassword
                    : messages.login.showPassword}
                  title={showPassword ? messages.login.hidePassword : messages.login.showPassword}
                >
                  {#if showPassword}
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="w-5 h-5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18"
                      />
                    </svg>
                  {:else}
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="w-5 h-5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                      />
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                      />
                    </svg>
                  {/if}
                </button>
              </div>
            </div>

            <div class="mt-2">
              <Button type="submit" class="btn-stamp w-full min-h-[44px]" {loading}>
                {messages.login.submit}
              </Button>
            </div>
          </form>
        </div>

        <div class="mt-6 pt-4 border-t border-[var(--pearl-border)] text-center">
          <p class="text-xs text-[var(--muted)]">
            <span class="hidden lg:inline">{messages.login.onboardingHintDesktop} &rarr;</span>
            <span class="lg:hidden">{messages.login.onboardingHintMobile} &darr;</span>
          </p>
        </div>
      </div>
    </div>

    <!-- Portion 2: Sign Up Details & App Write-up (Mobile: Following/Bottom, Desktop: Right) -->
    <div class="w-full lg:w-7/12 flex flex-col">
      <div
        class="glass p-6 sm:p-8 rounded-2xl border border-[var(--pearl-border)] shadow-xl flex-1 flex flex-col justify-between gap-6"
      >
        <!-- Header & App Overview -->
        <div>
          <div class="flex flex-wrap items-center justify-end gap-2 mb-3">
            <span class="text-[10px] carbon-nums text-[var(--muted)]">{messages.login.version}</span
            >
          </div>

          <!-- New Center Onboarding -->
          <div
            class="mt-4 pt-3 border-t border-[var(--pearl-border)]"
            data-testid="onboarding-panel"
          >
            <h3 class="text-xs font-bold uppercase tracking-wider text-[var(--muted)] mb-2">
              {messages.login.onboardingTitle}
            </h3>
            <p class="text-xs text-[var(--muted)] mb-2">
              {messages.login.onboardingIntro}
            </p>
            <ol class="flex flex-col gap-1.5 text-xs text-[var(--ink)]">
              <li class="flex items-start gap-1.5">
                <span class="text-[var(--accent)] font-bold">1.</span>
                <span>{messages.login.onboardingSteps.contact}</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-[var(--accent)] font-bold">2.</span>
                <span>{messages.login.onboardingSteps.create}</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-[var(--accent)] font-bold">3.</span>
                <span>{messages.login.onboardingSteps.setup}</span>
              </li>
            </ol>
            <p class="mt-2 text-[11px] text-[var(--muted)]">
              {messages.login.onboardingContact}
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
