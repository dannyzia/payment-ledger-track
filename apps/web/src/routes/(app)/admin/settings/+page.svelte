<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import { authFetch } from '$lib/api/client';
  import { adminFetchError } from '$lib/api/offline';
  import { db } from '$lib/db';
  import { messages } from '$lib/i18n/messages';
  import { MESSAGE_TOKENS, renderMessageTemplate } from '$lib/dues/templates';

  interface AppSettings {
    timezone: string;
    currency: string;
    locale: string;
    net_label: string;
    reconcile_tolerance_poisha: number;
    sync_retention_days: number;
    fee_upcoming_notice_day: number;
    fee_last_payment_day: number;
    fiscal_year_mode: 'calendar' | 'bd_fiscal';
  }

  type TemplateChannel = 'sms' | 'email' | 'whatsapp';
  type TemplateLanguage = 'en' | 'bn';

  interface MessageTemplateRow {
    id: string;
    channel: TemplateChannel;
    language: TemplateLanguage;
    subject: string | null;
    body: string;
  }

  const fLabels = messages.feeSettings;

  let settings = $state<AppSettings>({
    timezone: 'Asia/Dhaka',
    currency: 'BDT',
    locale: 'en-BD',
    net_label: 'Net after deductions',
    reconcile_tolerance_poisha: 100,
    sync_retention_days: 90,
    fee_upcoming_notice_day: 20,
    fee_last_payment_day: 10,
    fiscal_year_mode: 'calendar',
  });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- read in template via svelte compile (CLT-D-013)
  let loading = $state(true);
  let saving = $state(false);
  let successMessage = $state('');
  let errorMessage = $state('');

  // Parent message templates (Plan 025 §5.4)
  let templates = $state<MessageTemplateRow[]>([]);
  let templatesLoading = $state(true);
  let selectedChannel = $state<TemplateChannel>('sms');
  let selectedLanguage = $state<TemplateLanguage>('en');
  let editorSubject = $state('');
  let editorBody = $state('');
  let savingTemplate = $state(false);
  let templateSuccess = $state('');
  let templateError = $state('');

  const CHANNELS: Array<{ value: TemplateChannel; label: string }> = [
    { value: 'sms', label: fLabels.channelSms },
    { value: 'email', label: fLabels.channelEmail },
    { value: 'whatsapp', label: fLabels.channelWhatsapp },
  ];
  const LANGUAGES: Array<{ value: TemplateLanguage; label: string }> = [
    { value: 'en', label: fLabels.languageEn },
    { value: 'bn', label: fLabels.languageBn },
  ];
  const SAMPLE_VALUES = {
    student: 'Ayesha Rahman',
    roll_no: 'DP-S001',
    guardian: 'Kamal Rahman',
    amount: '৳2,000.00',
    month: 'January 2027',
    due_date: '2027-01-01',
    last_date: '2027-01-10',
    center: 'Demo Center',
  };

  let previewBody = $derived(renderMessageTemplate(editorBody, SAMPLE_VALUES));
  let previewSubject = $derived(renderMessageTemplate(editorSubject, SAMPLE_VALUES));
  let canSaveTemplate = $derived(
    editorBody.trim().length > 0 &&
      (selectedChannel !== 'email' || editorSubject.trim().length > 0),
  );

  $effect(() => {
    const channel = selectedChannel;
    const language = selectedLanguage;
    const row = templates.find((item) => item.channel === channel && item.language === language);
    editorSubject = row?.subject ?? '';
    editorBody = row?.body ?? '';
  });

  async function loadSettings() {
    loading = true;
    errorMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/settings');
      if (res.ok) {
        const data = await res.json();
        if (data.settings) {
          settings = {
            timezone: data.settings.timezone ?? 'Asia/Dhaka',
            currency: data.settings.currency ?? 'BDT',
            locale: data.settings.locale ?? 'en-BD',
            net_label: data.settings.net_label ?? 'Net after deductions',
            reconcile_tolerance_poisha: Number(data.settings.reconcile_tolerance_poisha ?? 100),
            sync_retention_days: 90,
            fee_upcoming_notice_day: Number(data.settings.fee_upcoming_notice_day ?? 20),
            fee_last_payment_day: Number(data.settings.fee_last_payment_day ?? 10),
            fiscal_year_mode:
              data.settings.fiscal_year_mode === 'bd_fiscal' ? 'bd_fiscal' : 'calendar',
          };
        }
      } else {
        const err = await res.json();
        errorMessage = err.message || 'Failed to load settings';
      }
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      loading = false;
    }
  }

  async function saveSettings() {
    saving = true;
    errorMessage = '';
    successMessage = '';
    try {
      const res = await authFetch('/api/v1/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          net_label: settings.net_label.trim(),
          reconcile_tolerance_poisha: settings.reconcile_tolerance_poisha,
          fee_upcoming_notice_day: settings.fee_upcoming_notice_day,
          fee_last_payment_day: settings.fee_last_payment_day,
          fiscal_year_mode: settings.fiscal_year_mode,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || err.error || 'Failed to save settings');
      }

      // Keep the offline cache in step so the Reports "This Year" preset updates now.
      try {
        const cachedRows = await db.appSettings.toArray();
        const existing = cachedRows[0];
        const cachePatch = {
          net_label: settings.net_label.trim(),
          reconcile_tolerance_poisha: String(settings.reconcile_tolerance_poisha),
          fee_upcoming_notice_day: settings.fee_upcoming_notice_day,
          fee_last_payment_day: settings.fee_last_payment_day,
          fiscal_year_mode: settings.fiscal_year_mode,
          updated_at: new Date().toISOString(),
        };
        if (existing) {
          await db.appSettings.put({ ...existing, ...cachePatch });
        } else {
          await db.appSettings.put({ id: 'true', ...cachePatch });
        }
      } catch {
        // Cache update is best-effort; the server already saved the setting.
      }

      successMessage = 'Application settings updated successfully.';
    } catch (e) {
      errorMessage = adminFetchError(e);
    } finally {
      saving = false;
    }
  }

  async function loadTemplates() {
    templatesLoading = true;
    templateError = '';
    try {
      const res = await authFetch('/api/v1/communications/templates');
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || 'Failed to load templates');
      }
      const data = (await res.json()) as { templates?: MessageTemplateRow[] };
      templates = data.templates ?? [];
    } catch (e) {
      templateError = adminFetchError(e);
    } finally {
      templatesLoading = false;
    }
  }

  async function saveTemplate() {
    if (!canSaveTemplate) {
      templateError = fLabels.templateFailed;
      return;
    }
    savingTemplate = true;
    templateError = '';
    templateSuccess = '';
    try {
      const res = await authFetch('/api/v1/communications/templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: selectedChannel,
          language: selectedLanguage,
          subject:
            selectedChannel === 'email' ? editorSubject.trim() : editorSubject.trim() || null,
          body: editorBody.trim(),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || fLabels.templateFailed);
      }
      const data = (await res.json()) as { template?: MessageTemplateRow };
      const saved = data.template;
      if (saved) {
        templates = [
          ...templates.filter(
            (item) => !(item.channel === selectedChannel && item.language === selectedLanguage),
          ),
          saved,
        ];
      }
      templateSuccess = fLabels.templateSaved;
    } catch (e) {
      templateError = adminFetchError(e);
    } finally {
      savingTemplate = false;
    }
  }

  function insertToken(token: string): void {
    const separator = editorBody && !/\s$/.test(editorBody) ? ' ' : '';
    editorBody = `${editorBody}${separator}${token}`;
  }

  onMount(() => {
    void loadSettings();
    void loadTemplates();
  });
