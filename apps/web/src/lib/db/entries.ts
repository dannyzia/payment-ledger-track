import { db, type LocalEntry } from './index';
import { enqueueCreateEntry, enqueueSupersedeEntry } from './outbox';
import { getMaxKnownRateVersion } from './rates';
import type { RateSnapshot } from '@clt/calc';

export interface SaveEntryInput {
  entryDate: string;
  customerName: string;
  centerId?: string | undefined;
  subQty: number;
  subDescription?: string | undefined;
  methodId: string;
  grossPoisha: bigint;
  vatPoisha: bigint;
  commissionPoisha: bigint;
  businessChargePoisha: bigint;
  customerChargePoisha: bigint;
  netPoisha: bigint;
  snapshot: RateSnapshot;
  vatInputPoisha?: bigint | undefined;
  vatOverridePoisha?: bigint | undefined;
  vatOverrideReason?: string | undefined;
  commissionOverridePoisha?: bigint | undefined;
  txnRef?: string | undefined;
  notes?: string | undefined;
  rateProfileId: string;
  userId: string;
  supersedesOriginalId?: string | undefined;
  // CLT-T-105 (plan 024 §8.3): a fee payment names its student, head and period.
  studentId?: string | undefined;
  feeHeadId?: string | undefined;
  periodMonth?: string | undefined;
  feeAmountOverrideReason?: string | undefined;
}

export async function saveLocalEntry(input: SaveEntryInput): Promise<LocalEntry> {
  const entryId = crypto.randomUUID().toLowerCase();
  const localBadge = `#LOCAL-${entryId.substring(0, 6)}`;
  const maxRateVersion = await getMaxKnownRateVersion();
  const totalCharge = input.businessChargePoisha + input.customerChargePoisha;

  const entryRecord: LocalEntry = {
    id: entryId,
    center_id: input.centerId ?? undefined,
    local_id: localBadge,
    entry_date: input.entryDate,
    customer_name: input.customerName,
    sub_qty: input.subQty,
    sub_description: input.subDescription ?? undefined,
    method_id: input.methodId,
    gross_poisha: input.grossPoisha.toString(),
    vat_poisha: input.vatPoisha.toString(),
    commission_poisha: input.commissionPoisha.toString(),
    charge_poisha: totalCharge.toString(),
    business_charge_poisha: input.businessChargePoisha.toString(),
    customer_charge_poisha: input.customerChargePoisha.toString(),
    net_poisha: input.netPoisha.toString(),
    txn_ref: input.txnRef ?? undefined,
    notes: input.notes ?? undefined,
    status: 'active',
    sync_status: 'pending',
    created_by: input.userId,
    created_at: new Date().toISOString(),
    stale_rates: false,
    rate_profile_id: input.rateProfileId,
    snapshot: input.snapshot,
    vat_input_poisha:
      input.vatInputPoisha !== undefined ? input.vatInputPoisha.toString() : undefined,
    vat_override_poisha:
      input.vatOverridePoisha !== undefined ? input.vatOverridePoisha.toString() : undefined,
    vat_override_reason: input.vatOverrideReason ?? undefined,
    supersedes_id: input.supersedesOriginalId ?? undefined,
    student_id: input.studentId ?? undefined,
    fee_head_id: input.feeHeadId ?? undefined,
    period_month: input.periodMonth ?? undefined,
    fee_amount_override_reason: input.feeAmountOverrideReason ?? undefined,
  };

  // Wire payload conforming to rpc_push_sync_op, entryDtoSchema, and canonical RFC 8785 hash format
  // PRD §6.3 (F20) & chk_vat_input_mode_exclusivity: vatInputPoisha MUST be null when not manual
  const wirePayload = {
    id: entryId, // Explicit ID required by server create_entry
    entryId,
    centerId: input.centerId ?? null, // Server tenant IDOR check (CLT-T-073)
    entryDate: input.entryDate,
    customerName: input.customerName,
    subQty: input.subQty,
    subDescription: input.subDescription ?? null,
    methodId: input.methodId,
    grossPoisha: input.grossPoisha.toString(),
    snapshot: input.snapshot,
    rateSnapshot: input.snapshot,
    vatInputPoisha: input.vatInputPoisha !== undefined ? input.vatInputPoisha.toString() : null,
    vatOverridePoisha:
      input.vatOverridePoisha !== undefined ? input.vatOverridePoisha.toString() : null,
    vatOverrideReason: input.vatOverrideReason ?? null,
    commissionOverridePoisha:
      input.commissionOverridePoisha !== undefined
        ? input.commissionOverridePoisha.toString()
        : null,
    vatPoisha: input.vatPoisha.toString(),
    commissionPoisha: input.commissionPoisha.toString(),
    chargePoisha: totalCharge.toString(),
    businessChargePoisha: input.businessChargePoisha.toString(),
    customerChargePoisha: input.customerChargePoisha.toString(),
    netPoisha: input.netPoisha.toString(),
    netAfterDeductionsPoisha: input.netPoisha.toString(),
    txnRef: input.txnRef ?? null,
    notes: input.notes ?? null,
    rateProfileId: input.rateProfileId,
    studentId: input.studentId ?? null,
    feeHeadId: input.feeHeadId ?? null,
    periodMonth: input.periodMonth ?? null,
    feeAmountOverrideReason: input.feeAmountOverrideReason ?? null,
  };

  await db.transaction('rw', [db.entries, db.outbox], async () => {
    await db.entries.put(entryRecord);

    if (input.supersedesOriginalId) {
      // Mark original entry locally as superseded to prevent double-counting in offline ledger/reports
      await db.entries.update(input.supersedesOriginalId, {
        status: 'superseded',
      });

      await enqueueSupersedeEntry({
        opId: crypto.randomUUID().toLowerCase(),
        userId: input.userId,
        centerId: input.centerId,
        payload: {
          originalEntryId: input.supersedesOriginalId,
          replacement: wirePayload,
        },
        maxKnownRateVersion: maxRateVersion,
      });
    } else {
      await enqueueCreateEntry({
        opId: crypto.randomUUID().toLowerCase(),
        userId: input.userId,
        centerId: input.centerId,
        payload: wirePayload,
        maxKnownRateVersion: maxRateVersion,
      });
    }
  });

  return entryRecord;
}

export async function checkDuplicate(input: {
  entryDate: string;
  methodId: string;
  txnRef?: string | undefined;
  customerName: string;
  grossPoisha: bigint;
  centerId?: string | undefined;
  excludeEntryId?: string | undefined;
}): Promise<boolean> {
  let activeEntries = await db.entries
    .where('entry_date')
    .equals(input.entryDate)
    .filter((e) => e.status === 'active')
    .toArray();

  // Tenant-scoped duplicate detection: never match another center's entries.
  if (input.centerId) {
    activeEntries = activeEntries.filter((e) => e.center_id === input.centerId);
  }

  if (input.excludeEntryId) {
    activeEntries = activeEntries.filter((e) => e.id !== input.excludeEntryId);
  }

  if (input.txnRef) {
    const normRef = input.txnRef.trim().toUpperCase();
    const hasRefMatch = activeEntries.some(
      (e) => e.method_id === input.methodId && e.txn_ref?.toUpperCase() === normRef,
    );
    if (hasRefMatch) return true;
  }

  const grossStr = input.grossPoisha.toString();
  return activeEntries.some(
    (e) =>
      e.customer_name.toLowerCase() === input.customerName.toLowerCase() &&
      e.gross_poisha === grossStr,
  );
}
