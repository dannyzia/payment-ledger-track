import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalStudent } from '$lib/db';
import type { PhotoRenderOptions, StudentPhotoRenderer } from '$lib/fees/photo-client';

vi.mock('$lib/supabase/client', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock('$lib/api/client', () => ({ authFetch: vi.fn() }));

const { db } = await import('$lib/db');
const { authFetch } = await import('$lib/api/client');
const {
  compressStudentPhoto,
  clearPhotoUrlCache,
  fetchStudentPhotoUrl,
  flushPendingStudentPhotos,
  TARGET_COMPRESSED_PHOTO_BYTES,
  MAX_PHOTO_DIMENSION,
  PHOTO_COMPRESSION_QUALITIES,
  PHOTO_URL_CACHE_TTL_MS,
  StudentPhotoError,
  uploadStudentPhoto,
} = await import('$lib/fees/photo-client');
const { saveLocalStudent, upsertLocalStudent } = await import('$lib/db/students');
const { messages } = await import('$lib/i18n/messages');

/**
 * CLT-T-111 (plan 024 §5 item 7, §7 step 10, §8.4, §8.6, §9 item 2): client photo
 * compression, pending storage, upload/flush, signed URL cache and message parity.
 */

const STUDENT_ID = '33333333-3333-4333-8333-333333333333';
const PENDING_ID = '44444444-4444-4444-8444-444444444444';
const REJECTED_ID = '55555555-5555-4555-8555-555555555555';
const PATH = '11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333.jpg';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x00, 0x01]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

function makeFile(bytes: Uint8Array, name = 'photo.jpg', type = 'image/jpeg'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type });
}