</script>

<div class="p-6 max-w-4xl mx-auto w-full">
  <CouponHead
    tab="Admin"
    title="Application Settings"
    subtitle="Configure operational parameters, net terminology, reconciliation tolerances and fee due rules."
  />

  <div class="mb-6 flex items-center justify-end">
    <Button variant="default" onclick={saveSettings} disabled={saving || !settings.net_label}>
      {saving ? 'Saving...' : 'Save Settings'}
    </Button>
  </div>

  {#if successMessage}
    <div
      class="mb-6 p-4 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm"
    >
      {successMessage}
    </div>
  {/if}

  {#if errorMessage}
    <div class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
      {errorMessage}
    </div>
  {/if}

  <Card class="p-6 space-y-6 mb-6">
    <div class="border-b border-black/10 dark:border-white/10 pb-4">
      <h2 class="text-base font-semibold text-[var(--ink)]">Financial Terminology & Tolerances</h2>
      <p class="text-xs text-[var(--muted)]">
        Operational settings editable by Administrators and Owners (PRD §4 Q2, §7.1).
      </p>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div>
        <label
          for="net-label"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
          >Net Earnings Display Label</label
        >
        <input
          id="net-label"
          type="text"
          placeholder="e.g. Net after deductions, Final Net"
          bind:value={settings.net_label}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
        <p class="text-[11px] text-[var(--muted)] mt-1">
          Configurable terminology for merchant payout amount displayed on dashboards and reports.
        </p>
      </div>

      <div>
        <label
          for="tolerance-poisha"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
          >Reconciliation Tolerance (Poisha)</label
        >
        <div class="flex items-center gap-2">
          <input
            id="tolerance-poisha"
            type="number"
            min="0"
            bind:value={settings.reconcile_tolerance_poisha}
            class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
          />
          <span class="text-xs font-mono text-[var(--muted)] whitespace-nowrap">
            ৳{(settings.reconcile_tolerance_poisha / 100).toFixed(2)}
          </span>
        </div>
        <p class="text-[11px] text-[var(--muted)] mt-1">
          Default 100 poisha (৳1.00) tolerance for automated Mode A statement matches.
        </p>
      </div>
    </div>

    <div class="border-t border-black/10 dark:border-white/10 pt-6">
      <h2 class="text-base font-semibold text-[var(--ink)] mb-1">
        Fiscal Year ("This Year" Reports)
      </h2>
      <p class="text-xs text-[var(--muted)] mb-4">
        Controls the first month of the "This Year" period preset in Reports.
      </p>
      <div class="max-w-md">
        <label
          for="fiscal-year-mode"
          class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
          >Fiscal Year Mode</label
        >
        <select
          id="fiscal-year-mode"
          bind:value={settings.fiscal_year_mode}
          class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="calendar">Calendar Year (January–December)</option>
          <option value="bd_fiscal">Bangladesh Fiscal Year (July–June)</option>
        </select>
        <p class="text-[11px] text-[var(--muted)] mt-1">
          Calendar starts in January. Bangladesh Fiscal Year starts in July and ends in June.
        </p>
      </div>
    </div>

    <div class="border-t border-black/10 dark:border-white/10 pt-6">
      <h2 class="text-base font-semibold text-[var(--ink)] mb-1">{fLabels.scheduleTitle}</h2>
      <p class="text-xs text-[var(--muted)] mb-4">{fLabels.scheduleHint}</p>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <label
            for="fee-upcoming-day"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{fLabels.upcomingDay}</label
          >
          <input
            id="fee-upcoming-day"
            type="number"
            min="1"
            max="28"
            bind:value={settings.fee_upcoming_notice_day}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
          />
          <p class="text-[11px] text-[var(--muted)] mt-1">{fLabels.dayRangeHint}</p>
        </div>
        <div>
          <label
            for="fee-last-day"
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >{fLabels.lastPaymentDay}</label
          >
          <input
            id="fee-last-day"
            type="number"
            min="1"
            max="28"
            bind:value={settings.fee_last_payment_day}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
          />
          <p class="text-[11px] text-[var(--muted)] mt-1">{fLabels.dayRangeHint}</p>
        </div>
      </div>
    </div>

    <div class="border-t border-black/10 dark:border-white/10 pt-6">
      <h2 class="text-base font-semibold text-[var(--ink)] mb-1">System Environment Parameters</h2>
      <p class="text-xs text-[var(--muted)] mb-4">
        Read-only operational constants enforced by database constraints (PRD §7.1).
      </p>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div>
          <span
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >Timezone</span
          >
          <div class="flex items-center gap-2">
            <span class="font-mono text-sm text-[var(--ink)]">{settings.timezone}</span>
            <Chip variant="default">Fixed</Chip>
          </div>
          <p class="text-[11px] text-[var(--muted)] mt-1">
            All business dates evaluate at Asia/Dhaka midnight.
          </p>
        </div>

        <div>
          <span
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >Currency & Locale</span
          >
          <div class="flex items-center gap-2">
            <span class="font-mono text-sm text-[var(--ink)]"
              >{settings.currency} ({settings.locale})</span
            >
            <Chip variant="default">BDT</Chip>
          </div>
          <p class="text-[11px] text-[var(--muted)] mt-1">
            Financial calculations evaluate in integer poisha.
          </p>
        </div>

        <div>
          <span
            class="block text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-1"
            >Sync Log Retention</span
          >
          <div class="flex items-center gap-2">
            <span class="font-mono text-sm text-[var(--ink)]"
              >{settings.sync_retention_days} Days</span
            >
            <Chip variant="default">PRD §9.1</Chip>
          </div>
          <p class="text-[11px] text-[var(--muted)] mt-1">
            Resolved sync operations purged after 90 days via pg_cron.
          </p>
        </div>
      </div>
    </div>
  </Card>

  <Card class="p-6 space-y-5">
    <div class="border-b border-black/10 dark:border-white/10 pb-4">
      <h2 class="text-base font-semibold text-[var(--ink)]">{fLabels.templatesTitle}</h2>
      <p class="text-xs text-[var(--muted)]">{fLabels.templatesHint}</p>
    </div>

    {#if templateSuccess}
      <div class="p-3 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm">
        {templateSuccess}
      </div>
    {/if}
    {#if templateError}
      <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
        {templateError}
      </div>
    {/if}

    {#if templatesLoading}
      <p class="text-sm text-[var(--muted)]">{fLabels.templatesLoading}</p>
    {:else}
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="template-channel" class="block text-xs font-semibold text-[var(--muted)] mb-1"
            >{fLabels.channel}</label
          >
          <select
            id="template-channel"
            bind:value={selectedChannel}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          >
            {#each CHANNELS as channel (channel.value)}
              <option value={channel.value}>{channel.label}</option>
            {/each}
          </select>
        </div>
        <div>
          <label
            for="template-language"
            class="block text-xs font-semibold text-[var(--muted)] mb-1">{fLabels.language}</label
          >
          <select
            id="template-language"
            bind:value={selectedLanguage}
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          >
            {#each LANGUAGES as language (language.value)}
              <option value={language.value}>{language.label}</option>
            {/each}
          </select>
        </div>
      </div>

      {#if selectedChannel === 'email'}
        <div>
          <label for="template-subject" class="block text-xs font-semibold text-[var(--muted)] mb-1"
            >{fLabels.subject}</label
          >
          <input
            id="template-subject"
            type="text"
            bind:value={editorSubject}
            maxlength="300"
            class="w-full min-h-[44px] px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
          />
          <p class="text-[11px] text-[var(--muted)] mt-1">{fLabels.subjectHint}</p>
        </div>
      {/if}

      <div>
        <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
          <label for="template-body" class="text-xs font-semibold text-[var(--muted)]"
            >{fLabels.body}</label
          >
          <span class="text-[11px] text-[var(--muted)]">{fLabels.tokens}</span>
        </div>
        <div class="flex flex-wrap gap-1.5 mb-2">
          {#each MESSAGE_TOKENS as token (token)}
            <button
              type="button"
              onclick={() => insertToken(token)}
              class="min-h-[36px] px-2.5 rounded-full text-[11px] font-mono border border-black/10 dark:border-white/10 bg-white/40 hover:bg-white/70"
            >
              {token}
            </button>
          {/each}
        </div>
        <textarea
          id="template-body"
          bind:value={editorBody}
          rows="5"
          maxlength="2000"
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        ></textarea>
      </div>

      <div>
        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)] mb-1">
          {fLabels.preview}
        </p>
        <div
          class="rounded-lg border border-black/10 dark:border-white/10 p-3 bg-white/40 text-sm whitespace-pre-wrap"
        >
          {#if selectedChannel === 'email' && previewSubject}
            <p class="font-semibold text-[var(--ink)] mb-1">{previewSubject}</p>
          {/if}
          <p class="text-[var(--ink)]">{previewBody}</p>
        </div>
      </div>

      <div class="flex justify-end">
        <Button
          variant="default"
          class="min-h-[44px]"
          onclick={saveTemplate}
          disabled={savingTemplate || !canSaveTemplate}
        >
          {savingTemplate ? fLabels.savingTemplate : fLabels.saveTemplate}
        </Button>
      </div>
    {/if}
  </Card>
</div>
