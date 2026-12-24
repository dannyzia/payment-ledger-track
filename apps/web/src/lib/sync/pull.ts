import {
  db,
  type LocalEntry,
  type CachedRateProfile,
  type CachedPaymentMethod,
  type CachedPayable,
  type CachedProfile,
  type CachedSettlement,
  type CachedSettlementPayment,
  type CachedStatement,
  type CachedFeeDue,
  type CachedMessageTemplate,
  type CachedCommunicationLog,
  type CachedExpenseHead,
  type LocalExpenseEntry,
} from '$lib/db';
import { studentFromPull, upsertLocalStudent } from '$lib/db/students';
import { getOrGenerateDeviceId } from '$lib/auth/device';
import { supabase } from '$lib/supabase/client';
import { session } from '$lib/auth/session.svelte';
import { isWithheldReason } from '$lib/ui/withheld-notice';
import { syncRunner } from './runner.svelte';
import {
  clearSuperCenterCache,
  clearSyncedEntries,
  pruneReplacedMethods,
  pruneReplacedMonthCloses,
  pruneReplacedPayables,
  pruneReplacedProfiles,
  pruneReplacedRateProfiles,
  pruneReplacedSettlements,
  pruneReplacedStatements,
} from '$lib/db/prune';

let pullEpoch = 0;
let activePullAbort: AbortController | null = null;

/**
 * Invalidates any in-flight incremental pull (such as when a super_admin switches
 * active center context mid-pull) so stale responses cannot overwrite Dexie or `server_cursor`.
 */
export function invalidateInFlightPull(): void {
  pullEpoch++;
  if (activePullAbort) {
    activePullAbort.abort();
    activePullAbort = null;
  }
}

/**
 * Clears center-scoped cache tables and resets `server_cursor` to `'0'` when switching centers.
 */
export async function resetSuperCenterCache(): Promise<void> {
  invalidateInFlightPull();
  await clearSuperCenterCache(db);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('clt_server_cursor', '0');
  }
}

