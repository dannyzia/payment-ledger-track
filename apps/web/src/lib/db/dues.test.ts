import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { CachedFeeDue, LocalEntry, LocalStudent } from './index';

const mockSessionUser = {
  id: 'user-1',
  email: 'owner@test.local',
  role: 'owner' as const,
  centerId: 'center-1',
  centerName: 'Demo Center',
};

vi.mock('$lib/auth/session.svelte', () => ({
  session: {
    get user() {
      return mockSessionUser;
    },
    isOnline: true,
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
  syncRunner: { stop: vi.fn() },
}));

const { db } = await import('./index');
const {
  loadMonthDues,
  storeMonthDuesFromApi,
  storeTemplatesFromApi,
  addLocalCommunicationLog,
  recordOptimisticCommunicationLog,
  markCommunicationLogSynced,
  flushPendingCommunicationLogs,
  loadCachedSettings,
  normalizePeriodMonth,
  loadOpenDues,
  OPEN_DUES_DISPLAY_CAP,
} = await import('./dues');
const { executeIncrementalPull } = await import('$lib/sync/pull');
const { messages } = await import('$lib/i18n/messages');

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

vi.stubGlobal('localStorage', createMemoryStorage());
vi.stubGlobal('sessionStorage', createMemoryStorage());

const STUDENT_ID = '44444444-4444-4444-8444-444444444444';
const HEAD_ID = '55555555-5555-4555-8555-555555555555';
const DUE_ID = '66666666-6666-4666-8666-666666666666';

function sampleStudent(): LocalStudent {
  return {
    id: STUDENT_ID,
    roll_no: 'DP-S001',
    name: 'Ayesha Rahman',
    guardian_name: 'Kamal Rahman',
    guardian_phone_1: '01711000001',
    guardian_whatsapp: '01711000001',
    guardian_email: 'kamal@example.test',
    enrolled_on: '2026-12-01',
    status: 'active',
    sync_status: 'synced',
    created_at: '2026-12-01T00:00:00.000Z',
  };
}

function sampleDue(overrides: Partial<CachedFeeDue> = {}): CachedFeeDue {
  return {
    id: DUE_ID,
    center_id: 'center-1',
    student_id: STUDENT_ID,
    fee_head_id: HEAD_ID,
    period_month: '2026-12-01',
    amount_poisha: '200000',
    due_date: '2026-12-01',
    last_payment_date: '2026-12-10',
    upcoming_from: '2026-11-20',
    is_one_time_half_month: false,
    status: 'pending',
    paid_entry_id: null,
    paid_at: null,
    created_by: 'user-1',
    created_at: '2026-11-20T00:00:00.000Z',
    updated_at: '2026-11-20T00:00:00.000Z',
    ...overrides,
  };
}

function sampleEntry(overrides: Partial<LocalEntry> = {}): LocalEntry {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    local_id: '#LOCAL-777777',
    entry_date: '2026-12-05',
    customer_name: 'Ayesha Rahman',
    sub_qty: 1,
    method_id: 'b0000000-0000-0000-0000-000000000001',
    gross_poisha: '200000',
    vat_poisha: '0',
    commission_poisha: '84000',
    charge_poisha: '2300',
    business_charge_poisha: '2300',
    customer_charge_poisha: '0',
    net_poisha: '113700',
    status: 'active',
    sync_status: 'pending',
    created_by: 'user-1',
    created_at: '2026-12-05T08:00:00.000Z',
    stale_rates: false,
    rate_profile_id: 'a0000000-0000-0000-0000-000000000001',
    student_id: STUDENT_ID,
    fee_head_id: HEAD_ID,
    period_month: '2026-12-01',
    ...overrides,
  };
}

beforeEach(async () => {
  await Promise.all([
    db.feeDues.clear(),
    db.messageTemplates.clear(),
    db.communicationLogs.clear(),
    db.localStudents.clear(),
    db.feeHeads.clear(),
    db.entries.clear(),
    db.meta.clear(),
    db.appSettings.clear(),
    db.rateProfiles.clear(),
    db.methods.clear(),
    db.payables.clear(),
    db.monthCloses.clear(),
    db.profiles.clear(),
    db.settlements.clear(),
    db.statements.clear(),
    db.rejectedOps.clear(),
  ]);
  await db.feeHeads.put({
    id: HEAD_ID,
    code: 'TUITION_1',
    name: 'Tuition 1',
    kind: 'tuition',
    active: true,
    sort_order: 1,
  });
  await db.localStudents.put(sampleStudent());
});

