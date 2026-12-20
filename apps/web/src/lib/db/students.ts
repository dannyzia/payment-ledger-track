import { db, type LocalOutboxOp, type LocalStudent } from '$lib/db';
import { getMaxKnownRateVersion } from '$lib/db/rates';
import { authFetch } from '$lib/api/client';
import type { StudentPhotoMime } from '$lib/fees/photo-validation';

/**
 * CLT-T-105 (plan 024 §5 decision 5, §7 steps 6 and 7): a student is registered with an
 * ordinary client-generated UUID and saved to Dexie at once, so a phone with no network
 * can register a student and take the first fee. The roll number is assigned by the
 * server when the student syncs; until then the row and the receipt show `#PENDING`.
 *
 * Nothing here blocks on connectivity (Hard Rule 6): the local write is the save, and the
 * outbox carries `create_student` to the server on the next sync.
 */

export interface NewStudentInput {
  name: string;
  guardianName: string;
  guardianPhone1: string;
  guardianPhone2?: string | undefined;
  guardianWhatsapp?: string | undefined;
  guardianEmail?: string | undefined;
  guardianAddress?: string | undefined;
  photoPath?: string | undefined;
  /** CLT-T-111: compressed photo saved with the local row and uploaded after sync. */
  pendingPhotoBytes?: Uint8Array | undefined;
  pendingPhotoMime?: StudentPhotoMime | undefined;
  tuitionFeeHeadId?: string | undefined;
  enrolledOn: string;
  centerId?: string | undefined;
  userId: string;
}

export async function saveLocalStudent(input: NewStudentInput): Promise<LocalStudent> {
  const studentId = crypto.randomUUID().toLowerCase();
  const maxKnownRateVersion = await getMaxKnownRateVersion();

  const student: LocalStudent = {
    id: studentId,
    center_id: input.centerId ?? undefined,
    roll_no: null,
    name: input.name.trim(),
    guardian_name: input.guardianName.trim(),
    guardian_phone_1: input.guardianPhone1.trim(),
    guardian_phone_2: input.guardianPhone2?.trim() || undefined,
    guardian_whatsapp: input.guardianWhatsapp?.trim() || undefined,
    guardian_email: input.guardianEmail?.trim() || undefined,
    guardian_address: input.guardianAddress?.trim() || undefined,
    photo_path: input.photoPath?.trim() || undefined,
    pending_photo_bytes: input.pendingPhotoBytes?.byteLength ? input.pendingPhotoBytes : undefined,
    pending_photo_mime: input.pendingPhotoBytes?.byteLength ? input.pendingPhotoMime : undefined,
    tuition_fee_head_id: input.tuitionFeeHeadId || undefined,
    enrolled_on: input.enrolledOn,
    status: 'active',
    sync_status: 'pending',
    created_at: new Date().toISOString(),
  };

  // The push routine reads `payload.id` as the student UUID and forwards the rest to
  // `admin_manage_student` (plan 024 §8.3), so the names match the route's Zod schema.
  const op: LocalOutboxOp = {
    opId: crypto.randomUUID().toLowerCase(),
    userId: input.userId,
    centerId: input.centerId ?? undefined,
    type: 'create_student',
    payload: {
      id: studentId,
      studentId,
      centerId: input.centerId ?? null,
      name: student.name,
      guardianName: student.guardian_name,
      guardianPhone1: student.guardian_phone_1,
      guardianPhone2: student.guardian_phone_2 ?? null,
      guardianWhatsapp: student.guardian_whatsapp ?? null,
      guardianEmail: student.guardian_email ?? null,
      guardianAddress: student.guardian_address ?? null,
      photoPath: student.photo_path ?? null,
      tuitionFeeHeadId: student.tuition_fee_head_id ?? null,
      enrolledOn: student.enrolled_on,
    },
    clientCreatedAt: new Date().toISOString(),
    maxKnownRateVersion,
    status: 'pending',
  };

  await db.transaction('rw', [db.localStudents, db.outbox], async () => {
    await db.localStudents.put(student);
    await db.outbox.put(op);
  });

  return student;
}

/** A student's row, or undefined when this device has never seen it. */
export async function getLocalStudent(id: string): Promise<LocalStudent | undefined> {
  return db.localStudents.get(id);
}

/**
 * Writes one server copy of a student, keeping the local fields the caller did not send.
 *
 * Both server paths — the register's refresh and the sync pull — go through this
 * function, so a student registered on another device arrives with the same fields
 * either way (plan 024 §8.4). A row that came from the server is `synced`.
 */
export async function upsertLocalStudent(row: LocalStudent): Promise<void> {
  const existing = await db.localStudents.get(row.id);
  const photoPath = row.photo_path ?? existing?.photo_path;
  const pendingPhotoBytes = photoPath
    ? undefined
    : (row.pending_photo_bytes ?? existing?.pending_photo_bytes);
  const pendingPhotoMime = photoPath
    ? undefined
    : (row.pending_photo_mime ?? existing?.pending_photo_mime);

  if (!existing) {
    await db.localStudents.put({
      ...row,
      photo_path: photoPath,
      pending_photo_bytes: pendingPhotoBytes,
      pending_photo_mime: pendingPhotoMime,
      sync_status: 'synced',
    });
    return;
  }

  await db.localStudents.put({
    ...existing,
    ...row,
    // `undefined` means "the caller did not send it"; an empty string is a real value.
    guardian_phone_2: row.guardian_phone_2 ?? existing.guardian_phone_2,
    guardian_whatsapp: row.guardian_whatsapp ?? existing.guardian_whatsapp,
    guardian_email: row.guardian_email ?? existing.guardian_email,
    guardian_address: row.guardian_address ?? existing.guardian_address,
    photo_path: photoPath,
    // CLT-T-111: keep an unsent photo until the server has a photo path, then drop it.
    pending_photo_bytes: pendingPhotoBytes,
    pending_photo_mime: pendingPhotoMime,
    tuition_fee_head_id: row.tuition_fee_head_id ?? existing.tuition_fee_head_id,
    created_at: existing.created_at,
    sync_status: 'synced',
    sync_rejection_reason: undefined,
  });
}

