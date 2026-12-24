import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { CachedRateProfile, LocalExpenseEntry } from './index';

const mockSessionUser: {
  id: string;
  email: string;
  role: 'staff' | 'admin' | 'owner' | 'super_admin';
  centerId: string | null;
} = {
  id: 'user-1',
  email: 'staff@test.local',
  role: 'staff',
  centerId: 'center-test',
};

vi.mock('$lib/auth/session.svelte', () => ({
  session: {
    get user() {
      return mockSessionUser;
    },
    ensureSession: vi.fn(async () => true),
  },
}));

vi.mock('$lib/auth/device', () => ({
  getOrGenerateDeviceId: () => 'device-test-1',
}));

vi.mock('$lib/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: 'test-token-1' } },
      })),
      refreshSession: vi.fn(async () => ({ data: { session: null } })),
    },
  },
}));

vi.mock('$lib/sync/runner.svelte', () => ({
  syncRunner: {
    stop: vi.fn(),
  },
}));

const mockAuthFetch = vi.fn();
vi.mock('$lib/api/client', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

const memoryLocalStorage = createMemoryStorage();
const memorySessionStorage = createMemoryStorage();
vi.stubGlobal('localStorage', memoryLocalStorage);
vi.stubGlobal('sessionStorage', memorySessionStorage);

const { getCenterDb } = await import('./index');
const { saveExpenseOffline, flushPendingExpenses } = await import('./expenses');
const { executeIncrementalPull } = await import('$lib/sync/pull');

const database = getCenterDb('center-test');

function sampleProfile(overrides: Partial<CachedRateProfile> = {}): CachedRateProfile {
  return {
    id: 'rp-1',
    version: 1,
    status: 'published',
    effective_from: '2026-01-01',
    vat_mode: 'manual',
    vat_bp: 0,
    commission_bp: 4200,
    commission_base: 'gross_minus_vat',
    charges_borne_by: 'business',
    method_rates: {
      'm-bkash': { fee_bp: 115, charges_borne_by: 'business' },
      'm-cash': { fee_bp: 0, charges_borne_by: 'business' },
    },
    ...overrides,
  };
}

async function clearDatabase(): Promise<void> {
  await Promise.all([
    database.entries.clear(),
    database.outbox.clear(),
    database.rejectedOps.clear(),
    database.rateProfiles.clear(),
    database.methods.clear(),
    database.payables.clear(),
    database.monthCloses.clear(),
    database.profiles.clear(),
    database.settlements.clear(),
    database.settlementPayments.clear(),
    database.statements.clear(),
    database.statementLines.clear(),
    database.meta.clear(),
    database.appSettings.clear(),
    database.localStudents.clear(),
    database.feeHeads.clear(),
    database.feeHeadRates.clear(),
    database.feeDues.clear(),
    database.messageTemplates.clear(),
    database.communicationLogs.clear(),
    database.expenseHeads.clear(),
    database.expenseEntries.clear(),
  ]);
}

beforeEach(async () => {
  vi.clearAllMocks();
  memoryLocalStorage.clear();
  memorySessionStorage.clear();
  vi.stubGlobal('navigator', { onLine: true });
  await clearDatabase();
  await database.rateProfiles.put(sampleProfile());
});

describe('offline expense persistence (Plan 026 v5)', () => {
  it('calculates half-up charge locally and saves with pending status', async () => {
    const row = await saveExpenseOffline(
      {
        id: 'exp-local-1',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '100000',
        methodId: 'm-bkash',
        remark: '  December rent  ',
        txnRef: 'abc-1',
      },
      database,
    );

    expect(row.sync_status).toBe('pending');
    expect(row.local_id).toBe('#EXP-EXP-LO');
    expect(row.expense_number).toBeUndefined();
    expect(row.rate_profile_id).toBe('rp-1');
    expect(row.charge_bp).toBe(115);
    expect(row.charge_poisha).toBe('1150');
    expect(row.total_outflow_poisha).toBe('101150');
    expect(row.amount_poisha).toBe('100000');
    expect(row.vat_poisha).toBe('0');
    expect(row.remark).toBe('December rent');
    expect(row.txn_ref).toBe('ABC-1');
    expect(row.created_by).toBe('user-1');
    expect(row.center_id).toBe('center-test');

    const stored = await database.expenseEntries.get('exp-local-1');
    expect(stored).toMatchObject({ sync_status: 'pending', charge_poisha: '1150' });

    // Half-up rounding on a small amount: 1000 * 115 bp = 12 poisha.
    const small = await saveExpenseOffline(
      {
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-11',
        amountPoisha: '1000',
        methodId: 'm-bkash',
        remark: 'Small item',
      },
      database,
    );
    expect(small.charge_poisha).toBe('12');
    expect(small.total_outflow_poisha).toBe('1012');

    // Cash uses 0 bp.
    const cash = await saveExpenseOffline(
      {
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-11',
        amountPoisha: '5000',
        methodId: 'm-cash',
        remark: 'Cash item',
      },
      database,
    );
    expect(cash.charge_poisha).toBe('0');
    expect(cash.total_outflow_poisha).toBe('5000');
  });

  it('computes a fixed BDT method charge directly when charge_mode is fixed', async () => {
    await database.rateProfiles.put(
      sampleProfile({
        id: 'rp-fixed',
        version: 2,
        effective_from: '2026-12-01',
        method_rates: {
          'm-bkash': {
            fee_bp: 0,
            charge_mode: 'fixed',
            charge_poisha: '2500',
            charges_borne_by: 'business',
          },
          'm-cash': {
            fee_bp: 0,
            charge_mode: 'percent',
            charge_poisha: '0',
            charges_borne_by: 'business',
          },
        },
      }),
    );

    const row = await saveExpenseOffline(
      {
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '100000',
        methodId: 'm-bkash',
        remark: 'Fixed charge item',
      },
      database,
    );

    expect(row.charge_bp).toBe(0);
    expect(row.charge_poisha).toBe('2500');
    expect(row.total_outflow_poisha).toBe('102500');
    expect(row.rate_profile_id).toBe('rp-fixed');
  });

  it('uses the latest published profile effective on or before the entry date', async () => {
    await database.rateProfiles.put(
      sampleProfile({
        id: 'rp-2',
        version: 2,
        effective_from: '2026-12-01',
        method_rates: { 'm-bkash': { fee_bp: 150, charges_borne_by: 'business' } },
      }),
    );
    await database.rateProfiles.put(
      sampleProfile({
        id: 'rp-draft',
        version: 3,
        status: 'draft',
        effective_from: '2026-11-01',
        method_rates: { 'm-bkash': { fee_bp: 999, charges_borne_by: 'business' } },
      }),
    );

    const december = await saveExpenseOffline(
      {
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-05',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Dec',
      },
      database,
    );
    expect(december.rate_profile_id).toBe('rp-2');
    expect(december.charge_poisha).toBe('150');

    const november = await saveExpenseOffline(
      {
        expenseHeadId: 'head-rent',
        entryDate: '2026-11-05',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Nov',
      },
      database,
    );
    expect(november.rate_profile_id).toBe('rp-1');
    expect(november.charge_poisha).toBe('115');
  });

  it('throws when no published profile is effective on or before the entry date', async () => {
    await database.rateProfiles.clear();
    await expect(
      saveExpenseOffline(
        {
          expenseHeadId: 'head-rent',
          entryDate: '2026-12-05',
          amountPoisha: '10000',
          methodId: 'm-bkash',
          remark: 'No profile',
        },
        database,
      ),
    ).rejects.toThrow('no_rate_profile_for_date');
  });

  it('survives a pull refresh and lets a server row win when the id matches', async () => {
    await database.settlementPayments.put({
      id: 'stale-pay',
      settlement_id: 'set-old',
      amount_poisha: '1',
      paid_on: '2026-01-01',
    });
    const kept = await saveExpenseOffline(
      {
        id: 'local-kept',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '100000',
        methodId: 'm-bkash',
        remark: 'Local kept',
      },
      database,
    );
    await saveExpenseOffline(
      {
        id: 'shared-id',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '100000',
        methodId: 'm-bkash',
        remark: 'Local superseded',
      },
      database,
    );

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          entries: [],
          hasMore: false,
          nextCursor: '12',
          settings: {
            net_label: 'Net',
            reconcile_tolerance_poisha: 100,
            fee_upcoming_notice_day: 20,
            fee_last_payment_day: 10,
            fiscal_year_mode: 'bd_fiscal',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          settlementPayments: [
            {
              id: 'sp-1',
              settlement_id: 'set-1',
              amount_poisha: '9007199254740993',
              paid_on: '2026-10-15',
              reference: 'BANK-1',
              is_reversal: false,
              reverses_payment_id: null,
              receipt_storage_path: null,
              note: 'Paid in full',
              recorded_by: 'user-1',
              created_at: '2026-10-15T00:00:00.000Z',
            },
          ],
          expenseHeads: [
            {
              id: 'head-rent',
              center_id: 'center-test',
              code: 'rent',
              name: 'Rent Updated',
              sort_order: 10,
              active: true,
            },
            {
              id: 'head-wasa',
              center_id: 'center-test',
              code: 'wasa',
              name: 'WASA Bill',
              sort_order: 30,
              active: true,
            },
          ],
          expenseEntries: [
            {
              id: 'server-only',
              center_id: 'center-test',
              expense_number: '5',
              expense_head_id: 'head-rent',
              entry_date: '2026-12-01',
              amount_poisha: '200000',
              vat_poisha: '0',
              method_id: 'm-bkash',
              rate_profile_id: 'rp-1',
              charge_bp: 115,
              charge_poisha: '2300',
              total_outflow_poisha: '202300',
              remark: 'Server rent',
              txn_ref: 'TXN-5',
              status: 'active',
              created_by: 'user-1',
              created_at: '2026-12-01T00:00:00.000Z',
              updated_at: '2026-12-01T00:00:00.000Z',
            },
            {
              id: 'shared-id',
              center_id: 'center-test',
              expense_number: '6',
              expense_head_id: 'head-rent',
              entry_date: '2026-12-10',
              amount_poisha: '999999',
              vat_poisha: '0',
              method_id: 'm-bkash',
              rate_profile_id: 'rp-1',
              charge_bp: 115,
              charge_poisha: '11500',
              total_outflow_poisha: '1011499',
              remark: 'Server corrected',
              txn_ref: null,
              status: 'active',
              created_by: 'user-1',
              created_at: '2026-12-10T00:00:00.000Z',
              updated_at: '2026-12-10T00:00:00.000Z',
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeIncrementalPull();

    const localKept = await database.expenseEntries.get(kept.id);
    expect(localKept).toMatchObject({
      id: 'local-kept',
      sync_status: 'pending',
      amount_poisha: '100000',
      charge_poisha: '1150',
    });

    const serverOnly = await database.expenseEntries.get('server-only');
    expect(serverOnly).toMatchObject({
      expense_number: '5',
      amount_poisha: '200000',
      charge_poisha: '2300',
      total_outflow_poisha: '202300',
      sync_status: 'synced',
      sync_error: null,
    });

    const shared = await database.expenseEntries.get('shared-id');
    expect(shared).toMatchObject({
      expense_number: '6',
      amount_poisha: '999999',
      remark: 'Server corrected',
      sync_status: 'synced',
    });

    expect((await database.expenseEntries.toArray()).map((row) => row.id).sort()).toEqual([
      'local-kept',
      'server-only',
      'shared-id',
    ]);
    const heads = await database.expenseHeads.toArray();
    expect(heads.map((head) => head.name).sort()).toEqual(['Rent Updated', 'WASA Bill']);
    expect((await database.appSettings.get('true'))?.fiscal_year_mode).toBe('bd_fiscal');

    const payments = await database.settlementPayments.toArray();
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      id: 'sp-1',
      settlement_id: 'set-1',
      amount_poisha: '9007199254740993',
      paid_on: '2026-10-15',
      reference: 'BANK-1',
      is_reversal: false,
      note: 'Paid in full',
    });
    expect(typeof payments[0]?.amount_poisha).toBe('string');
  });

  it('flushes pending rows oldest first and stores authoritative server fields on 201', async () => {
    const older = await saveExpenseOffline(
      {
        id: 'exp-older',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '100000',
        methodId: 'm-bkash',
        remark: 'Older',
      },
      database,
    );
    const newer = await saveExpenseOffline(
      {
        id: 'exp-newer',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-11',
        amountPoisha: '1000',
        methodId: 'm-bkash',
        remark: 'Newer',
      },
      database,
    );
    await database.expenseEntries.put({
      ...older,
      created_at: '2026-12-10T08:00:00.000Z',
    });
    await database.expenseEntries.put({
      ...newer,
      created_at: '2026-12-10T09:00:00.000Z',
    });

    mockAuthFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            duplicate: false,
            expense: {
              id: 'exp-older',
              expenseNumber: '7',
              chargeBp: 115,
              chargePoisha: '1200',
              totalOutflowPoisha: '101200',
              rateProfileId: 'rp-server',
              status: 'active',
            },
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            duplicate: false,
            expense: {
              id: 'exp-newer',
              expenseNumber: '8',
              chargeBp: 115,
              chargePoisha: '12',
              totalOutflowPoisha: '1012',
              rateProfileId: 'rp-server',
              status: 'active',
            },
          }),
          { status: 201 },
        ),
      );

    const synced = await flushPendingExpenses(database);
    expect(synced).toBe(2);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);

    const firstCall = mockAuthFetch.mock.calls[0] as [string, RequestInit];
    expect(firstCall[0]).toBe('/api/v1/expenses');
    expect(firstCall[1].method).toBe('POST');
    const firstBody = JSON.parse(String(firstCall[1].body)) as Record<string, unknown>;
    expect(firstBody).toMatchObject({
      id: 'exp-older',
      expenseHeadId: 'head-rent',
      entryDate: '2026-12-10',
      amountPoisha: '100000',
      vatPoisha: '0',
      methodId: 'm-bkash',
      remark: 'Older',
      centerId: 'center-test',
    });

    const secondBody = JSON.parse(
      String((mockAuthFetch.mock.calls[1] as [string, RequestInit])[1].body),
    ) as Record<string, unknown>;
    expect(secondBody.id).toBe('exp-newer');

    expect(await database.expenseEntries.get('exp-older')).toMatchObject({
      sync_status: 'synced',
      expense_number: '7',
      charge_poisha: '1200',
      total_outflow_poisha: '101200',
      rate_profile_id: 'rp-server',
    });
    expect(await database.expenseEntries.get('exp-newer')).toMatchObject({
      sync_status: 'synced',
      expense_number: '8',
      charge_poisha: '12',
      total_outflow_poisha: '1012',
    });
  });

  it('keeps rows pending on 401/408/429/5xx and network errors', async () => {
    const row = await saveExpenseOffline(
      {
        id: 'exp-retry',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Retry me',
      },
      database,
    );

    for (const status of [401, 408, 429, 503]) {
      mockAuthFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'temporary' }), { status }),
      );
      expect(await flushPendingExpenses(database)).toBe(0);
      expect(await database.expenseEntries.get(row.id)).toMatchObject({
        sync_status: 'pending',
        sync_error: null,
      });
    }

    mockAuthFetch.mockRejectedValueOnce(new Error('network_down'));
    expect(await flushPendingExpenses(database)).toBe(0);
    expect((await database.expenseEntries.get(row.id))?.sync_status).toBe('pending');
  });

  it('marks 409/422 permanent rejections with sync_error and never deletes the rows', async () => {
    const closed = await saveExpenseOffline(
      {
        id: 'exp-closed',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Closed month',
      },
      database,
    );
    const invalid = await saveExpenseOffline(
      {
        id: 'exp-invalid',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-11',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Invalid head',
      },
      database,
    );
    await database.expenseEntries.put({
      ...closed,
      created_at: '2026-12-10T08:00:00.000Z',
    });
    await database.expenseEntries.put({
      ...invalid,
      created_at: '2026-12-10T09:00:00.000Z',
    });

    mockAuthFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '409 month_closed' }), { status: 409 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '422 invalid_expense_head' }), { status: 422 }),
      );

    expect(await flushPendingExpenses(database)).toBe(0);
    const storedClosed = await database.expenseEntries.get('exp-closed');
    expect(storedClosed?.sync_status).toBe('rejected');
    expect(storedClosed?.sync_error).toContain('month_closed');
    const storedInvalid = await database.expenseEntries.get('exp-invalid');
    expect(storedInvalid?.sync_status).toBe('rejected');
    expect(storedInvalid?.sync_error).toContain('invalid_expense_head');
    expect((await database.expenseEntries.toArray()).map((row) => row.id).sort()).toEqual([
      'exp-closed',
      'exp-invalid',
    ]);
  });

  it('does nothing while offline', async () => {
    await saveExpenseOffline(
      {
        id: 'exp-offline',
        expenseHeadId: 'head-rent',
        entryDate: '2026-12-10',
        amountPoisha: '10000',
        methodId: 'm-bkash',
        remark: 'Offline',
      },
      database,
    );
    vi.stubGlobal('navigator', { onLine: false });

    expect(await flushPendingExpenses(database)).toBe(0);
    expect(mockAuthFetch).not.toHaveBeenCalled();
    const stored: LocalExpenseEntry | undefined = await database.expenseEntries.get('exp-offline');
    expect(stored?.sync_status).toBe('pending');
  });
});
