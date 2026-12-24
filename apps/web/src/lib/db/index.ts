import Dexie, { type Table } from 'dexie';
import type { RateSnapshot } from '@clt/calc';
import { session } from '$lib/auth/session.svelte';
import type { StudentPhotoMime } from '$lib/fees/photo-validation';

export interface LocalEntry {
  id: string; // UUID
  center_id?: string | undefined;
  entry_number?: string | undefined; // Formatted E-YYYYMM-XXXXXX or null pre-sync
  local_id: string; // #LOCAL-xxxx badge
  entry_date: string; // YYYY-MM-DD (Asia/Dhaka)
  customer_name: string;
  sub_qty: number;
  sub_description?: string | undefined;
  method_id: string; // UUID references payment_methods
  gross_poisha: string; // SerializedPoisha decimal string (Rule 2)
  vat_poisha: string;
  commission_poisha: string;
  charge_poisha: string; // Required financial partition total
  business_charge_poisha: string;
  customer_charge_poisha: string;
  net_poisha: string;
  txn_ref?: string | undefined;
  notes?: string | undefined;
  status: 'active' | 'voided' | 'superseded';
  sync_status: 'pending' | 'synced' | 'rejected';
  created_by: string;
  created_by_role?: 'staff' | 'admin' | 'owner' | 'super_admin' | undefined; // Plan 023 §6.7: super_admin marks a platform row
  created_at: string;
  server_seq?: string | undefined;
  stale_rates: boolean;
  rate_profile_id: string;
  snapshot?: RateSnapshot | undefined; // Rule 4 immutable rate snapshot
  vat_input_poisha?: string | undefined;
  vat_override_poisha?: string | undefined;
  vat_override_reason?: string | undefined;
  supersedes_id?: string | undefined; // Original entry ID if created in supersede mode
  device_id?: string | undefined;
  dup_txn_flag?: boolean | undefined;
  void_requested_by?: string | undefined;
  void_reason?: string | undefined;
  stale_review_status?: 'none' | 'flagged' | 'approved' | 'rejected' | undefined; // DDL check: ('none','flagged','approved','rejected')
  // CLT-T-105 (plan 024 §8.1): a fee entry also points at a student and a head.
  // All four are optional, so a free-text entry is unchanged.
  student_id?: string | undefined;
  fee_head_id?: string | undefined;
  period_month?: string | undefined; // YYYY-MM-01
  fee_amount_override_reason?: string | undefined;
}

export interface LocalOutboxOp {
  opId: string;
  userId: string; // Required for multi-user outbox partitioning (Plan 011, Test #62)
  centerId?: string | undefined; // Tenant scope for shift-handover flush (CLT-T-075)
  type:
    | 'create_entry'
    | 'create_student'
    | 'request_void'
    | 'void_entry'
    | 'supersede_entry'
    | 'discard_rejected_entry';
  payload: Record<string, unknown>;
  clientCreatedAt: string;
  payloadHash?: string | undefined;
  supersedesRejectedOpId?: string | undefined;
  supersedes_rejected_op_id?: string | undefined; // Backward-compatible snake_case alias
  maxKnownRateVersion: number;
  status: 'pending' | 'in_flight' | 'rejected' | 'resolved';
  outboxState?: string | undefined;
  rejectionReason?: string | undefined;
  errorMessage?: string | undefined;
}

export interface CachedRateProfile {
  id: string;
  center_id?: string | undefined;
  version: number;
  status: 'draft' | 'published';
  effective_from: string; // YYYY-MM-DD
  vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
  vat_bp: number;
  vat_poisha?: string | undefined;
  commission_bp: number;
  commission_mode?: 'percent' | 'fixed' | undefined;
  commission_poisha?: string | undefined;
  commission_base: 'gross_minus_vat' | 'gross';
  charges_borne_by?: 'business' | 'customer' | undefined;
  note?: string | undefined;
  method_rates: Record<
    string,
    {
      fee_bp: number;
      charge_mode?: 'percent' | 'fixed' | undefined;
      charge_poisha?: string | undefined;
      charges_borne_by: 'business' | 'customer';
    }
  >;
}