export interface PullResponseDto {
  entries: Array<{
    id: string;
    server_seq: string | number;
    entry_number?: string | number | null;
    entry_date: string;
    customer_name: string;
    sub_qty: number;
    sub_description?: string | null;
    method_id: string;
    gross_poisha: string | number;
    vat_poisha: string | number;
    commission_poisha: string | number;
    charge_poisha: string | number;
    business_charge_poisha: string | number;
    customer_charge_poisha: string | number;
    net_poisha: string | number;
    txn_ref?: string | null;
    notes?: string | null;
    status: 'active' | 'voided' | 'superseded';
    created_by: string;
    // Design §6.7: `super_admin` marks a platform row; the creator's profile lives in
    // another center's list, so the role is the only attribution a device receives.
    // `entries.created_by` is NOT NULL and FK-checked against `profiles`, so the join
    // always finds a row and the field is never null.
    created_by_role: 'staff' | 'admin' | 'owner' | 'super_admin';
    created_at: string;
    stale_rates: boolean;
    rate_profile_id: string;
    supersedes_id?: string | null;
    device_id?: string | null;
    snapshot?: Record<string, unknown> | null;
    // Plan 024: a fee entry names its student, head and month paid for.
    student_id?: string | null;
    fee_head_id?: string | null;
    period_month?: string | null;
    fee_amount_override_reason?: string | null;
  }>;
  hasMore: boolean;
  nextCursor: string;
  settings?: Record<string, unknown>;
  rateProfiles?: Array<{
    id: string;
    version: number;
    status: 'draft' | 'published';
    effective_from: string;
    vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
    vat_bp: number;
    vat_poisha?: string;
    commission_bp: number;
    commission_mode?: 'percent' | 'fixed';
    commission_poisha?: string;
    commission_base: 'gross_minus_vat' | 'gross';
    charges_borne_by: 'business' | 'customer';
    note?: string | null;
    method_rates: Record<
      string,
      {
        fee_bp: number;
        charge_mode?: 'percent' | 'fixed';
        charge_poisha?: string;
        charges_borne_by: 'business' | 'customer';
      }
    >;
    /** Head rates of this profile, keyed by fee head id (plan 024 §8.3). */
    fee_head_rates?: Record<
      string,
      {
        amount_poisha: string;
        vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
        vat_bp: number;
        vat_poisha: string;
        commission_bp: number;
        commission_mode?: 'percent' | 'fixed';
        commission_poisha?: string;
      }
    >;
  }>;
  feeHeads?: Array<{
    id: string;
    code: string;
    name: string;
    kind: 'admission' | 'tuition' | 'half';
    subjects?: number | null;
    active: boolean;
    sort_order: number;
  }>;
  students?: Array<{
    id: string;
    roll_no?: string | null;
    name: string;
    guardian_name: string;
    guardian_phone_1: string;
    guardian_phone_2?: string | null;
    guardian_whatsapp?: string | null;
    guardian_email?: string | null;
    guardian_address?: string | null;
    photo_path?: string | null;
    tuition_fee_head_id?: string | null;
    enrolled_on: string;
    status: 'active' | 'inactive' | 'withdrawn';
    created_at: string;
  }>;
  methods?: Array<{
    id: string;
    code: string;
    name: string;
    requires_txn_ref: boolean;
    sort_order: number;
    active: boolean;
  }>;
  payables?: Array<{
    id: string;
    kind: 'vat' | 'method_charge' | 'commission';
    code?: string | null;
    method_id?: string | null;
    name: string;
    due_day: number;
    remind_days_before: number;
    active: boolean;
  }>;
  monthCloses?: Array<{
    month: string;
    status: 'open' | 'closed';
  }>;
  profiles?: Array<{
    id: string;
    full_name: string;
    role: 'staff' | 'admin' | 'owner';
    active: boolean;
  }>;
  settlements?: Array<{
    id: string;
    month: string;
    payable_id: string;
    expected_poisha?: string | number | null;
    paid_poisha?: string | number | null;
    variance_poisha?: string | number | null;
    status: CachedSettlement['status'];
    note?: string | null;
    overpayment_review_status?: string | null;
    overpayment_approved_amount_poisha?: string | number | null;
    overpayment_reason?: string | null;
    overpayment_approved_by?: string | null;
    overpayment_approved_at?: string | null;
  }>;
  /** Plan 026: settlement payments so Cash Flow outflows work offline. */
  settlementPayments?: Array<{
    id: string;
    center_id?: string | null;
    settlement_id: string;
    amount_poisha?: string | number | null;
    paid_on: string;
    reference?: string | null;
    receipt_storage_path?: string | null;
    receipt_path?: string | null;
    note?: string | null;
    is_reversal?: boolean | null;
    reverses_payment_id?: string | null;
    reverses_id?: string | null;
    recorded_by?: string | null;
    created_at?: string | null;
  }>;
  statements?: Array<{
    id: string;
    month: string;
    kind: CachedStatement['kind'];
    source: CachedStatement['source'];
    status: CachedStatement['status'];
    statement_total_poisha?: string | number | null;
    expected_poisha?: string | number | null;
    variance_poisha?: string | number | null;
    // Payable linkage decides whether a month is fully reconciled, so it has to
    // survive the pull (E2E, 2026-11-07); it lives in statement_payables.
    payable_id?: string | null;
    note?: string | null;
    reconciled_at?: string | null;
    reconciled_by?: string | null;
  }>;
  statementPayables?: Array<{ statement_id: string; payable_id: string }>;
  rejectedOps?: Array<{
    op_id: string;
    actor_id: string;
    device_id: string;
    op_type: string;
    entry_id?: string | null;
    payload: Record<string, unknown>;
    reason: string;
    resolution_status: 'pending' | 'resolved' | 'discarded';
    created_at: string;
  }>;
  /** Plan 025 §5.3: dues, templates and recent communication attempts for offline use. */
  feeDues?: Array<{
    id: string;
    center_id?: string | null;
    student_id: string;
    fee_head_id: string;
    period_month: string;
    amount_poisha: string | number;
    due_date: string;
    last_payment_date: string;
    upcoming_from: string;
    is_one_time_half_month: boolean;
    status: 'pending' | 'paid' | 'waived';
    paid_entry_id?: string | null;
    paid_at?: string | null;
    waived_by?: string | null;
    waive_reason?: string | null;
    waived_at?: string | null;
    created_by?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>;
  messageTemplates?: Array<{
    id: string;
    center_id?: string | null;
    channel: 'sms' | 'email' | 'whatsapp';
    language: 'en' | 'bn';
    subject?: string | null;
    body: string;
    updated_by?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>;
  communicationLogs?: Array<{
    id: string;
    center_id?: string | null;
    student_id?: string | null;
    due_id?: string | null;
    channel: 'call' | 'sms' | 'email' | 'whatsapp';
    language?: 'en' | 'bn' | null;
    recipient?: string | null;
    sent_by?: string | null;
    sent_at: string;
    created_at?: string | null;
  }>;
  /** Plan 026 §4: expense heads and entries for the offline expense ledger. */
  expenseHeads?: Array<{
    id: string;
    center_id?: string | null;
    code: string;
    name: string;
    sort_order: number;
    active: boolean;
    created_at?: string | null;
    updated_at?: string | null;
  }>;
  expenseEntries?: Array<{
    id: string;
    center_id?: string | null;
    expense_number?: string | number | null;
    expense_head_id: string;
    entry_date: string;
    amount_poisha?: string | number | null;
    vat_poisha?: string | number | null;
    method_id: string;
    rate_profile_id: string;
    charge_bp?: number | null;
    charge_poisha?: string | number | null;
    total_outflow_poisha?: string | number | null;
    remark: string;
    txn_ref?: string | null;
    status: 'active' | 'voided' | 'superseded';
    void_requested_by?: string | null;
    void_requested_at?: string | null;
    void_request_reason?: string | null;
    voided_by?: string | null;
    voided_at?: string | null;
    void_reason?: string | null;
    supersedes_id?: string | null;
    superseded_at?: string | null;
    created_by: string;
    created_at: string;
    updated_at?: string | null;
  }>;
}

/**
 * Executes incremental cursor pull with metadata pagination bloat protection.
 * Handles HTTP error codes (401, 403, 409, 410, 429), normalizes schema columns,
 * transforms method rates into dictionary maps, and stores cursor with updated_at in db.meta.
 */
export async function executeIncrementalPull(): Promise<void> {
  const myEpoch = pullEpoch;
  const deviceId = getOrGenerateDeviceId();

  const metaCursorRow = await db.meta.get('server_cursor');
  const localCursor =
    typeof localStorage !== 'undefined' ? localStorage.getItem('clt_server_cursor') : null;
  let cursor = (metaCursorRow?.value as string) || localCursor || '0';

  let hasMore = true;
  let isFirstBatch = true;
  let watermarkResets = 0;

  const {
    data: { session: sbSession },
  } = await supabase.auth.getSession();
  let token = sbSession?.access_token;

  if (myEpoch !== pullEpoch) {
    return;
  }

  // Super-admin center switcher (CLT-T-074): pull only the selected center when
  // the Head Office narrowed its context. Franchise users always pull their own.
  let centerIdParam = '';
  if (session.user?.role === 'super_admin' && typeof sessionStorage !== 'undefined') {
    try {
      const activeCenter = sessionStorage.getItem('clt_super_center');
      if (activeCenter && activeCenter !== 'all') {
        centerIdParam = `&centerId=${activeCenter}`;
      }
    } catch {
      // Ignore storage errors
    }
  }

  while (hasMore) {
    if (myEpoch !== pullEpoch) {
      return;
    }

    const includeMeta = isFirstBatch;
    const url = `/api/v1/sync/pull?since=${cursor}&includeMeta=${includeMeta}&deviceId=${deviceId}${centerIdParam}`;

    const controller = new AbortController();
    activePullAbort = controller;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (
        controller.signal.aborted ||
        myEpoch !== pullEpoch ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      // Network drop: throw to let caller update status to offline
      throw new Error('network_offline');
    } finally {
      if (activePullAbort === controller) {
        activePullAbort = null;
      }
    }

    if (myEpoch !== pullEpoch) {
      return;
    }

    if (!res.ok) {
      if (res.status === 401) {
        const refreshed = await supabase.auth.refreshSession();
        if (refreshed.data.session) {
          token = refreshed.data.session.access_token;
          continue;
        }
        throw new Error('auth_session_expired');
      }

      if (res.status === 403) {
        const err = await res.json().catch(() => ({}));
        if (err.error === 'device_revoked') {
          syncRunner.stop();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('clt:device-revoked'));
          }
          throw new Error('device_revoked');
        }

        // Plan 023 step 3: a withheld center is cut off at the screen, not left
        // behind a sync error banner. Queued ops stay queued.
        const withheldCode =
          (err.error as string | undefined) ?? (err.message as string | undefined);
        if (isWithheldReason(withheldCode)) {
          syncRunner.stop();
          await session.withhold(withheldCode);
          throw new Error('center_withheld');
        }

        throw new Error('user_forbidden');
      }

      if (res.status === 409 || res.status === 410) {
        if (watermarkResets >= 2) {
          throw new Error(`pull_failed_http_${res.status}`);
        }
        watermarkResets++;
        // Cursor past watermark (e.g., DB reset) or sync gap exceeded (>90d ops purged):
        // clear stale synced rows, reset cursor to '0', force metadata re-fetch, and retry.
        await clearSyncedEntries(db);
        cursor = '0';
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('clt_server_cursor', '0');
        }
        await db.meta.put({
          key: 'server_cursor',
          value: '0',
          updated_at: new Date().toISOString(),
        });
        isFirstBatch = true;
        continue;
      }

      if (res.status === 429) {
        const retryAfter = res.headers.get('Retry-After') || '60';
        throw new Error(`rate_limit_exceeded:${retryAfter}`);
      }

      throw new Error(`pull_failed_http_${res.status}`);
    }

