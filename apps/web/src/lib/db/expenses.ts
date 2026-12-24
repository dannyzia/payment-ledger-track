import { db, type CosmoDatabase, type LocalExpenseEntry } from '$lib/db';
import { authFetch } from '$lib/api/client';
import { computeExpenseCharge } from '$lib/expenses/calc';
import { session } from '$lib/auth/session.svelte';

/**
 * Plan 026 §4 (CLT-T-129): offline-first expense persistence.
 *
 * `saveExpenseOffline` prices an expense with the cached published rate profile and
 * saves it immediately with `sync_status: 'pending'`. `flushPendingExpenses` POSTs
 * pending rows to `/api/v1/expenses` before a pull; permanent rejections stay in
 * IndexedDB as `'rejected'` so user work is never deleted.
 */

export interface SaveExpenseOfflineInput {
  id?: string;
  centerId?: string | null;
  expenseHeadId: string;
  entryDate: string;
  amountPoisha: string | bigint;
  vatPoisha?: string | bigint;
  methodId: string;
  remark: string;
  txnRef?: string | null;
  createdBy?: string;
}

function toBigInt(value: string | bigint, field: string): bigint {
  if (typeof value === 'bigint') return value;
  if (!/^\d+$/.test(value)) {
    throw new RangeError(`${field} must be a decimal integer string`);
  }
  return BigInt(value);
}

/**
 * Saves one expense to Dexie without any network call. The method charge uses the
 * latest cached published rate profile effective on or before `entryDate`, with the
 * same half-up basis-point rounding as `@clt/calc` and the server RPC.
 */
export async function saveExpenseOffline(
  input: SaveExpenseOfflineInput,
  database: CosmoDatabase = db,
): Promise<LocalExpenseEntry> {
  const profiles = await database.rateProfiles.toArray();
  const applicable = profiles
    .filter(
      (profile) => profile.status === 'published' && profile.effective_from <= input.entryDate,
    )
    .sort(
      (left, right) =>
        right.effective_from.localeCompare(left.effective_from) || right.version - left.version,
    );
  const profile = applicable[0];
  if (!profile) {
    throw new Error('no_rate_profile_for_date');
  }

  const methodRate = profile.method_rates?.[input.methodId];
  const chargeMode = methodRate?.charge_mode ?? 'percent';
  const chargeBp = chargeMode === 'fixed' ? 0 : (methodRate?.fee_bp ?? 0);
  const amountPoisha = toBigInt(input.amountPoisha, 'amountPoisha');
  const vatPoisha = input.vatPoisha === undefined ? 0n : toBigInt(input.vatPoisha, 'vatPoisha');
  // CLT-D-062: a fixed method charge is an exact poisha amount; a percent charge
  // keeps the half-up basis-point calculation.
  const charged =
    chargeMode === 'fixed'
      ? (() => {
          const fixed = toBigInt(methodRate?.charge_poisha ?? '0', 'charge_poisha');
          return { chargePoisha: fixed, totalOutflowPoisha: amountPoisha + fixed };
        })()
      : computeExpenseCharge(amountPoisha, chargeBp);
  const { chargePoisha, totalOutflowPoisha } = charged;

  const id = input.id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  const txnRef =
    input.txnRef && input.txnRef.trim() !== '' ? input.txnRef.trim().toUpperCase() : null;

  const row: LocalExpenseEntry = {
    id,
    center_id: input.centerId ?? session.user?.centerId ?? undefined,
    local_id: `#EXP-${id.substring(0, 6).toUpperCase()}`,
    expense_number: undefined,
    expense_head_id: input.expenseHeadId,
    entry_date: input.entryDate,
    amount_poisha: amountPoisha.toString(),
    vat_poisha: vatPoisha.toString(),
    method_id: input.methodId,
    rate_profile_id: profile.id,
    charge_bp: chargeBp,
    charge_poisha: chargePoisha.toString(),
    total_outflow_poisha: totalOutflowPoisha.toString(),
    remark: input.remark.trim(),
    txn_ref: txnRef,
    status: 'active',
    created_by: input.createdBy ?? session.user?.id ?? undefined,
    created_at: now,
    updated_at: now,
    sync_status: 'pending',
    sync_error: null,
  };

  await database.expenseEntries.put(row);
  return row;
}