export interface CachedPaymentMethod {
  id: string;
  center_id?: string | undefined;
  code: string;
  name: string;
  requires_txn_ref: boolean;
  display_order: number;
  active: boolean;
}

export interface CachedPayable {
  id: string;
  center_id?: string | undefined;
  name: string; // Aligned with DDL column name
  kind: 'vat' | 'method_charge' | 'commission';
  method_id?: string | undefined;
  code?: string | undefined;
  recipient_name?: string | undefined; // Backward-compatible alias
  recipient_account?: string | undefined;
  due_day: number;
  remind_days_before?: number | undefined;
  active: boolean;
}

export interface CachedProfile {
  id: string; // auth.users UUID
  role: 'owner' | 'admin' | 'staff';
  display_name: string;
  active: boolean;
  phone?: string | undefined;
  default_route: string;
  created_at: string;
}

export interface CachedSettlement {
  id: string;
  center_id?: string | undefined;
  month: string; // YYYY-MM-01
  payable_id: string;
  expected_poisha: string;
  paid_poisha: string;
  variance_poisha?: string | undefined;
  status: 'not_applicable' | 'due' | 'partly_paid' | 'paid' | 'overpaid';
  note?: string | undefined;
  overpayment_review_status?: 'none' | 'approved' | undefined;
  overpayment_approved_amount_poisha?: string | undefined;
  overpayment_reason?: string | undefined;
  overpayment_approved_by?: string | undefined;
  overpayment_approved_at?: string | undefined;
}

export interface CachedSettlementPayment {
  id: string;
  settlement_id: string;
  amount_poisha: string;
  paid_on: string;
  reference?: string | undefined;
  is_reversal?: boolean | undefined;
  reverses_payment_id?: string | undefined; // Aligned with DDL
  reverses_id?: string | undefined; // Backward-compatible alias
  receipt_storage_path?: string | undefined; // Aligned with DDL
  receipt_path?: string | undefined; // Backward-compatible alias
  note?: string | undefined;
  recorded_by?: string | undefined;
  created_at?: string | undefined;
}

export interface CachedStatement {
  id: string;
  center_id?: string | undefined;
  month: string;
  kind: 'single_payable' | 'combined_card';
  source: 'manual_total' | 'file';
  status: 'open' | 'reconciled' | 'superseded';
  total_gross_poisha?: string | undefined;
  total_fee_poisha?: string | undefined;
  net_poisha?: string | undefined;
  expected_poisha?: string | undefined;
  variance_poisha?: string | undefined;
  reconciled_at?: string | undefined;
  reconciled_by?: string | undefined;
  // Client-authoritative fields cached by Mode A screens before background sync (CLT-D-019)
  statement_total_poisha?: string | undefined;
  payable_ids?: string[] | undefined;
  payable_id?: string | undefined;
  note?: string | undefined;
}

export interface CachedStatementLine {
  id: string;
  statement_id: string;
  line_date: string;
  gross_poisha: string;
  fee_poisha: string;
  net_poisha?: string | undefined;
  match_status: 'unmatched' | 'matched' | 'accepted';
  matched_entry_id?: string | undefined;
  is_active_match?: boolean | undefined;
  review_note?: string | undefined;
}

export interface CachedMonthClose {
  month: string; // YYYY-MM-01
  status: 'closed' | 'open';
  closed_at?: string | undefined;
  closed_by?: string | undefined;
  reopened_at?: string | undefined;
  reopened_by?: string | undefined;
  reopen_reason?: string | undefined;
}

export interface CachedRejectedOp {
  opId: string;
  op_id?: string | undefined; // Backward-compatible snake_case alias
  entry_id?: string | undefined;
  error_code: string;
  error_message: string;
  reason?: string | undefined; // Backward-compatible alias for error_message
  rejected_at: string;
  status: 'pending' | 'resolved' | 'discarded';
  payload: Record<string, unknown>;
}