/** One student row as the sync pull delivers it (snake_case, plan 024 §8.3). */
export interface PulledStudent {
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
  status: LocalStudent['status'];
  created_at: string;
}

/** Maps a pull row onto the local shape. The pull and the register share one writer. */
export function studentFromPull(row: PulledStudent): LocalStudent {
  return {
    id: row.id,
    roll_no: row.roll_no ?? null,
    name: row.name,
    guardian_name: row.guardian_name,
    guardian_phone_1: row.guardian_phone_1,
    guardian_phone_2: row.guardian_phone_2 ?? undefined,
    guardian_whatsapp: row.guardian_whatsapp ?? undefined,
    guardian_email: row.guardian_email ?? undefined,
    guardian_address: row.guardian_address ?? undefined,
    photo_path: row.photo_path ?? undefined,
    tuition_fee_head_id: row.tuition_fee_head_id ?? undefined,
    enrolled_on: row.enrolled_on,
    status: row.status,
    sync_status: 'synced',
    created_at: row.created_at,
  };
}

/**
 * Local search by name, roll number or guardian phone — the same three keys the server
 * searches, so an offline picker offers the same students.
 *
 * Pure so the register can apply it to a liveQuery snapshot without re-reading Dexie.
 */
export function filterLocalStudents(students: LocalStudent[], query?: string): LocalStudent[] {
  const term = (query ?? '').trim().toLowerCase();
  const digits = term.replace(/[^0-9]/g, '');

  const matched = term
    ? students.filter(
        (student) =>
          student.name.toLowerCase().includes(term) ||
          (student.roll_no ?? '').toLowerCase().includes(term) ||
          (digits !== '' && student.guardian_phone_1.replace(/[^0-9]/g, '').includes(digits)),
      )
    : students;

  // Copy before sorting: the caller (the register) passes its `$state` array, and an
  // in-place sort inside a Svelte 5 derived throws `state_unsafe_mutation`, which aborts
  // the render and leaves the screen on "Loading…" (CLT-T-170).
  return [...matched].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Local search by name, roll number or guardian phone. */
export async function listLocalStudents(query?: string): Promise<LocalStudent[]> {
  return filterLocalStudents(await db.localStudents.toArray(), query);
}

/**
 * Copies the server's student list into Dexie, so a roll number assigned at sync time
 * replaces `#PENDING` and a student registered on another device appears here.
 */
export async function refreshStudentsFromServer(query?: string): Promise<boolean> {
  try {
    const url = query ? `/api/v1/students?q=${encodeURIComponent(query)}` : '/api/v1/students';
    const res = await authFetch(url);
    if (!res.ok) return false;
    const data = (await res.json()) as {
      students?: Array<{
        id: string;
        rollNo?: string | null;
        name: string;
        guardianName: string;
        guardianPhone1: string;
        guardianPhone2?: string | null;
        guardianWhatsapp?: string | null;
        guardianEmail?: string | null;
        guardianAddress?: string | null;
        photoPath?: string | null;
        status: LocalStudent['status'];
        enrolledOn: string;
        tuitionFeeHeadId?: string | null;
        createdAt?: string;
      }>;
    };

    for (const row of data.students ?? []) {
      await upsertLocalStudent({
        id: row.id,
        roll_no: row.rollNo ?? null,
        name: row.name,
        guardian_name: row.guardianName,
        guardian_phone_1: row.guardianPhone1,
        guardian_phone_2: row.guardianPhone2 ?? undefined,
        guardian_whatsapp: row.guardianWhatsapp ?? undefined,
        guardian_email: row.guardianEmail ?? undefined,
        guardian_address: row.guardianAddress ?? undefined,
        photo_path: row.photoPath ?? undefined,
        tuition_fee_head_id: row.tuitionFeeHeadId ?? undefined,
        enrolled_on: row.enrolledOn,
        status: row.status,
        sync_status: 'synced',
        created_at: row.createdAt ?? new Date().toISOString(),
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Queues a rejected registration again, with a fresh op id and the same student id.
 *
 * The server's `create_student` branch is idempotent by student id, so a retry can never
 * create a second student or take a second roll number. The student goes back to
 * `pending`; the register shows it as waiting for sync again.
 */
export async function retryRejectedStudent(studentId: string): Promise<boolean> {
  const student = await db.localStudents.get(studentId);
  if (!student || student.sync_status !== 'rejected') return false;

  const ops = await db.outbox.toArray();
  const failed = ops.find(
    (op) =>
      op.type === 'create_student' &&
      ((op.payload.studentId as string | undefined) === studentId ||
        (op.payload.id as string | undefined) === studentId),
  );
  if (!failed) return false;

  await db.transaction('rw', [db.localStudents, db.outbox], async () => {
    await db.outbox.delete(failed.opId);
    await db.outbox.put({
      ...failed,
      opId: crypto.randomUUID().toLowerCase(),
      supersedesRejectedOpId: failed.opId,
      clientCreatedAt: new Date().toISOString(),
      status: 'pending',
      outboxState: undefined,
      rejectionReason: undefined,
      errorMessage: undefined,
    });
    await db.localStudents.update(studentId, {
      sync_status: 'pending',
      sync_rejection_reason: undefined,
    });
  });

  return true;
}
