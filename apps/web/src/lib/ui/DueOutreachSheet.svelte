<script lang="ts">
  import Modal from '$lib/ui/Modal.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import { formatPoishaToBdt } from '@clt/shared';
  import { authFetch } from '$lib/api/client';
  import { type CachedCommunicationLog, type CachedMessageTemplate } from '$lib/db';
  import {
    markCommunicationLogSynced,
    recordOptimisticCommunicationLog,
    type AssembledCommunication,
    type LocalDueRow,
  } from '$lib/db/dues';
  import type { DueDisplayState } from '$lib/dues/state';
  import {
    buildCommunicationUri,
    renderMessageTemplate,
    type CommunicationChannel,
    type MessageTemplateValues,
  } from '$lib/dues/templates';

  /**
   * Shared dues outreach modal (owner-dashboard-redesign §4, CLT-T-171).
   * Extracted from `/pending` so the dashboard Pending Dues card and the monthly
   * dues screen use one source of truth. `/pending` behaviour is unchanged.
   */

  interface Props {
    open: boolean;
    due: LocalDueRow | null;
    templates: CachedMessageTemplate[];
    canManage?: boolean;
    onclose: () => void;
    onlogged?: (dueId: string, latest: AssembledCommunication) => void;
    onwaive?: (due: LocalDueRow) => void;
  }

  let { open, due, templates, canManage = false, onclose, onlogged, onwaive }: Props = $props();

  const labels = messages.pending;

  type Language = 'en' | 'bn';
  let commLanguage = $state<Language>('en');

  const commChannels: Array<{
    channel: CommunicationChannel;
    label: string;
    missingNote: string;
  }> = [
    { channel: 'call', label: labels.call, missingNote: labels.noPhone },
    { channel: 'sms', label: labels.sms, missingNote: labels.noPhone },
    { channel: 'email', label: labels.mail, missingNote: labels.noEmail },
    { channel: 'whatsapp', label: labels.whatsapp, missingNote: labels.noWhatsapp },
  ];

  // Reset the language toggle each time the sheet opens for a due row.
  $effect(() => {
    if (open && due) {
      commLanguage = 'en';
    }
  });

  function statusLabel(state: DueDisplayState): string {
    if (state === 'done') return labels.statusDone;
    if (state === 'waived') return labels.statusWaived;
    if (state === 'upcoming') return labels.statusUpcoming;
    if (state === 'overdue') return labels.statusOverdue;
    if (state === 'scheduled') return labels.statusScheduled;
    return labels.statusPending;
  }

  function statusClass(state: DueDisplayState): string {
    if (state === 'done') return 'bg-green-500/15 text-green-700 border-green-500/30';
    if (state === 'upcoming') return 'bg-amber-500/15 text-amber-800 border-amber-500/30';
    if (state === 'waived') return 'bg-black/5 text-[var(--muted)] border-black/10';
    if (state === 'scheduled') return 'bg-black/5 text-[var(--muted)] border-black/10';
    return 'bg-red-500/15 text-red-700 border-red-500/30';
  }

  function templateValues(row: LocalDueRow): MessageTemplateValues {
    return {
      student: row.student?.name ?? '',
      roll_no: row.student?.rollNo ?? '#PENDING',
      guardian: row.student?.guardianName ?? '',
      amount: formatPoishaToBdt(BigInt(row.amountPoisha || '0')),
      month: row.periodMonth,
      due_date: row.dueDate,
      last_date: row.lastPaymentDate,
      center: session.user?.centerName ?? session.user?.centerCode ?? 'dp Ledger Track',
    };
  }

  function findTemplate(channel: CachedMessageTemplate['channel'], language: Language) {
    return (
      templates.find((row) => row.channel === channel && row.language === language) ??
      templates.find((row) => row.channel === channel) ??
      null
    );
  }

  function defaultBody(channel: CachedMessageTemplate['channel']): string {
    if (channel === 'email') {
      return 'Dear {guardian}, the {month} fee for {student} is {amount}. Last date: {last_date}. — {center}';
    }
    return 'Dear {guardian}, {student} ({roll_no}) has {amount} due for {month}. Last date: {last_date}. — {center}';
  }

  function messageBodyFor(
    row: LocalDueRow,
    channel: CachedMessageTemplate['channel'],
    language: Language,
  ): string {
    const template = findTemplate(channel, language);
    return renderMessageTemplate(template?.body ?? defaultBody(channel), templateValues(row));
  }

  function messageSubjectFor(row: LocalDueRow, language: Language): string {
    const template = findTemplate('email', language);
    const subject = template?.subject ?? 'Fee reminder for {month}';
    return renderMessageTemplate(subject, templateValues(row));
  }

  function previewBody(row: LocalDueRow): string {
    const sms = findTemplate('sms', commLanguage);
    if (sms) return messageBodyFor(row, 'sms', commLanguage);
    const email = findTemplate('email', commLanguage);
    if (email) return messageBodyFor(row, 'email', commLanguage);
    return messageBodyFor(row, 'whatsapp', commLanguage);
  }

  function communicationUri(row: LocalDueRow, channel: CommunicationChannel): string | null {
    const student = row.student;
    if (!student) return null;
    if (channel === 'call') {
      return buildCommunicationUri('call', { phone: student.guardianPhone1 });
    }
    if (channel === 'sms') {
      return buildCommunicationUri('sms', {
        phone: student.guardianPhone1,
        body: messageBodyFor(row, 'sms', commLanguage),
      });
    }
    if (channel === 'email') {
      return buildCommunicationUri('email', {
        email: student.guardianEmail,
        subject: messageSubjectFor(row, commLanguage),
        body: messageBodyFor(row, 'email', commLanguage),
      });
    }
    return buildCommunicationUri('whatsapp', {
      whatsapp: student.guardianWhatsapp,
      body: messageBodyFor(row, 'whatsapp', commLanguage),
    });
  }

  function communicationRecipient(row: LocalDueRow, channel: CommunicationChannel): string {
    const student = row.student;
    if (channel === 'email') return student?.guardianEmail ?? '';
    if (channel === 'whatsapp') return student?.guardianWhatsapp ?? '';
    return student?.guardianPhone1 ?? '';
  }

  /**
   * Fire the append-only attempt log without blocking navigation. Offline, the
   * optimistic Dexie row still updates the last-contacted badge at once.
   */
  async function logCommunication(row: LocalDueRow, channel: CommunicationChannel): Promise<void> {
    const language: Language | null = channel === 'call' ? null : commLanguage;
    const now = new Date().toISOString();
    const dueId = row.id.startsWith('local:') ? null : row.id;
    const logRow: CachedCommunicationLog = {
      id: crypto.randomUUID(),
      center_id: row.centerId,
      student_id: row.studentId,
      due_id: dueId,
      channel,
      language,
      recipient: communicationRecipient(row, channel),
      sent_at: now,
      sync_status: 'pending',
    };
    const latest: AssembledCommunication = {
      id: logRow.id,
      channel,
      language,
      recipient: logRow.recipient ?? '',
      sent_at: now,
    };
    onlogged?.(row.id, latest);
    await recordOptimisticCommunicationLog(logRow).catch(() => undefined);

    if (!session.isOnline) return;
    try {
      const res = await authFetch('/api/v1/communications/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: row.studentId,
          dueId,
          channel,
          language,
        }),
      });
      if (res.ok) {
        let serverLog: Partial<CachedCommunicationLog> | null = null;
        try {
          const body = (await res.json()) as { log?: Partial<CachedCommunicationLog> | null };
          if (body?.log && typeof body.log === 'object') serverLog = body.log;
        } catch {
          serverLog = null;
        }
        await markCommunicationLogSynced(logRow.id, serverLog);
      }
    } catch {
      // Non-blocking: the pending row stays in Dexie and syncs when online.
    }
  }

  function formatContactTime(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleString();
  }