export interface CachedMeta {
  key: string; // 'pullCursor', 'deviceId', 'lastSync'
  value: string | number | boolean | Record<string, unknown>;
  updated_at: string;
}

export interface CachedAppSettings {
  id: string | boolean;
  center_id?: string | undefined;
  net_label: string;
  reconcile_tolerance_poisha: string;
  timezone?: string | undefined;
  currency?: string | undefined;
  locale?: string | undefined;
  organization_name?: string | undefined;
  business_address?: string | undefined;
  vat_registration_no?: string | undefined;
  sync_retention_days?: number | undefined;
  /** Plan 025 §2: day of the previous month when next month's dues become Upcoming. */
  fee_upcoming_notice_day?: number | undefined;
  /** Plan 025 §2: last payment day of the fee month before a due shows Overdue. */
  fee_last_payment_day?: number | undefined;
  /** Plan 026 §2: reporting-year mode for period presets. */
  fiscal_year_mode?: 'calendar' | 'bd_fiscal' | undefined;
  updated_at: string;
}

/** One cached expense category for the offline expense form (Plan 026). */
export interface CachedExpenseHead {
  id: string;
  center_id?: string | undefined;
  code: string;
  name: string;
  sort_order: number;
  active: boolean;
  created_at?: string | undefined;
  updated_at?: string | undefined;
}

/** Offline-first operating expense row. Poisha stay decimal strings and are not indexed. */
export interface LocalExpenseEntry {
  id: string;
  center_id?: string | undefined;
  local_id: string;
  expense_number?: string | undefined;
  expense_head_id: string;
  entry_date: string;
  amount_poisha: string;
  vat_poisha: string;
  method_id: string;
  rate_profile_id?: string | undefined;
  charge_bp?: number | undefined;
  charge_poisha: string;
  total_outflow_poisha: string;
  remark: string;
  txn_ref?: string | null | undefined;
  status: 'active' | 'voided' | 'superseded';
  void_requested_by?: string | null | undefined;
  void_requested_at?: string | null | undefined;
  void_request_reason?: string | null | undefined;
  voided_by?: string | null | undefined;
  voided_at?: string | null | undefined;
  void_reason?: string | null | undefined;
  supersedes_id?: string | null | undefined;
  superseded_at?: string | null | undefined;
  created_by?: string | undefined;
  created_at: string;
  updated_at?: string | undefined;
  sync_status: 'pending' | 'synced' | 'rejected';
  sync_error?: string | null | undefined;
}

/**
 * Plan 025 §5.4: one cached monthly fee due. `amount_poisha` is a decimal string
 * and is deliberately not indexed (PRD §9.1).
 */
export interface CachedFeeDue {
  id: string;
  center_id?: string | undefined;
  student_id: string;
  fee_head_id: string;
  /** `YYYY-MM-01` (Asia/Dhaka month start). */
  period_month: string;
  amount_poisha: string;
  due_date: string;
  last_payment_date: string;
  upcoming_from: string;
  is_one_time_half_month: boolean;
  status: 'pending' | 'paid' | 'waived';
  paid_entry_id?: string | null | undefined;
  paid_at?: string | null | undefined;
  waived_by?: string | null | undefined;
  waive_reason?: string | null | undefined;
  waived_at?: string | null | undefined;
  created_by?: string | null | undefined;
  created_at?: string | undefined;
  updated_at?: string | undefined;
}

/** One center-editable parent message template (Plan 025 §5.1). */
export interface CachedMessageTemplate {
  id: string;
  center_id?: string | undefined;
  channel: 'sms' | 'email' | 'whatsapp';
  language: 'en' | 'bn';
  subject?: string | null | undefined;
  body: string;
  updated_by?: string | null | undefined;
  created_at?: string | undefined;
  updated_at?: string | undefined;
}