function studentRow(overrides: Partial<LocalStudent> = {}): LocalStudent {
  return {
    id: STUDENT_ID,
    center_id: '11111111-1111-4111-8111-111111111111',
    roll_no: 'DUPS2261214001',
    name: 'Ayesha Rahman',
    guardian_name: 'Kamal Rahman',
    guardian_phone_1: '01711000001',
    enrolled_on: '2026-12-14',
    status: 'active',
    sync_status: 'synced',
    created_at: '2026-12-14T09:00:00.000Z',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(async () => {
  await db.localStudents.clear();
  await db.outbox.clear();
  vi.mocked(authFetch).mockReset();
  clearPhotoUrlCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('compressStudentPhoto', () => {
  it('steps JPEG quality down until the result fits about 150 KB', async () => {
    const seen: PhotoRenderOptions[] = [];
    const renderer: StudentPhotoRenderer = vi.fn(async (_file, options) => {
      seen.push(options);
      return options.quality === 0.85
        ? new Uint8Array(TARGET_COMPRESSED_PHOTO_BYTES + 1)
        : new Uint8Array(TARGET_COMPRESSED_PHOTO_BYTES);
    });

    const result = await compressStudentPhoto(
      makeFile(PNG_BYTES, 'photo.png', 'image/png'),
      renderer,
    );

    expect(seen).toEqual([
      { maxDimension: MAX_PHOTO_DIMENSION, quality: 0.85 },
      { maxDimension: MAX_PHOTO_DIMENSION, quality: 0.72 },
    ]);
    expect(result.mime).toBe('image/jpeg');
    expect(result.bytes.byteLength).toBe(TARGET_COMPRESSED_PHOTO_BYTES);
  });

  it('uses the lowest quality step when every step is still above the target', async () => {
    const seen: PhotoRenderOptions[] = [];
    const renderer: StudentPhotoRenderer = vi.fn(async (_file, options) => {
      seen.push(options);
      return new Uint8Array(TARGET_COMPRESSED_PHOTO_BYTES + 10);
    });

    const result = await compressStudentPhoto(makeFile(JPEG_BYTES), renderer);

    expect(seen.map((option) => option.quality)).toEqual([...PHOTO_COMPRESSION_QUALITIES]);
    expect(seen.every((option) => option.maxDimension === 800)).toBe(true);
    expect(result.mime).toBe('image/jpeg');
    expect(result.bytes.byteLength).toBe(TARGET_COMPRESSED_PHOTO_BYTES + 10);
  });

  it('rejects wrong MIME, empty files, oversize files and spoofed signatures before canvas work', async () => {
    const renderer: StudentPhotoRenderer = vi.fn(async () => new Uint8Array(1));

    await expect(
      compressStudentPhoto(makeFile(JPEG_BYTES, 'photo.txt', 'text/plain'), renderer),
    ).rejects.toMatchObject({ code: 'invalid_mime' });
    await expect(
      compressStudentPhoto(makeFile(new Uint8Array(0), 'empty.jpg', 'image/jpeg'), renderer),
    ).rejects.toMatchObject({ code: 'empty_file' });
    await expect(
      compressStudentPhoto(
        makeFile(new Uint8Array(5 * 1024 * 1024 + 1), 'large.jpg', 'image/jpeg'),
        renderer,
      ),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
    await expect(
      compressStudentPhoto(makeFile(PDF_BYTES, 'fake.jpg', 'image/jpeg'), renderer),
    ).rejects.toMatchObject({ code: 'invalid_file_signature' });
    await expect(
      compressStudentPhoto(makeFile(PDF_BYTES, 'fake.png', 'image/png'), renderer),
    ).rejects.toBeInstanceOf(StudentPhotoError);
    expect(renderer).not.toHaveBeenCalled();
  });
});

describe('uploadStudentPhoto', () => {
  it('uploads the compressed file, stores photo_path and clears pending bytes', async () => {
    await db.localStudents.put(
      studentRow({ pending_photo_bytes: JPEG_BYTES, pending_photo_mime: 'image/jpeg' }),
    );
    vi.mocked(authFetch).mockResolvedValue(jsonResponse({ path: PATH }));

    const result = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');

    expect(result).toEqual({ ok: true, path: PATH });
    const [url, init] = vi.mocked(authFetch).mock.calls[0];
    expect(url).toBe('/api/v1/students/photo/upload');
    expect(init?.method).toBe('POST');
    const formData = init?.body as FormData;
    expect(formData.get('studentId')).toBe(STUDENT_ID);
    const uploaded = formData.get('file') as File;
    expect(uploaded.name).toBe('photo.jpg');
    expect(uploaded.type).toBe('image/jpeg');

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row?.photo_path).toBe(PATH);
    expect(row?.pending_photo_bytes).toBeUndefined();
    expect(row?.pending_photo_mime).toBeUndefined();
  });

  it('invalidates the cached signed URL for the uploaded path', async () => {
    await db.localStudents.put(
      studentRow({ pending_photo_bytes: JPEG_BYTES, pending_photo_mime: 'image/jpeg' }),
    );
    vi.mocked(authFetch)
      .mockResolvedValueOnce(jsonResponse({ signedUrl: 'https://signed/old' }))
      .mockResolvedValueOnce(jsonResponse({ path: PATH }))
      .mockResolvedValueOnce(jsonResponse({ signedUrl: 'https://signed/new' }));

    expect(await fetchStudentPhotoUrl(PATH)).toBe('https://signed/old');
    await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
    expect(await fetchStudentPhotoUrl(PATH)).toBe('https://signed/new');
    expect(authFetch).toHaveBeenCalledTimes(3);
  });

  it('classifies demo_mode and client refusals as non-retryable and keeps pending bytes', async () => {
    await db.localStudents.put(
      studentRow({ pending_photo_bytes: JPEG_BYTES, pending_photo_mime: 'image/jpeg' }),
    );
    vi.mocked(authFetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'demo_mode' }, 403))
      .mockResolvedValueOnce(jsonResponse({ error: 'invalid_file_signature' }, 415));

    const demo = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
    expect(demo).toEqual({ ok: false, error: 'demo_mode', retryable: false });

    const invalid = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
    expect(invalid).toEqual({ ok: false, error: 'invalid_file_signature', retryable: false });

    for (const status of [400, 404, 413]) {
      vi.mocked(authFetch).mockResolvedValueOnce(
        jsonResponse({ error: `status_${status}` }, status),
      );
      const result = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.retryable).toBe(false);
    }

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row?.pending_photo_bytes).toEqual(JPEG_BYTES);
    expect(row?.photo_path).toBeUndefined();
  });

  it('classifies 5xx and network errors as retryable and leaves pending bytes intact', async () => {
    await db.localStudents.put(
      studentRow({ pending_photo_bytes: JPEG_BYTES, pending_photo_mime: 'image/jpeg' }),
    );
    vi.mocked(authFetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'server_error' }, 500))
      .mockRejectedValueOnce(new Error('network down'));

    const server = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
    expect(server).toEqual({ ok: false, error: 'server_error', retryable: true });

    const network = await uploadStudentPhoto(STUDENT_ID, JPEG_BYTES, 'image/jpeg');
    expect(network).toEqual({ ok: false, error: 'network_error', retryable: true });

    const row = await db.localStudents.get(STUDENT_ID);
    expect(row?.pending_photo_bytes).toEqual(JPEG_BYTES);
    expect(row?.photo_path).toBeUndefined();
  });
});