</script>

{#if due}
  <Modal
    {open}
    title={`${due.student?.name ?? labels.studentLabel} · ${due.periodMonth}`}
    {onclose}
  >
    <div class="flex flex-col gap-4">
      <div class="flex items-center justify-between gap-2">
        <div>
          <p class="text-sm font-semibold text-[var(--ink)]">
            {formatPoishaToBdt(BigInt(due.amountPoisha || '0'))}
          </p>
          <p class="text-xs text-[var(--muted)]">
            {labels.guardianLabel}: {due.student?.guardianName ?? '—'} ·
            {due.student?.guardianPhone1 ?? '—'}
          </p>
        </div>
        <span
          class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border {statusClass(
            due.displayState,
          )}"
        >
          {statusLabel(due.displayState)}
        </span>
      </div>

      <a
        href={`/entries/new?studentId=${encodeURIComponent(
          due.studentId,
        )}&feeHeadId=${encodeURIComponent(due.feeHeadId)}&periodMonth=${encodeURIComponent(
          due.periodMonth,
        )}${due.id.startsWith('local:') ? '' : `&dueId=${encodeURIComponent(due.id)}`}`}
        class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold bg-[var(--accent-2)] text-white"
      >
        {labels.takePayment}
      </a>

      <div class="border-t border-black/10 dark:border-white/10 pt-4">
        <div class="flex items-center justify-between gap-2 mb-2">
          <h3 class="text-sm font-semibold text-[var(--ink)]">{labels.actionCommunication}</h3>
          <div class="flex items-center gap-1" role="group" aria-label={labels.language}>
            <button
              type="button"
              aria-pressed={commLanguage === 'en'}
              onclick={() => (commLanguage = 'en')}
              class="min-h-[36px] px-3 rounded-full text-xs font-semibold border {commLanguage ===
              'en'
                ? 'bg-[var(--accent-2)] text-white border-transparent'
                : 'bg-white/40 border-black/10'}"
            >
              EN
            </button>
            <button
              type="button"
              aria-pressed={commLanguage === 'bn'}
              onclick={() => (commLanguage = 'bn')}
              class="min-h-[36px] px-3 rounded-full text-xs font-semibold border {commLanguage ===
              'bn'
                ? 'bg-[var(--accent-2)] text-white border-transparent'
                : 'bg-white/40 border-black/10'}"
            >
              BN
            </button>
          </div>
        </div>

        <p class="text-[11px] uppercase tracking-wider text-[var(--muted)] mb-1">
          {labels.messagePreview}
        </p>
        <p
          class="text-sm text-[var(--ink)] whitespace-pre-wrap rounded-lg border border-black/10 dark:border-white/10 p-3 bg-white/40 mb-2"
        >
          {previewBody(due)}
        </p>

        <p class="text-[11px] text-[var(--muted)] mb-3">
          {#if due.latestCommunication}
            {labels.lastContact}: {due.latestCommunication.channel} ·
            {formatContactTime(due.latestCommunication.sent_at)}
          {:else}
            {labels.noContact}
          {/if}
        </p>

        <div class="grid grid-cols-2 gap-2">
          {#each commChannels as item (item.channel)}
            {@const uri = communicationUri(due, item.channel)}
            {#if uri}
              <a
                href={uri}
                target={item.channel === 'whatsapp' ? '_blank' : undefined}
                rel={item.channel === 'whatsapp' ? 'noopener noreferrer' : undefined}
                onclick={() => {
                  if (due) void logCommunication(due, item.channel);
                }}
                class="min-h-[44px] inline-flex items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold border border-black/10 dark:border-white/10 bg-white/50"
              >
                {item.label}
              </a>
            {:else}
              <button
                type="button"
                disabled
                title={item.missingNote}
                class="min-h-[44px] inline-flex flex-col items-center justify-center rounded-xl px-3 py-2 text-xs font-semibold border border-black/10 dark:border-white/10 opacity-50 cursor-not-allowed"
              >
                <span>{item.label}</span>
                <span class="text-[10px] font-normal">{item.missingNote}</span>
              </button>
            {/if}
          {/each}
        </div>
      </div>

      {#if canManage}
        <div
          class="border-t border-black/10 dark:border-white/10 pt-4 flex items-center justify-between gap-2"
        >
          <span class="text-xs text-[var(--muted)]">{labels.actionWaive}</span>
          <button
            type="button"
            onclick={() => {
              if (due) onwaive?.(due);
            }}
            class="min-h-[44px] px-4 rounded-xl text-sm font-semibold border border-red-500/30 text-red-700 bg-red-500/10"
          >
            {labels.actionWaive}
          </button>
        </div>
      {/if}
    </div>
  </Modal>
{/if}