/** One append-only parent communication attempt (Plan 025 §5.1). */
export interface CachedCommunicationLog {
  id: string;
  center_id?: string | undefined;
  student_id?: string | undefined;
  due_id?: string | null | undefined;
  channel: 'call' | 'sms' | 'email' | 'whatsapp';
  language?: 'en' | 'bn' | null | undefined;
  recipient?: string | undefined;
  sent_by?: string | undefined;
  sent_at: string;
  created_at?: string | undefined;
  /** Local delivery state for offline attempts; not indexed (Dexie v4). */
  sync_status?: 'pending' | 'synced' | undefined;
}

/**
 * CLT-T-105 (plan 024 §8.1): a student registered on this device. `roll_no` is null
 * until the student syncs; the app shows `#PENDING` in its place.
 */
export interface LocalStudent {
  id: string;
  center_id?: string | undefined;
  roll_no: string | null;
  name: string;
  guardian_name: string;
  guardian_phone_1: string;
  guardian_phone_2?: string | undefined;
  guardian_whatsapp?: string | undefined;
  guardian_email?: string | undefined;
  guardian_address?: string | undefined;
  photo_path?: string | undefined;
  /** CLT-T-111: compressed photo waiting to upload after the student syncs (not indexed). */
  pending_photo_bytes?: Uint8Array | undefined;
  pending_photo_mime?: StudentPhotoMime | undefined;
  tuition_fee_head_id?: string | undefined;
  enrolled_on: string; // YYYY-MM-DD
  status: 'active' | 'inactive' | 'withdrawn';
  sync_status: 'pending' | 'synced' | 'rejected';
  /** Why the server refused the registration; shown in the register (plan 024 §8.4). */
  sync_rejection_reason?: string | undefined;
  created_at: string;
}

/** One of the center's five fee heads, cached for the fee form and the receipt. */
export interface CachedFeeHead {
  id: string;
  center_id?: string | undefined;
  code: string;
  name: string;
  kind: 'admission' | 'tuition' | 'half';
  subjects?: number | null | undefined;
  active: boolean;
  sort_order: number;
}

/** One head's published rate, so a fee entry can be priced with no network. */
export interface CachedFeeHeadRate {
  /** `${rate_profile_id}:${fee_head_id}` — Dexie needs one key. */
  id: string;
  rate_profile_id: string;
  fee_head_id: string;
  amount_poisha: string;
  vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
  vat_bp: number;
  vat_poisha: string;
  commission_bp: number;
  commission_mode?: 'percent' | 'fixed' | undefined;
  commission_poisha?: string | undefined;
}

/**
 * CLT-T-105 (plan 024 §8.5): one row per receipt print. The record is local, so the
 * `Duplicate` stamp is per device — an accepted Phase 1 gap (§9.1).
 */
export interface LocalReceiptPrint {
  id: string;
  entry_id: string;
  printed_at: string;
  device_id?: string | undefined;
}

export class CosmoDatabase extends Dexie {
  entries!: Table<LocalEntry, string>;
  outbox!: Table<LocalOutboxOp, string>;
  rateProfiles!: Table<CachedRateProfile, string>;
  methods!: Table<CachedPaymentMethod, string>;
  payables!: Table<CachedPayable, string>;
  profiles!: Table<CachedProfile, string>;
  settlements!: Table<CachedSettlement, string>;
  settlementPayments!: Table<CachedSettlementPayment, string>;
  statements!: Table<CachedStatement, string>;
  statementLines!: Table<CachedStatementLine, string>;
  monthCloses!: Table<CachedMonthClose, string>;
  rejectedOps!: Table<CachedRejectedOp, string>;
  meta!: Table<CachedMeta, string>;
  appSettings!: Table<CachedAppSettings, string | boolean>;
  receiptPrints!: Table<LocalReceiptPrint, string>;
  localStudents!: Table<LocalStudent, string>;
  feeHeads!: Table<CachedFeeHead, string>;
  feeHeadRates!: Table<CachedFeeHeadRate, string>;
  feeDues!: Table<CachedFeeDue, string>;
  messageTemplates!: Table<CachedMessageTemplate, string>;
  communicationLogs!: Table<CachedCommunicationLog, string>;
  expenseHeads!: Table<CachedExpenseHead, string>;
  expenseEntries!: Table<LocalExpenseEntry, string>;