    const data: PullResponseDto = await res.json();
    if (myEpoch !== pullEpoch) {
      return;
    }

    // Ingest relational configuration and metadata on first batch only
    if (includeMeta) {
      if (Array.isArray(data.rateProfiles)) {
        const cachedProfiles: CachedRateProfile[] = data.rateProfiles.map((p) => ({
          id: p.id,
          version: p.version,
          status: p.status,
          effective_from: p.effective_from,
          vat_mode: p.vat_mode,
          vat_bp: p.vat_bp,
          vat_poisha: p.vat_poisha ?? '0',
          commission_bp: p.commission_bp,
          commission_mode: p.commission_mode ?? 'percent',
          commission_poisha: p.commission_poisha ?? '0',
          commission_base: p.commission_base,
          charges_borne_by: p.charges_borne_by,
          note: p.note ?? undefined,
          method_rates: p.method_rates,
        }));
        if (cachedProfiles.length > 0) {
          await db.rateProfiles.bulkPut(cachedProfiles);
        }

        // Plan 024: the head rates of each published version, so the fee form prices an
        // entry with no network.
        const headRateRows = data.rateProfiles.flatMap((p) =>
          Object.entries(p.fee_head_rates ?? {}).map(([headId, rate]) => ({
            id: `${p.id}:${headId}`,
            rate_profile_id: p.id,
            fee_head_id: headId,
            amount_poisha: String(rate.amount_poisha),
            vat_mode: rate.vat_mode,
            vat_bp: rate.vat_bp,
            vat_poisha: String(rate.vat_poisha),
            commission_bp: rate.commission_bp,
            commission_mode: rate.commission_mode ?? 'percent',
            commission_poisha: String(rate.commission_poisha ?? '0'),
          })),
        );
        if (headRateRows.length > 0) {
          await db.feeHeadRates.bulkPut(headRateRows);
        }
        // CLT-R-026: drop published profiles the server replaced, so a stale
        // one whose method_rates point at dead ids cannot win resolution.
        await pruneReplacedRateProfiles(
          cachedProfiles.map((p) => p.id),
          db,
        );
      }

      if (Array.isArray(data.feeHeads) && data.feeHeads.length > 0) {
        await db.feeHeads.bulkPut(
          data.feeHeads.map((head) => ({
            id: head.id,
            code: head.code,
            name: head.name,
            kind: head.kind,
            subjects: head.subjects ?? null,
            active: head.active,
            sort_order: head.sort_order,
          })),
        );
      }

      if (Array.isArray(data.students)) {
        // One writer for both server paths, so the register's refresh and the pull store
        // the same fields (plan 024 §8.4).
        for (const student of data.students) {
          await upsertLocalStudent(studentFromPull(student));
        }
      }

      if (Array.isArray(data.methods)) {
        const mappedMethods: CachedPaymentMethod[] = data.methods.map((m) => ({
          id: m.id,
          code: m.code,
          name: m.name,
          requires_txn_ref: m.requires_txn_ref,
          display_order: m.sort_order, // Map Postgres sort_order to Dexie display_order
          active: m.active,
        }));
        if (mappedMethods.length > 0) {
          await db.methods.bulkPut(mappedMethods);
        }
        // CLT-R-026: drop methods the server no longer returns, so replaced ids
        // cannot become the entry form's default and block Save.
        await pruneReplacedMethods(
          mappedMethods.map((m) => m.id),
          db,
        );
      }

      if (Array.isArray(data.payables)) {
        const mappedPayables: CachedPayable[] = data.payables.map((p) => ({
          id: p.id,
          name: p.name, // Required DDL column name
          kind: p.kind,
          // Required by the combined-card reconcile scope: without it every
          // cached payable reported an empty code and "Combined Card Fees"
          // resolved to no payables, leaving the save permanently disabled
          // (found by the E2E reconciliation pass, 2026-11-07).
          code: p.code ?? undefined,
          method_id: p.method_id ?? undefined,
          recipient_name: p.name,
          recipient_account: '',
          due_day: p.due_day,
          active: p.active,
        }));
        if (mappedPayables.length > 0) {
          await db.payables.bulkPut(mappedPayables);
        }
        await pruneReplacedPayables(
          mappedPayables.map((p) => p.id),
          db,
        );
      }

      if (Array.isArray(data.monthCloses)) {
        if (data.monthCloses.length > 0) {
          await db.monthCloses.bulkPut(data.monthCloses);
        }
        await pruneReplacedMonthCloses(
          data.monthCloses.map((c) => c.month),
          db,
        );
      }

      if (data.settings) {
        const upcomingDay = Number(data.settings.fee_upcoming_notice_day);
        const lastDay = Number(data.settings.fee_last_payment_day);
        // String key 'true' conforms strictly to W3C IndexedDB spec key requirements
        await db.appSettings.put({
          id: 'true',
          net_label: (data.settings.net_label as string) ?? 'Net after deductions',
          reconcile_tolerance_poisha: (data.settings.reconcile_tolerance_poisha as string) ?? '100',
          fee_upcoming_notice_day:
            Number.isInteger(upcomingDay) && upcomingDay >= 1 && upcomingDay <= 28
              ? upcomingDay
              : 20,
          fee_last_payment_day:
            Number.isInteger(lastDay) && lastDay >= 1 && lastDay <= 28 ? lastDay : 10,
          fiscal_year_mode:
            data.settings.fiscal_year_mode === 'bd_fiscal' ? 'bd_fiscal' : 'calendar',
          updated_at: (data.settings.updated_at as string) ?? new Date().toISOString(),
        });
      }

      // Plan 026 §4 (CLT-T-129): cache expense heads and hydrate the expense ledger.
      if (Array.isArray(data.expenseHeads)) {
        const rows: CachedExpenseHead[] = data.expenseHeads.map((head) => ({
          id: head.id,
          center_id: head.center_id ?? undefined,
          code: head.code,
          name: head.name,
          sort_order: head.sort_order,
          active: Boolean(head.active),
          created_at: head.created_at ?? undefined,
          updated_at: head.updated_at ?? undefined,
        }));
        await db.transaction('rw', db.expenseHeads, async () => {
          await db.expenseHeads.clear();
          if (rows.length > 0) await db.expenseHeads.bulkPut(rows);
        });
      }

      if (Array.isArray(data.expenseEntries)) {
        const rows: LocalExpenseEntry[] = data.expenseEntries.map((entry) => ({
          id: entry.id,
          center_id: entry.center_id ?? undefined,
          local_id: `#EXP-${entry.id.substring(0, 6).toUpperCase()}`,
          expense_number:
            entry.expense_number === undefined || entry.expense_number === null
              ? undefined
              : String(entry.expense_number),
          expense_head_id: entry.expense_head_id,
          entry_date: entry.entry_date,
          amount_poisha: String(entry.amount_poisha ?? '0'),
          vat_poisha: String(entry.vat_poisha ?? '0'),
          method_id: entry.method_id,
          rate_profile_id: entry.rate_profile_id,
          charge_bp:
            entry.charge_bp === undefined || entry.charge_bp === null ? 0 : entry.charge_bp,
          charge_poisha: String(entry.charge_poisha ?? '0'),
          total_outflow_poisha: String(entry.total_outflow_poisha ?? '0'),
          remark: entry.remark,
          txn_ref: entry.txn_ref ?? null,
          status: entry.status,
          void_requested_by: entry.void_requested_by ?? null,
          void_requested_at: entry.void_requested_at ?? null,
          void_request_reason: entry.void_request_reason ?? null,
          voided_by: entry.voided_by ?? null,
          voided_at: entry.voided_at ?? null,
          void_reason: entry.void_reason ?? null,
          supersedes_id: entry.supersedes_id ?? null,
          superseded_at: entry.superseded_at ?? null,
          created_by: entry.created_by,
          created_at: entry.created_at,
          updated_at: entry.updated_at ?? undefined,
          sync_status: 'synced',
          sync_error: null,
        }));
        const serverIds = new Set(rows.map((row) => row.id));
        await db.transaction('rw', db.expenseEntries, async () => {
          // Preserve pending/rejected local work unless the server returned that id,
          // in which case the authoritative server row wins.
          const preserved = (await db.expenseEntries.toArray()).filter(
            (row) =>
              (row.sync_status === 'pending' || row.sync_status === 'rejected') &&
              !serverIds.has(row.id),
          );
          await db.expenseEntries.clear();
          if (rows.length > 0) await db.expenseEntries.bulkPut(rows);
          if (preserved.length > 0) await db.expenseEntries.bulkPut(preserved);
        });
      }

      // Plan 025 (CLT-T-121): offline cache for /pending and parent communication.
      // Each delivered list replaces its table so deleted or stale rows do not linger.
      if (Array.isArray(data.feeDues)) {
        const rows: CachedFeeDue[] = data.feeDues.map((due) => ({
          id: due.id,
          center_id: due.center_id ?? undefined,
          student_id: due.student_id,
          fee_head_id: due.fee_head_id,
          period_month: due.period_month,
          amount_poisha: String(due.amount_poisha ?? '0'),
          due_date: due.due_date,
          last_payment_date: due.last_payment_date,
          upcoming_from: due.upcoming_from,
          is_one_time_half_month: Boolean(due.is_one_time_half_month),
          status: due.status,
          paid_entry_id: due.paid_entry_id ?? null,
          paid_at: due.paid_at ?? null,
          waived_by: due.waived_by ?? null,
          waive_reason: due.waive_reason ?? null,
          waived_at: due.waived_at ?? null,
          created_by: due.created_by ?? null,
          created_at: due.created_at ?? undefined,
          updated_at: due.updated_at ?? undefined,
        }));
        await db.transaction('rw', db.feeDues, async () => {
          await db.feeDues.clear();
          if (rows.length > 0) await db.feeDues.bulkPut(rows);
        });
      }

      if (Array.isArray(data.messageTemplates)) {
        const rows: CachedMessageTemplate[] = data.messageTemplates.map((template) => ({
          id: template.id,
          center_id: template.center_id ?? undefined,
          channel: template.channel,
          language: template.language,
          subject: template.subject ?? null,
          body: template.body,
          updated_by: template.updated_by ?? null,
          created_at: template.created_at ?? undefined,
          updated_at: template.updated_at ?? undefined,
        }));
        await db.transaction('rw', db.messageTemplates, async () => {
          await db.messageTemplates.clear();
          if (rows.length > 0) await db.messageTemplates.bulkPut(rows);
        });
      }

      if (Array.isArray(data.communicationLogs)) {
        const rows: CachedCommunicationLog[] = data.communicationLogs.map((log) => ({
          id: log.id,
          center_id: log.center_id ?? undefined,
          student_id: log.student_id ?? undefined,
          due_id: log.due_id ?? null,
          channel: log.channel,
          language: log.language ?? null,
          recipient: log.recipient ?? undefined,
          sent_by: log.sent_by ?? undefined,
          sent_at: log.sent_at,
          created_at: log.created_at ?? undefined,
          sync_status: 'synced',
        }));
        await db.transaction('rw', db.communicationLogs, async () => {
          const pending = (await db.communicationLogs.toArray()).filter(
            (row) => row.sync_status === 'pending',
          );
          await db.communicationLogs.clear();
          if (rows.length > 0) await db.communicationLogs.bulkPut(rows);
          if (pending.length > 0) await db.communicationLogs.bulkPut(pending);
        });
      }

      if (Array.isArray(data.profiles)) {
        const mappedProfiles: CachedProfile[] = data.profiles.map((p) => ({
          id: p.id,
          role: p.role,
          display_name: p.full_name, // Map Postgres full_name to Dexie display_name
          active: p.active,
          default_route: p.role === 'staff' ? '/entries/new' : '/dashboard',
          created_at: new Date().toISOString(),
        }));
        if (mappedProfiles.length > 0) {
          await db.profiles.bulkPut(mappedProfiles);
        }
        await pruneReplacedProfiles(
          mappedProfiles.map((p) => p.id),
          db,
        );
      }

      if (Array.isArray(data.settlements)) {
        const mappedSettlements: CachedSettlement[] = data.settlements.map((s) => ({
          id: s.id,
          month: s.month,
          payable_id: s.payable_id,
          expected_poisha: s.expected_poisha?.toString() ?? '0',
          paid_poisha: s.paid_poisha?.toString() ?? '0',
          variance_poisha: s.variance_poisha?.toString() ?? '0',
          status: s.status,
          overpayment_review_status:
            s.overpayment_review_status === 'approved'
              ? 'approved'
              : s.overpayment_review_status === 'none'
                ? 'none'
                : undefined,
          note: s.note ?? undefined,
          overpayment_approved_amount_poisha:
            s.overpayment_approved_amount_poisha?.toString() ?? undefined,
          overpayment_reason: s.overpayment_reason ?? undefined,
          overpayment_approved_by: s.overpayment_approved_by ?? undefined,
          overpayment_approved_at: s.overpayment_approved_at ?? undefined,
        }));
        if (mappedSettlements.length > 0) {
          await db.settlements.bulkPut(mappedSettlements);
        }
        await pruneReplacedSettlements(
          mappedSettlements.map((s) => s.id),
          db,
        );
      }

      // Plan 026: each delivered payment list replaces the table so stale rows
      // cannot linger; settlement payments are append-only on the server.
      if (Array.isArray(data.settlementPayments)) {
        const rows: CachedSettlementPayment[] = data.settlementPayments.map((payment) => ({
          id: payment.id,
          settlement_id: payment.settlement_id,
          amount_poisha: String(payment.amount_poisha ?? '0'),
          paid_on: payment.paid_on,
          reference: payment.reference ?? undefined,
          is_reversal: Boolean(payment.is_reversal),
          reverses_payment_id: payment.reverses_payment_id ?? undefined,
          reverses_id: payment.reverses_id ?? payment.reverses_payment_id ?? undefined,
          receipt_storage_path: payment.receipt_storage_path ?? undefined,
          receipt_path: payment.receipt_path ?? payment.receipt_storage_path ?? undefined,
          note: payment.note ?? undefined,
          recorded_by: payment.recorded_by ?? undefined,
          created_at: payment.created_at ?? undefined,
        }));
        await db.transaction('rw', db.settlementPayments, async () => {
          await db.settlementPayments.clear();
          if (rows.length > 0) await db.settlementPayments.bulkPut(rows);
        });
      }

      if (Array.isArray(data.statements)) {
        const payableIdsByStatement = new Map<string, string[]>();
        for (const link of data.statementPayables ?? []) {
          const list = payableIdsByStatement.get(link.statement_id) ?? [];
          list.push(link.payable_id);
          payableIdsByStatement.set(link.statement_id, list);
        }
        const mappedStatements: CachedStatement[] = data.statements.map((st) => ({
          id: st.id,
          month: st.month,
          kind: st.kind,
          source: st.source,
          status: st.status,
          total_gross_poisha: st.statement_total_poisha?.toString() ?? undefined,
          expected_poisha: st.expected_poisha?.toString() ?? undefined,
          variance_poisha: st.variance_poisha?.toString() ?? undefined,
          payable_id: st.payable_id ?? undefined,
          payable_ids: payableIdsByStatement.get(st.id) ?? undefined,
          note: st.note ?? undefined,
          reconciled_at: st.reconciled_at ?? undefined,
          reconciled_by: st.reconciled_by ?? undefined,
        }));
        if (mappedStatements.length > 0) {
          await db.statements.bulkPut(mappedStatements);
        }
        await pruneReplacedStatements(
          mappedStatements.map((s) => s.id),
          db,
        );
      }

      if (data.rejectedOps && Array.isArray(data.rejectedOps)) {
        const serverPendingOpIds = new Set(data.rejectedOps.map((op) => op.op_id));

        // Prune local pending ops that were resolved or discarded on the server
        const localPending = await db.rejectedOps.where('status').equals('pending').toArray();
        for (const localOp of localPending) {
          if (!serverPendingOpIds.has(localOp.opId)) {
            await db.rejectedOps.delete(localOp.opId);
          }
        }

        for (const op of data.rejectedOps) {
          await db.rejectedOps.put({
            opId: op.op_id,
            entry_id: op.entry_id ?? undefined,
            error_code: op.reason,
            error_message: op.reason,
            rejected_at: op.created_at,
            status: op.resolution_status,
            payload: op.payload,
          });
        }
      }
    }