describe('flushPendingStudentPhotos', () => {
  it('skips pending and rejected rows and uploads synced rows', async () => {
    await db.localStudents.bulkPut([
      studentRow({
        id: STUDENT_ID,
        pending_photo_bytes: JPEG_BYTES,
        pending_photo_mime: 'image/jpeg',
      }),
      studentRow({
        id: PENDING_ID,
        roll_no: null,
        sync_status: 'pending',
        pending_photo_bytes: JPEG_BYTES,
        pending_photo_mime: 'image/jpeg',
      }),
      studentRow({
        id: REJECTED_ID,
        sync_status: 'rejected',
        pending_photo_bytes: JPEG_BYTES,
        pending_photo_mime: 'image/jpeg',
      }),
      studentRow({
        id: '66666666-6666-4666-8666-666666666666',
        pending_photo_bytes: new Uint8Array(0),
        pending_photo_mime: 'image/jpeg',
      }),
    ]);
    vi.mocked(authFetch).mockResolvedValue(jsonResponse({ path: PATH }));

    const result = await flushPendingStudentPhotos();

    expect(result).toEqual({ uploaded: 1, failed: 0 });
    expect(authFetch).toHaveBeenCalledTimes(1);
    const uploadedRow = await db.localStudents.get(STUDENT_ID);
    expect(uploadedRow?.photo_path).toBe(PATH);
    expect(uploadedRow?.pending_photo_bytes).toBeUndefined();
    expect((await db.localStudents.get(PENDING_ID))?.pending_photo_bytes).toEqual(JPEG_BYTES);
    expect((await db.localStudents.get(REJECTED_ID))?.pending_photo_bytes).toEqual(JPEG_BYTES);
  });

  it('counts failed uploads and keeps pending bytes for a retry', async () => {
    await db.localStudents.put(
      studentRow({ pending_photo_bytes: JPEG_BYTES, pending_photo_mime: 'image/jpeg' }),
    );
    vi.mocked(authFetch).mockRejectedValue(new Error('offline'));

    const result = await flushPendingStudentPhotos();

    expect(result).toEqual({ uploaded: 0, failed: 1 });
    const row = await db.localStudents.get(STUDENT_ID);
    expect(row?.pending_photo_bytes).toEqual(JPEG_BYTES);
  });
});

describe('fetchStudentPhotoUrl', () => {
  it('caches the signed URL for 45 seconds and refetches after expiry', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.mocked(authFetch)
      .mockResolvedValueOnce(jsonResponse({ signedUrl: 'https://signed/one' }))
      .mockResolvedValueOnce(jsonResponse({ signedUrl: 'https://signed/two' }))
      .mockResolvedValueOnce(jsonResponse({ signedUrl: 'https://signed/three' }));

    const first = await fetchStudentPhotoUrl(PATH);
    const second = await fetchStudentPhotoUrl(PATH);

    expect(first).toBe('https://signed/one');
    expect(second).toBe('https://signed/one');
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe(
      `/api/v1/students/photo/signed-url?path=${encodeURIComponent(PATH)}`,
    );

    now += PHOTO_URL_CACHE_TTL_MS + 1;
    expect(await fetchStudentPhotoUrl(PATH)).toBe('https://signed/two');
    expect(authFetch).toHaveBeenCalledTimes(2);

    clearPhotoUrlCache();
    expect(await fetchStudentPhotoUrl(PATH)).toBe('https://signed/three');
    expect(authFetch).toHaveBeenCalledTimes(3);
  });

  it('returns null on a server error or offline failure without throwing', async () => {
    vi.mocked(authFetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, 404))
      .mockRejectedValueOnce(new Error('offline'));

    expect(await fetchStudentPhotoUrl(PATH)).toBeNull();
    expect(await fetchStudentPhotoUrl(PATH)).toBeNull();
  });
});

describe('student pending photo persistence', () => {
  it('saves pending bytes on the local row and never in the create_student outbox op', async () => {
    const saved = await saveLocalStudent({
      name: 'Ayesha Rahman',
      guardianName: 'Kamal Rahman',
      guardianPhone1: '01711000001',
      pendingPhotoBytes: JPEG_BYTES,
      pendingPhotoMime: 'image/jpeg',
      enrolledOn: '2026-12-14',
      centerId: '11111111-1111-4111-8111-111111111111',
      userId: 'a0000000-0000-4000-8000-000000000050',
    });

    expect(saved.pending_photo_bytes).toEqual(JPEG_BYTES);
    expect(saved.pending_photo_mime).toBe('image/jpeg');

    const ops = await db.outbox.toArray();
    const op = ops.find((item) => item.type === 'create_student');
    expect(op).toBeTruthy();
    expect(Object.keys(op!.payload)).not.toContain('pending_photo_bytes');
    expect(Object.keys(op!.payload)).not.toContain('pending_photo_mime');
    expect(op!.payload.photoPath).toBeNull();
  });

  it('preserves pending bytes while the server has no photo path and clears them when it does', async () => {
    await upsertLocalStudent(
      studentRow({
        roll_no: null,
        sync_status: 'pending',
        pending_photo_bytes: JPEG_BYTES,
        pending_photo_mime: 'image/jpeg',
      }),
    );

    await upsertLocalStudent(studentRow({ sync_status: 'synced' }));
    let row = await db.localStudents.get(STUDENT_ID);
    expect(row?.pending_photo_bytes).toEqual(JPEG_BYTES);
    expect(row?.pending_photo_mime).toBe('image/jpeg');

    await upsertLocalStudent(studentRow({ photo_path: PATH }));
    row = await db.localStudents.get(STUDENT_ID);
    expect(row?.photo_path).toBe(PATH);
    expect(row?.pending_photo_bytes).toBeUndefined();
    expect(row?.pending_photo_mime).toBeUndefined();
  });
});

describe('student photo messages', () => {
  it('has the same English and Bangla keys', () => {
    expect(Object.keys(messages.students.bn).sort()).toEqual(
      Object.keys(messages.students)
        .filter((key) => key !== 'bn')
        .sort(),
    );
  });
});