  constructor(databaseName: string = 'CosmoLedgerTrackDB') {
    super(databaseName);

    // Dexie Indexing Invariant (PRD §9.1):
    // NO indexes on string monetary amounts (lexicographical sorting bug prevention).
    // NO indexes on boolean properties (W3C IndexedDB spec key compatibility).
    this.version(1).stores({
      entries: 'id, entry_date, status, server_seq, created_by, method_id, sync_status',
      outbox: 'opId, userId, type, status, clientCreatedAt',
      rateProfiles: 'id, version, status, effective_from',
      methods: 'id, code, display_order',
      payables: 'id, kind, method_id',
      profiles: 'id, role',
      settlements: 'id, month, payable_id, status',
      settlementPayments: 'id, settlement_id, paid_on',
      statements: 'id, month, status, kind',
      statementLines: 'id, statement_id, match_status, matched_entry_id',
      monthCloses: 'month, status',
      rejectedOps: 'opId, status, rejected_at',
      meta: 'key',
      appSettings: 'id',
    });

    // v2 (CLT-T-105): receipt prints. A reprint shows `Duplicate`.
    this.version(2).stores({
      receiptPrints: 'id, entry_id, printed_at',
    });

    // v3 (CLT-T-105): students registered on the device, plus the fee catalog the fee
    // form and the receipt need offline. No index on a money string (PRD §9.1).
    this.version(3).stores({
      localStudents: 'id, status, guardian_phone_1, roll_no, name, sync_status',
      feeHeads: 'id, code, kind, sort_order',
      feeHeadRates: 'id, rate_profile_id, fee_head_id',
    });

    // v4 (CLT-T-121, Plan 025 §5.4): monthly dues, parent message templates and the
    // append-only communication log, so `/pending` and the reminder drawer work offline.
    // No index on `amount_poisha` (money string) or any boolean field (PRD §9.1).
    this.version(4).stores({
      feeDues: 'id, period_month, student_id, status, due_date, paid_entry_id',
      messageTemplates: 'id, [channel+language], channel, language',
      communicationLogs: 'id, due_id, student_id, sent_at',
    });

    // v5 (CLT-T-129, Plan 026 §4): expense heads and the offline expense ledger.
    // No index on any poisha string or boolean field (PRD §9.1).
    this.version(5).stores({
      expenseHeads: 'id, code, sort_order',
      expenseEntries: 'id, entry_date, expense_head_id, method_id, status, sync_status',
    });
  }
}

/**
 * Multi-center client isolation (CLT-T-075): every franchise center gets its own
 * physical IndexedDB database (KumonLedger_<centerId>), so a shared counter tablet
 * never leaks one center's cache into another's. A missing/empty center falls back to
 * the legacy default database (super-admin / pre-tenant sessions).
 */
const dbInstances = new Map<string, CosmoDatabase>();

export function getCenterDb(centerId?: string | null): CosmoDatabase {
  const key = centerId && centerId.trim() !== '' ? `KumonLedger_${centerId}` : 'CosmoLedgerTrackDB';
  let instance = dbInstances.get(key);
  if (!instance) {
    instance = new CosmoDatabase(key);
    dbInstances.set(key, instance);
  }
  return instance;
}

/**
 * Backwards-compatible `db`: a Proxy that forwards every access to the currently
 * authenticated center's database (resolved lazily on each call), so existing UI
 * code needs no changes. Methods are bound to the resolved instance.
 */
export const db: CosmoDatabase = new Proxy<CosmoDatabase>(Object.create(CosmoDatabase.prototype), {
  get(_target: CosmoDatabase, prop: string | symbol): unknown {
    const instance = getCenterDb(session.user?.centerId);
    const value = Reflect.get(instance, prop, instance);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
  has(_target: CosmoDatabase, prop: string | symbol): boolean {
    return Reflect.has(getCenterDb(session.user?.centerId), prop);
  },
});