describe('Dexie v4 dues cache schema', () => {
  it('registers feeDues, messageTemplates and communicationLogs with safe indexes only', () => {
    const names = db.tables.map((table) => table.name);
    expect(names).toEqual(
      expect.arrayContaining(['feeDues', 'messageTemplates', 'communicationLogs']),
    );

    const dueIndexes = db.feeDues.schema.indexes.map((index) => index.name);
    expect(dueIndexes).toEqual(
      expect.arrayContaining(['period_month', 'student_id', 'status', 'due_date', 'paid_entry_id']),
    );
    expect(dueIndexes).not.toContain('amount_poisha');
    expect(dueIndexes).not.toContain('is_one_time_half_month');

    const templateIndexes = db.messageTemplates.schema.indexes.map((index) => index.name);
    expect(templateIndexes).toEqual(expect.arrayContaining(['channel', 'language']));

    const logIndexes = db.communicationLogs.schema.indexes.map((index) => index.name);
    expect(logIndexes).toEqual(expect.arrayContaining(['due_id', 'student_id', 'sent_at']));
  });

  it('normalises period month values to YYYY-MM', () => {
    expect(normalizePeriodMonth('2026-12-01')).toBe('2026-12');
    expect(normalizePeriodMonth('2026-12-16')).toBe('2026-12');
    expect(normalizePeriodMonth('2026-13-01')).toBeNull();
    expect(normalizePeriodMonth(null)).toBeNull();
  });
});

