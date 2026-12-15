import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./runner.svelte', () => ({ syncRunner: { stop: vi.fn() } }));
vi.mock('$lib/auth/device', () => ({ getOrGenerateDeviceId: () => 'device-1' }));
vi.mock('$lib/supabase/client', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock('$lib/api/client', () => ({ authFetch: vi.fn() }));

const { db } = await import('$lib/db');
const { handleOpRejection } = await import('./recovery');
const { retryRejectedStudent } = await import('$lib/db/students');

/**
 * Plan 024 §8.4: a rejected student registration must not stay `pending` for ever. The
 * student is marked rejected with the server's reason, the register can retry it, and a
 * fee entry that depends on it is never shown as synced.
 */

const STUDENT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';

async function seedStudent(): Promise<string> {
  await db.localStudents.put({
    id: STUDENT_ID,
    roll_no: null,
    name: 'Ayesha Rahman',
    guardian_name: 'Kamal Rahman',
    guardian_phone_1: '01711000001',
    enrolled_on: '2026-12-14',
    status: 'active',
    sync_status: 'pending',
    created_at: '2026-12-14T10:00:00.000Z',
  });

  const opId = 'bbbbbbbb-0000-4000-8000-000000000001';
  await db.outbox.put({
    opId,
    userId: 'user-1',
    type: 'create_student',
    payload: { id: STUDENT_ID, studentId: STUDENT_ID, name: 'Ayesha Rahman' },
    clientCreatedAt: '2026-12-14T10:00:00.000Z',
    maxKnownRateVersion: 1,
    status: 'pending',
  });
  return opId;
}

beforeEach(async () => {
  await db.localStudents.clear();
  await db.outbox.clear();
  await db.rejectedOps.clear();
  await db.entries.clear();
});

describe('rejected student registration', () => {
  it('marks the student rejected and keeps the server reason', async () => {
    const opId = await seedStudent();

    await handleOpRejection(opId, 'missing_guardian_phone');

    const student = await db.localStudents.get(STUDENT_ID);
    expect(student?.sync_status).toBe('rejected');
    expect(student?.sync_rejection_reason).toBe('missing_guardian_phone');

    const op = await db.outbox.get(opId);
    expect(op?.status).toBe('rejected');
    expect(op?.rejectionReason).toBe('missing_guardian_phone');

    const rejected = await db.rejectedOps.get(opId);
    expect(rejected?.error_code).toBe('missing_guardian_phone');
    expect(rejected?.status).toBe('pending');
  });

  it('queues the same student again with a fresh op id, so no second roll number is taken', async () => {
    const opId = await seedStudent();
    await handleOpRejection(opId, 'missing_guardian_phone');

    const queued = await retryRejectedStudent(STUDENT_ID);
    expect(queued).toBe(true);

    const student = await db.localStudents.get(STUDENT_ID);
    expect(student?.sync_status).toBe('pending');
    expect(student?.sync_rejection_reason).toBeUndefined();

    const ops = await db.outbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.opId).not.toBe(opId);
    expect(ops[0]!.status).toBe('pending');
    expect(ops[0]!.supersedesRejectedOpId).toBe(opId);
    // The student id is the same, so the server's idempotent create cannot duplicate it.
    expect(ops[0]!.payload.studentId).toBe(STUDENT_ID);
    expect(await db.outbox.get(opId)).toBeUndefined();
  });

  it('refuses to retry a student that is not rejected', async () => {
    await seedStudent();
    expect(await retryRejectedStudent(STUDENT_ID)).toBe(false);
  });

  it('never shows a dependent fee entry as synced when the student is refused', async () => {
    const opId = await seedStudent();
    await handleOpRejection(opId, 'missing_guardian_phone');

    const entryId = 'cccccccc-0000-4000-8000-000000000001';
    await db.entries.put({
      id: entryId,
      local_id: '#LOCAL-1',
      entry_date: '2026-12-14',
      customer_name: 'Ayesha Rahman',
      sub_qty: 1,
      method_id: 'method-1',
      gross_poisha: '250000',
      vat_poisha: '0',
      commission_poisha: '105000',
      charge_poisha: '2875',
      business_charge_poisha: '2875',
      customer_charge_poisha: '0',
      net_poisha: '142125',
      rate_profile_id: 'profile-1',
      snapshot: {} as never,
      status: 'active',
      sync_status: 'pending',
      student_id: STUDENT_ID,
      created_at: '2026-12-14T10:05:00.000Z',
    } as never);

    const entryOpId = 'dddddddd-0000-4000-8000-000000000001';
    await db.outbox.put({
      opId: entryOpId,
      userId: 'user-1',
      type: 'create_entry',
      payload: { entryId, studentId: STUDENT_ID },
      clientCreatedAt: '2026-12-14T10:05:00.000Z',
      maxKnownRateVersion: 1,
      status: 'pending',
    });

    await handleOpRejection(entryOpId, 'student_not_found_or_inactive');

    const entry = await db.entries.get(entryId);
    expect(entry?.sync_status).toBe('rejected');
  });
});