    // Ingest visible entries returned from monotonic SQL query
    if (myEpoch !== pullEpoch) {
      return;
    }
    if (data.entries && data.entries.length > 0) {
      for (const entry of data.entries) {
        if (myEpoch !== pullEpoch) {
          return;
        }
        const localEntry: LocalEntry = {
          id: entry.id,
          entry_number: entry.entry_number
            ? `E-${entry.entry_date.replace(/-/g, '').substring(0, 6)}-${entry.entry_number.toString().padStart(6, '0')}`
            : undefined,
          local_id: `#LOCAL-${entry.id.substring(0, 6)}`,
          entry_date: entry.entry_date,
          customer_name: entry.customer_name,
          sub_qty: entry.sub_qty,
          sub_description: entry.sub_description ?? undefined,
          method_id: entry.method_id,
          gross_poisha: entry.gross_poisha.toString(),
          vat_poisha: entry.vat_poisha.toString(),
          commission_poisha: entry.commission_poisha.toString(),
          charge_poisha:
            entry.charge_poisha !== undefined && entry.charge_poisha !== null
              ? entry.charge_poisha.toString()
              : (
                  BigInt(entry.business_charge_poisha) + BigInt(entry.customer_charge_poisha)
                ).toString(),
          business_charge_poisha: entry.business_charge_poisha.toString(),
          customer_charge_poisha: entry.customer_charge_poisha.toString(),
          net_poisha: entry.net_poisha.toString(),
          txn_ref: entry.txn_ref ?? undefined,
          notes: entry.notes ?? undefined,
          status: entry.status,
          sync_status: 'synced',
          created_by: entry.created_by,
          created_by_role: entry.created_by_role,
          created_at: entry.created_at,
          server_seq: entry.server_seq.toString(),
          stale_rates: entry.stale_rates,
          rate_profile_id: entry.rate_profile_id,
          supersedes_id: entry.supersedes_id ?? undefined,
          device_id: entry.device_id ?? undefined,
          snapshot: (entry.snapshot as unknown as LocalEntry['snapshot']) ?? undefined,
          student_id: entry.student_id ?? undefined,
          fee_head_id: entry.fee_head_id ?? undefined,
          period_month: entry.period_month ?? undefined,
          fee_amount_override_reason: entry.fee_amount_override_reason ?? undefined,
        };

        await db.entries.put(localEntry);
      }
    }

    if (myEpoch !== pullEpoch) {
      return;
    }
    cursor = data.nextCursor;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('clt_server_cursor', cursor);
    }
    await db.meta.put({
      key: 'server_cursor',
      value: cursor,
      updated_at: new Date().toISOString(),
    });

    hasMore = data.hasMore;
    isFirstBatch = false;
  }
}
