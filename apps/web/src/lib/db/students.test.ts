import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/supabase/client', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock('$lib/api/client', () => ({ authFetch: vi.fn() }));

const { db } = await import('$lib/db');
const { authFetch } = await import('$lib/api/client');
const { refreshStudentsFromServer, studentFromPull, upsertLocalStudent } =
  await import('$lib/db/students');

/**
 * Plan 024 §8.4: the register's refresh and the sync pull must store the same fields, so
 * a student registered on another device does not lose phone 2, email or address.
 */

const STUDENT_ID = 'eeeeeeee-0000-4000-8000-000000000001';

const FULL = {
  id: STUDENT_ID,
  rollNo: 'DUPS2261214001',
  name: 'Ayesha Rahman',
  guardianName: 'Kamal Rahman',
  guardianPhone1: '01711000001',
  guardianPhone2: '01711000002',
  guardianWhatsapp: '01711000003',
  guardianEmail: 'kamal@example.test',
  guardianAddress: 'House 1, Dhanmondi, Dhaka',
  photoPath: null,
  status: 'active' as const,
  enrolledOn: '2026-12-14',
  tuitionFeeHeadId: null,
  createdAt: '2026-12-14T09:00:00.000Z',
};

beforeEach(async () => {
  await db.localStudents.clear();
  vi.mocked(authFetch).mockReset();
});

describe('student local data', () => {
  it('stores the complete record from the register refresh', async () => {
    vi.mocked(authFetch).mockResolvedValue(
      new Response(JSON.stringify({ students: [FULL] }), { status: 200 }),
    );

    expect(await refreshStudentsFromServer()).toBe(true);

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row).toMatchObject({
      roll_no: 'DUPS2261214001',
      guardian_phone_2: '01711000002',
      guardian_whatsapp: '01711000003',
      guardian_email: 'kamal@example.test',
      guardian_address: 'House 1, Dhanmondi, Dhaka',
      sync_status: 'synced',
      created_at: '2026-12-14T09:00:00.000Z',
    });
  });

  it('stores the complete record from the sync pull', async () => {
    await upsertLocalStudent(
      studentFromPull({
        id: STUDENT_ID,
        roll_no: 'DUPS2261214001',
        name: 'Ayesha Rahman',
        guardian_name: 'Kamal Rahman',
        guardian_phone_1: '01711000001',
        guardian_phone_2: '01711000002',
        guardian_whatsapp: '01711000003',
        guardian_email: 'kamal@example.test',
        guardian_address: 'House 1, Dhanmondi, Dhaka',
        photo_path: null,
        tuition_fee_head_id: null,
        enrolled_on: '2026-12-14',
        status: 'active',
        created_at: '2026-12-14T09:00:00.000Z',
      }),
    );

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row).toMatchObject({
      roll_no: 'DUPS2261214001',
      guardian_phone_2: '01711000002',
      guardian_whatsapp: '01711000003',
      guardian_email: 'kamal@example.test',
      guardian_address: 'House 1, Dhanmondi, Dhaka',
      sync_status: 'synced',
      created_at: '2026-12-14T09:00:00.000Z',
    });
  });

  it('keeps the local optional fields when a later server copy omits them', async () => {
    await upsertLocalStudent(
      studentFromPull({
        id: STUDENT_ID,
        roll_no: null,
        name: 'Ayesha Rahman',
        guardian_name: 'Kamal Rahman',
        guardian_phone_1: '01711000001',
        guardian_phone_2: '01711000002',
        guardian_email: 'kamal@example.test',
        guardian_address: 'House 1, Dhanmondi, Dhaka',
        enrolled_on: '2026-12-14',
        status: 'active',
        created_at: '2026-12-14T09:00:00.000Z',
      }),
    );

    await upsertLocalStudent(
      studentFromPull({
        id: STUDENT_ID,
        roll_no: 'DUPS2261214001',
        name: 'Ayesha Rahman',
        guardian_name: 'Kamal Rahman',
        guardian_phone_1: '01711000001',
        enrolled_on: '2026-12-14',
        status: 'active',
        created_at: '2026-12-14T09:00:00.000Z',
      }),
    );

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row?.roll_no).toBe('DUPS2261214001');
    expect(row?.guardian_phone_2).toBe('01711000002');
    expect(row?.guardian_email).toBe('kamal@example.test');
    expect(row?.guardian_address).toBe('House 1, Dhanmondi, Dhaka');
  });
});