function applyServerExpense(
  row: LocalExpenseEntry,
  expense: Record<string, unknown>,
): LocalExpenseEntry {
  const str = (key: string, fallback: string | undefined): string | undefined => {
    const value = expense[key];
    return value === undefined || value === null ? fallback : String(value);
  };
  const nullableStr = (key: string, fallback: string | null | undefined): string | null => {
    const value = expense[key];
    if (value === null) return null;
    return value === undefined ? (fallback ?? null) : String(value);
  };
  const status = expense.status;
  return {
    ...row,
    id: str('id', row.id) ?? row.id,
    expense_number: str('expenseNumber', row.expense_number),
    expense_head_id: str('expenseHeadId', row.expense_head_id) ?? row.expense_head_id,
    entry_date: str('entryDate', row.entry_date) ?? row.entry_date,
    amount_poisha: str('amountPoisha', row.amount_poisha) ?? row.amount_poisha,
    vat_poisha: str('vatPoisha', row.vat_poisha) ?? row.vat_poisha,
    method_id: str('methodId', row.method_id) ?? row.method_id,
    rate_profile_id: str('rateProfileId', row.rate_profile_id),
    charge_bp:
      expense.chargeBp === undefined || expense.chargeBp === null
        ? row.charge_bp
        : Number(expense.chargeBp),
    charge_poisha: str('chargePoisha', row.charge_poisha) ?? row.charge_poisha,
    total_outflow_poisha:
      str('totalOutflowPoisha', row.total_outflow_poisha) ?? row.total_outflow_poisha,
    remark: str('remark', row.remark) ?? row.remark,
    txn_ref: nullableStr('txnRef', row.txn_ref),
    status:
      status === 'voided' || status === 'superseded' || status === 'active' ? status : row.status,
    void_requested_by: nullableStr('voidRequestedBy', row.void_requested_by),
    void_requested_at: nullableStr('voidRequestedAt', row.void_requested_at),
    void_request_reason: nullableStr('voidRequestReason', row.void_request_reason),
    voided_by: nullableStr('voidedBy', row.voided_by),
    voided_at: nullableStr('voidedAt', row.voided_at),
    void_reason: nullableStr('voidReason', row.void_reason),
    supersedes_id: nullableStr('supersedesId', row.supersedes_id),
    superseded_at: nullableStr('supersededAt', row.superseded_at),
    created_by: str('createdBy', row.created_by),
    created_at: str('createdAt', row.created_at) ?? row.created_at,
    updated_at: str('updatedAt', row.updated_at) ?? new Date().toISOString(),
    sync_status: 'synced',
    sync_error: null,
  };
}

/**
 * Pushes pending offline expenses to the server before the sync pull.
 *
 * - 2xx: row becomes `'synced'` with the authoritative server number and amounts.
 * - 400/403/404/409/422: permanent rejection; the row stays as `'rejected'` with
 *   `sync_error`.
 * - 401/408/429/5xx or network error: row stays `'pending'` for the next retry.
 */
export async function flushPendingExpenses(database: CosmoDatabase = db): Promise<number> {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
    const table = database?.expenseEntries;
    if (!table || typeof table.toArray !== 'function') return 0;

    const all = await table.toArray();
    const pending = all
      .filter((row) => row.sync_status === 'pending')
      .sort((left, right) => left.created_at.localeCompare(right.created_at));
    if (pending.length === 0) return 0;

    let synced = 0;
    for (const row of pending) {
      let response: Response;
      try {
        response = await authFetch('/api/v1/expenses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: row.id,
            expenseHeadId: row.expense_head_id,
            entryDate: row.entry_date,
            amountPoisha: row.amount_poisha,
            vatPoisha: row.vat_poisha,
            methodId: row.method_id,
            remark: row.remark,
            txnRef: row.txn_ref ?? null,
            ...(row.center_id ? { centerId: row.center_id } : {}),
          }),
        });
      } catch {
        // Network error: keep pending for the next cycle.
        continue;
      }

      if (response.ok) {
        let serverExpense: Record<string, unknown> | null = null;
        try {
          const body = (await response.json()) as { expense?: Record<string, unknown> | null };
          if (body?.expense && typeof body.expense === 'object') serverExpense = body.expense;
        } catch {
          serverExpense = null;
        }
        const updated = serverExpense
          ? applyServerExpense(row, serverExpense)
          : { ...row, sync_status: 'synced' as const, sync_error: null };
        await table.put(updated);
        synced += 1;
      } else if (
        response.status === 400 ||
        response.status === 403 ||
        response.status === 404 ||
        response.status === 409 ||
        response.status === 422
      ) {
        let message = `http_${response.status}`;
        try {
          const body = (await response.json()) as { error?: unknown };
          if (typeof body?.error === 'string' && body.error !== '') message = body.error;
        } catch {
          // Keep the HTTP fallback message.
        }
        await table.put({
          ...row,
          sync_status: 'rejected',
          sync_error: message,
          updated_at: new Date().toISOString(),
        });
      }
      // 401/408/429/5xx: leave the row pending for retry.
    }
    return synced;
  } catch {
    return 0;
  }
}