describe('sync pull hydration for Plan 025 tables', () => {
  it('hydrates feeDues, templates, logs and settings days, then replaces stale rows', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            hasMore: false,
            nextCursor: '0',
            settings: {
              net_label: 'Net',
              reconcile_tolerance_poisha: 100,
              fee_upcoming_notice_day: 22,
              fee_last_payment_day: 12,
              updated_at: '2026-12-01T00:00:00.000Z',
            },
            feeDues: [
              {
                id: DUE_ID,
                center_id: 'center-1',
                student_id: STUDENT_ID,
                fee_head_id: HEAD_ID,
                period_month: '2026-12-01',
                amount_poisha: 200000,
                due_date: '2026-12-01',
                last_payment_date: '2026-12-10',
                upcoming_from: '2026-11-20',
                is_one_time_half_month: false,
                status: 'pending',
              },
            ],
            messageTemplates: [
              {
                id: 'tmpl-1',
                center_id: 'center-1',
                channel: 'sms',
                language: 'en',
                subject: null,
                body: 'Hello {guardian}',
              },
            ],
            communicationLogs: [
              {
                id: 'log-1',
                center_id: 'center-1',
                student_id: STUDENT_ID,
                due_id: DUE_ID,
                channel: 'sms',
                language: 'en',
                recipient: '01711000001',
                sent_at: '2026-12-03T10:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            hasMore: false,
            nextCursor: '0',
            settings: {
              net_label: 'Net',
              reconcile_tolerance_poisha: 100,
              fee_upcoming_notice_day: 25,
              fee_last_payment_day: 15,
            },
            feeDues: [],
            messageTemplates: [],
            communicationLogs: [],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    await executeIncrementalPull();

    const dues = await db.feeDues.toArray();
    expect(dues).toHaveLength(1);
    expect(dues[0]).toMatchObject({
      id: DUE_ID,
      amount_poisha: '200000',
      period_month: '2026-12-01',
      status: 'pending',
    });
    expect(typeof dues[0].amount_poisha).toBe('string');

    expect((await db.messageTemplates.toArray()).map((row) => row.id)).toEqual(['tmpl-1']);
    expect((await db.communicationLogs.toArray()).map((row) => row.id)).toEqual(['log-1']);
    const settings = await loadCachedSettings();
    expect(settings).toMatchObject({
      fee_upcoming_notice_day: 22,
      fee_last_payment_day: 12,
    });

    await executeIncrementalPull();

    expect(await db.feeDues.count()).toBe(0);
    expect(await db.messageTemplates.count()).toBe(0);
    expect(await db.communicationLogs.count()).toBe(0);
    const updated = await loadCachedSettings();
    expect(updated).toMatchObject({
      fee_upcoming_notice_day: 25,
      fee_last_payment_day: 15,
    });
  });
});

describe('durable communication attempts (CLT-T-123)', () => {
  it('keeps a pending attempt across pull hydration and marks server rows synced', async () => {
    await recordOptimisticCommunicationLog({
      id: 'log-pending-1',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'call',
      language: null,
      recipient: '01711000001',
      sent_at: '2026-12-05T10:00:00.000Z',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          entries: [],
          hasMore: false,
          nextCursor: '0',
          feeDues: [],
          messageTemplates: [],
          communicationLogs: [
            {
              id: 'log-server-1',
              center_id: 'center-1',
              student_id: STUDENT_ID,
              due_id: DUE_ID,
              channel: 'sms',
              language: 'en',
              recipient: '01711000001',
              sent_at: '2026-12-04T10:00:00.000Z',
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeIncrementalPull();

    const logs = await db.communicationLogs.toArray();
    const byId = new Map(logs.map((row) => [row.id, row]));
    expect(byId.get('log-pending-1')?.sync_status).toBe('pending');
    expect(byId.get('log-server-1')?.sync_status).toBe('synced');
  });

  it('flushes pending logs online and keeps retryable 503 rows pending', async () => {
    await recordOptimisticCommunicationLog({
      id: 'log-pending-ok',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'sms',
      language: 'en',
      recipient: '01711000001',
      sent_at: '2026-12-06T10:00:00.000Z',
    });
    await recordOptimisticCommunicationLog({
      id: 'log-pending-503',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'call',
      language: null,
      recipient: '01711000001',
      sent_at: '2026-12-06T11:00:00.000Z',
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { channel?: string };
      if (payload.channel === 'sms') {
        return new Response(
          JSON.stringify({
            log: {
              id: 'server-log-ok',
              center_id: 'center-1',
              student_id: STUDENT_ID,
              due_id: DUE_ID,
              channel: 'sms',
              language: 'en',
              recipient: '01711000001',
              sent_at: '2026-12-06T10:00:00.000Z',
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ error: 'temporary' }), { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const synced = await flushPendingCommunicationLogs('center-1');

    expect(synced).toBe(1);
    const logs = await db.communicationLogs.toArray();
    const byId = new Map(logs.map((row) => [row.id, row]));
    expect(byId.has('log-pending-ok')).toBe(false);
    expect(byId.get('server-log-ok')?.sync_status).toBe('synced');
    expect(byId.get('log-pending-503')?.sync_status).toBe('pending');
  });

  it('keeps pending logs on network failure and drops permanent 422 refusals', async () => {
    await recordOptimisticCommunicationLog({
      id: 'log-net-fail',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'call',
      language: null,
      recipient: '01711000001',
      sent_at: '2026-12-07T10:00:00.000Z',
    });
    await recordOptimisticCommunicationLog({
      id: 'log-rejected',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'sms',
      language: 'en',
      recipient: '01711000001',
      sent_at: '2026-12-07T11:00:00.000Z',
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { channel?: string };
      if (payload.channel === 'call') {
        throw new Error('network_error');
      }
      return new Response(JSON.stringify({ error: 'invalid_payload' }), { status: 422 });
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await flushPendingCommunicationLogs()).toBe(0);

    const logs = await db.communicationLogs.toArray();
    const byId = new Map(logs.map((row) => [row.id, row]));
    expect(byId.get('log-net-fail')?.sync_status).toBe('pending');
    expect(byId.has('log-rejected')).toBe(false);
  });

  it('marks a local row synced in place when no server row is returned', async () => {
    await recordOptimisticCommunicationLog({
      id: 'log-in-place',
      center_id: 'center-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'email',
      language: 'en',
      recipient: 'kamal@example.test',
      sent_at: '2026-12-08T10:00:00.000Z',
    });
    await markCommunicationLogSynced('log-in-place');
    const row = await db.communicationLogs.get('log-in-place');
    expect(row?.sync_status).toBe('synced');
  });
});

describe('offline-first dues assembly', () => {
  it('turns a pending due Green Done when a local active fee entry pays it', async () => {
    await db.feeDues.put(sampleDue());
    const entry = sampleEntry();
    await db.entries.put(entry);

    const rows = await loadMonthDues('2026-12', '2026-12-16');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: DUE_ID,
      status: 'paid',
      displayState: 'done',
      paidEntryId: entry.id,
      localPayment: true,
      amountPoisha: '200000',
    });
    expect(rows[0].student?.name).toBe('Ayesha Rahman');
    expect(rows[0].feeHead?.name).toBe('Tuition 1');
  });

  it('ignores voided entries and keeps the server state', async () => {
    await db.feeDues.put(sampleDue());
    await db.entries.put(sampleEntry({ status: 'voided' }));

    const rows = await loadMonthDues('2026-12', '2026-12-16');

    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].displayState).toBe('overdue');
    expect(rows[0].paidEntryId).toBeNull();
    expect(rows[0].localPayment).toBe(false);
  });

  it('adds a Done row for an active fee entry whose due was not generated yet', async () => {
    const entry = sampleEntry();
    await db.entries.put(entry);

    const rows = await loadMonthDues('2026-12', '2026-12-05');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: `local:${entry.id}`,
      status: 'paid',
      displayState: 'done',
      paidEntryId: entry.id,
      localPayment: true,
    });
  });

  it('stores API month dues and latest attempts, and loads them with the badge data', async () => {
    await db.feeDues.put(sampleDue({ id: 'stale-due', student_id: 'other' }));
    await storeMonthDuesFromApi(
      [
        {
          id: DUE_ID,
          center_id: 'center-1',
          student_id: STUDENT_ID,
          fee_head_id: HEAD_ID,
          period_month: '2026-12-01',
          amountPoisha: '200000',
          due_date: '2026-12-01',
          last_payment_date: '2026-12-10',
          upcoming_from: '2026-11-20',
          is_one_time_half_month: false,
          status: 'pending',
          latestCommunication: {
            id: 'log-2',
            channel: 'whatsapp',
            language: 'bn',
            recipient: '01711000001',
            sent_at: '2026-12-04T09:00:00.000Z',
          },
        },
      ],
      '2026-12',
    );

    expect((await db.feeDues.toArray()).map((row) => row.id)).toEqual([DUE_ID]);
    const logs = await db.communicationLogs.toArray();
    expect(logs[0]).toMatchObject({
      id: 'log-2',
      due_id: DUE_ID,
      channel: 'whatsapp',
      language: 'bn',
    });

    const rows = await loadMonthDues('2026-12', '2026-12-16');
    expect(rows[0].latestCommunication).toMatchObject({
      id: 'log-2',
      channel: 'whatsapp',
    });
  });

  it('optimistically records a communication attempt for the latest badge', async () => {
    await addLocalCommunicationLog({
      id: 'log-local-1',
      student_id: STUDENT_ID,
      due_id: DUE_ID,
      channel: 'call',
      language: null,
      recipient: '01711000001',
      sent_at: '2026-12-06T10:00:00.000Z',
    });
    await db.feeDues.put(sampleDue());

    const rows = await loadMonthDues('2026-12', '2026-12-16');
    expect(rows[0].latestCommunication).toMatchObject({
      id: 'log-local-1',
      channel: 'call',
    });
  });

  it('replaces cached templates when a new list is stored', async () => {
    await storeTemplatesFromApi([
      {
        id: 't1',
        channel: 'sms',
        language: 'en',
        subject: null,
        body: 'One {student}',
      },
    ]);
    await storeTemplatesFromApi([
      {
        id: 't2',
        channel: 'email',
        language: 'bn',
        subject: 'Fee',
        body: 'Bangla body',
      },
    ]);
    const rows = await db.messageTemplates.toArray();
    expect(rows.map((row) => row.id)).toEqual(['t2']);
  });
});

describe('loadOpenDues (owner dashboard Pending Dues, §5.4)', () => {
  const TODAY = '2026-12-16';

  it('keeps only pending rows in overdue/pending/upcoming and drops paid, waived and scheduled', async () => {
    await db.feeDues.bulkPut([
      // overdue: due 1 Dec, last payment 10 Dec, today 16 Dec
      sampleDue({ id: 'due-overdue', period_month: '2026-12-01', due_date: '2026-12-01' }),
      // pending: today between due date and last payment date
      sampleDue({
        id: 'due-pending',
        period_month: '2026-11-01',
        due_date: '2026-12-14',
        last_payment_date: '2026-12-20',
        upcoming_from: '2026-11-20',
      }),
      // upcoming: today >= upcoming_from and before due_date
      sampleDue({
        id: 'due-upcoming',
        period_month: '2027-01-01',
        due_date: '2027-01-01',
        last_payment_date: '2027-01-10',
        upcoming_from: '2026-12-15',
      }),
      // scheduled: upcoming_from in the future
      sampleDue({
        id: 'due-scheduled',
        period_month: '2027-01-01',
        due_date: '2027-02-01',
        last_payment_date: '2027-02-10',
        upcoming_from: '2027-01-20',
      }),
      sampleDue({ id: 'due-paid', status: 'paid' }),
      sampleDue({ id: 'due-waived', status: 'waived' }),
    ]);
    const rows = await loadOpenDues(TODAY);
    expect(rows.map((row) => [row.id, row.displayState])).toEqual([
      ['due-overdue', 'overdue'],
      ['due-pending', 'pending'],
      ['due-upcoming', 'upcoming'],
    ]);
    expect(rows.every((row) => row.status === 'pending')).toBe(true);
    expect(rows[0].student?.name).toBe('Ayesha Rahman');
    expect(rows[0].feeHead?.name).toBe('Tuition 1');
  });

  it('hides a due instantly when this device holds an active fee entry for it', async () => {
    await db.feeDues.put(sampleDue({ id: 'due-merged' }));
    await db.entries.put(sampleEntry({ status: 'active', sync_status: 'pending' }));
    expect(await loadOpenDues(TODAY)).toEqual([]);

    // A voided entry does not hide the due.
    await db.entries.clear();
    await db.entries.put(sampleEntry({ status: 'voided' }));
    const rows = await loadOpenDues(TODAY);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('due-merged');
  });

  it('sorts overdue → pending → upcoming, then by due date and student name', async () => {
    await db.localStudents.put({
      ...sampleStudent(),
      id: 'student-2',
      name: 'Zara Karim',
      roll_no: 'DP-S002',
    });
    await db.feeDues.bulkPut([
      sampleDue({
        id: 'up-1',
        period_month: '2027-01-01',
        due_date: '2027-01-01',
        last_payment_date: '2027-01-10',
        upcoming_from: '2026-12-15',
      }),
      sampleDue({
        id: 'pend-1',
        period_month: '2026-11-01',
        due_date: '2026-12-14',
        last_payment_date: '2026-12-20',
        upcoming_from: '2026-11-20',
      }),
      sampleDue({
        id: 'over-b',
        student_id: 'student-2',
        period_month: '2026-10-01',
        due_date: '2026-12-01',
      }),
      sampleDue({ id: 'over-a', period_month: '2026-09-01', due_date: '2026-12-01' }),
    ]);
    const rows = await loadOpenDues(TODAY);
    // Two overdue rows share due_date 2026-12-01, so Ayesha Rahman sorts before Zara Karim.
    expect(rows.map((row) => row.id)).toEqual(['over-a', 'over-b', 'pend-1', 'up-1']);
  });

  it('returns all matching rows sorted so the UI can cap the display at 8', async () => {
    const dues: CachedFeeDue[] = [];
    for (let i = 0; i < 10; i += 1) {
      dues.push(
        sampleDue({
          id: `due-${String(i).padStart(2, '0')}`,
          period_month: '2026-12-01',
          due_date: `2026-12-${String(i + 1).padStart(2, '0')}`,
        }),
      );
    }
    await db.feeDues.bulkPut(dues);
    const rows = await loadOpenDues(TODAY);
    expect(rows).toHaveLength(10);
    expect(rows.slice(0, OPEN_DUES_DISPLAY_CAP)).toHaveLength(8);
    expect(OPEN_DUES_DISPLAY_CAP).toBe(8);
  });
});

describe('EN/BN message catalog parity', () => {
  function keySet(value: Record<string, unknown>): string[] {
    return Object.keys(value).sort();
  }

  it('keeps pending and feeSettings Bangla labels aligned with English keys', () => {
    const pendingEn = { ...messages.pending } as Record<string, unknown>;
    const pendingBn = messages.pending.bn as unknown as Record<string, unknown>;
    delete pendingEn.bn;
    expect(keySet(pendingBn)).toEqual(keySet(pendingEn));

    const feeEn = { ...messages.feeSettings } as Record<string, unknown>;
    const feeBn = messages.feeSettings.bn as unknown as Record<string, unknown>;
    delete feeEn.bn;
    expect(keySet(feeBn)).toEqual(keySet(feeEn));
  });
});
