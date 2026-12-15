import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import {
  MAX_STUDENT_PHOTO_BYTES,
  detectStudentPhotoMagicBytes,
  validateStudentPhotoPath,
  validateStudentPhotoUpload,
} from '$lib/fees/photo-validation';

/**
 * CLT-T-110 — student photo upload and signed-URL routes (plan 024 §8.4).
 *
 * Upload: staff, admin and owner succeed; the student must belong to the
 * caller's center before any Storage call; size, MIME and magic bytes are
 * enforced; the photo path is persisted through admin_manage_student.
 *
 * Signed URL: 60-second TTL, own-center prefix only, and 404 (not 403) for
 * another center's path so tenants cannot be probed.
 */

const CENTER_A = '11111111-1111-4111-8111-111111111111';
const CENTER_B = '22222222-2222-4222-8222-222222222222';
const STUDENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = 'a0000000-0000-4000-8000-000000000050';

type Role = 'staff' | 'admin' | 'owner' | 'super_admin';

let callerRole: Role = 'staff';
let callerCenterId: string | null = CENTER_A;
let demoOn = false;
let students: Array<{ id: string; center_id: string }> = [{ id: STUDENT_ID, center_id: CENTER_A }];
let rpcError: { message: string } | null = null;
let uploadError: { message: string } | null = null;
let signedError: { message: string } | null = null;
let bucketExists = false;

const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
const uploadCalls: Array<{ bucket: string; path: string; options: Record<string, unknown> }> = [];
const signedCalls: Array<{ bucket: string; path: string; ttl: number }> = [];
const bucketCalls: string[] = [];
const createBucketCalls: Array<{ name: string; options: unknown }> = [];

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

function studentBuilder() {
  const filters: Array<[string, unknown]> = [];
  const resolve = () => {
    const rows = students.filter((row) =>
      filters.every(([column, value]) => row[column as 'id' | 'center_id'] === value),
    );
    return { data: rows, error: null };
  };
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    maybeSingle: async () => {
      const { data } = resolve();
      return { data: data[0] ?? null, error: null };
    },
    single: async () => {
      const { data } = resolve();
      return { data: data[0] ?? null, error: null };
    },
    then: (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onFulfilled),
  };
  return chain;
}

const fakeClient = {
  from: (table: string) => (table === 'students' ? studentBuilder() : studentBuilder()),
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    return { data: null, error: rpcError };
  },
  storage: {
    getBucket: async (name: string) => {
      bucketCalls.push(name);
      return { data: bucketExists ? { name } : null, error: null };
    },
    createBucket: async (name: string, options: unknown) => {
      createBucketCalls.push({ name, options });
      return { data: {}, error: null };
    },
    from: (bucket: string) => ({
      upload: async (path: string, _data: unknown, options: Record<string, unknown>) => {
        uploadCalls.push({ bucket, path, options });
        return { data: uploadError ? null : { path }, error: uploadError };
      },
      createSignedUrl: async (path: string, ttl: number) => {
        signedCalls.push({ bucket, path, ttl });
        return {
          data: signedError ? null : { signedUrl: `https://signed.test/${path}` },
          error: signedError,
        };
      },
    }),
  },
};

vi.mock('$lib/demo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/demo')>();
  return { ...actual, isDemoMode: () => demoOn };
});

vi.mock('$lib/server/supabase', () => ({ getServiceSupabase: () => fakeClient }));

vi.mock('$lib/server/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/server/auth')>();
  return {
    ...actual,
    getCallerContext: async () => ({
      userId: USER_ID,
      role: callerRole,
      centerId: callerRole === 'super_admin' ? null : callerCenterId,
      active: true,
      capabilities: new Set<string>(),
      aal: 'aal2',
    }),
  };
});

const uploadRoute = await import('../../src/routes/api/v1/students/photo/upload/+server');
const signedRoute = await import('../../src/routes/api/v1/students/photo/signed-url/+server');

function uploadEvent(fields: {
  studentId?: string;
  file?: File;
  headers?: Record<string, string>;
}): RequestEvent {
  const url = new URL('http://localhost/api/v1/students/photo/upload');
  const form = new FormData();
  if (fields.studentId !== undefined) form.set('studentId', fields.studentId);
  if (fields.file !== undefined) form.set('file', fields.file);
  return {
    url,
    request: new Request(url, { method: 'POST', body: form, headers: fields.headers }),
    params: {},
    locals: {},
  } as unknown as RequestEvent;
}

function signedEvent(path?: string): RequestEvent {
  const url = new URL('http://localhost/api/v1/students/photo/signed-url');
  if (path !== undefined) url.searchParams.set('path', path);
  return {
    url,
    request: new Request(url, { method: 'GET' }),
    params: {},
    locals: {},
  } as unknown as RequestEvent;
}

function fileOf(bytes: Uint8Array, type: string, name = 'photo.bin'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type });
}

async function run(run: () => Promise<Response> | Response): Promise<{
  status: number;
  body: Record<string, unknown> | null;
}> {
  try {
    const response = await run();
    let body: Record<string, unknown> | null = null;
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch (err) {
    const httpError = err as { status?: number; body?: { message?: string } };
    if (typeof httpError.status === 'number') {
      return { status: httpError.status, body: { error: httpError.body?.message } };
    }
    throw err;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  callerRole = 'staff';
  callerCenterId = CENTER_A;
  demoOn = false;
  students = [{ id: STUDENT_ID, center_id: CENTER_A }];
  rpcError = null;
  uploadError = null;
  signedError = null;
  bucketExists = false;
  rpcCalls.length = 0;
  uploadCalls.length = 0;
  signedCalls.length = 0;
  bucketCalls.length = 0;
  createBucketCalls.length = 0;
});

describe('student photo validation helpers', () => {
  it('detects only JPEG, PNG and WebP magic bytes', () => {
    expect(detectStudentPhotoMagicBytes(JPEG_BYTES)).toEqual({
      ext: 'jpg',
      mime: 'image/jpeg',
    });
    expect(detectStudentPhotoMagicBytes(PNG_BYTES)).toEqual({
      ext: 'png',
      mime: 'image/png',
    });
    expect(detectStudentPhotoMagicBytes(WEBP_BYTES)).toEqual({
      ext: 'webp',
      mime: 'image/webp',
    });
  });

  it('rejects PDF and every other signature', () => {
    expect(detectStudentPhotoMagicBytes(PDF_BYTES)).toBeNull();
    expect(detectStudentPhotoMagicBytes(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
    expect(detectStudentPhotoMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(detectStudentPhotoMagicBytes(new Uint8Array())).toBeNull();
  });

  it('enforces the size range and allowed MIME types', () => {
    expect(validateStudentPhotoUpload(0, 'image/jpeg')).toMatchObject({
      valid: false,
      error: 'empty_file',
      statusCode: 400,
    });
    expect(validateStudentPhotoUpload(1, 'image/jpeg')).toEqual({ valid: true });
    expect(validateStudentPhotoUpload(MAX_STUDENT_PHOTO_BYTES, 'image/webp')).toEqual({
      valid: true,
    });
    expect(validateStudentPhotoUpload(MAX_STUDENT_PHOTO_BYTES + 1, 'image/jpeg')).toMatchObject({
      valid: false,
      error: 'payload_too_large',
      statusCode: 413,
    });
    expect(validateStudentPhotoUpload(100, 'application/pdf')).toMatchObject({
      valid: false,
      error: 'invalid_mime',
      statusCode: 415,
    });
    expect(validateStudentPhotoUpload(100, 'image/gif')).toMatchObject({
      valid: false,
      statusCode: 415,
    });
  });

  it('accepts only <uuid>/<uuid>.(jpg|png|webp) paths', () => {
    expect(validateStudentPhotoPath(`${CENTER_A}/${STUDENT_ID}.jpg`)).toBe(true);
    expect(validateStudentPhotoPath(`${CENTER_A}/${STUDENT_ID}.png`)).toBe(true);
    expect(validateStudentPhotoPath(`${CENTER_A}/${STUDENT_ID}.webp`)).toBe(true);
    expect(validateStudentPhotoPath(`${CENTER_A}/../${STUDENT_ID}.jpg`)).toBe(false);
    expect(validateStudentPhotoPath(`/${CENTER_A}/${STUDENT_ID}.jpg`)).toBe(false);
    expect(validateStudentPhotoPath(`${CENTER_A}\\${STUDENT_ID}.jpg`)).toBe(false);
    expect(validateStudentPhotoPath(`${CENTER_A}/${STUDENT_ID}.jpg\0`)).toBe(false);
    expect(validateStudentPhotoPath(`${CENTER_A}/${STUDENT_ID}.gif`)).toBe(false);
    expect(validateStudentPhotoPath(`not-a-uuid/${STUDENT_ID}.jpg`)).toBe(false);
  });
});

describe('POST /api/v1/students/photo/upload', () => {
  it.each<Role>(['staff', 'admin', 'owner'])(
    'allows %s to upload, records the path through admin_manage_student and returns it',
    async (role) => {
      callerRole = role;
      const response = await uploadRoute.POST(
        uploadEvent({
          studentId: STUDENT_ID,
          file: fileOf(JPEG_BYTES, 'image/jpeg', 'photo.jpg'),
        }),
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as { path: string };
      expect(body.path).toBe(`${CENTER_A}/${STUDENT_ID}.jpg`);
      expect(rpcCalls).toEqual([
        {
          name: 'admin_manage_student',
          args: {
            p_actor_id: USER_ID,
            p_center_id: CENTER_A,
            p_action: 'set_photo',
            p_student_id: STUDENT_ID,
            p_payload: { photoPath: `${CENTER_A}/${STUDENT_ID}.jpg` },
          },
        },
      ]);
      expect(uploadCalls).toEqual([
        {
          bucket: 'student-photos',
          path: `${CENTER_A}/${STUDENT_ID}.jpg`,
          options: { contentType: 'image/jpeg', upsert: true },
        },
      ]);
      expect(bucketCalls).toEqual(['student-photos']);
      expect(createBucketCalls).toEqual([{ name: 'student-photos', options: { public: false } }]);
    },
  );

  it.each([
    { bytes: PNG_BYTES, type: 'image/png', ext: 'png', mime: 'image/png' },
    { bytes: WEBP_BYTES, type: 'image/webp', ext: 'webp', mime: 'image/webp' },
  ])(
    'stores $type photos with the right extension and content type',
    async ({ bytes, type, ext, mime }) => {
      const response = await uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(bytes, type) }),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ path: `${CENTER_A}/${STUDENT_ID}.${ext}` });
      expect(uploadCalls).toEqual([
        {
          bucket: 'student-photos',
          path: `${CENTER_A}/${STUDENT_ID}.${ext}`,
          options: { contentType: mime, upsert: true },
        },
      ]);
    },
  );

  it('reuses an existing student-photos bucket without creating it', async () => {
    bucketExists = true;
    const response = await uploadRoute.POST(
      uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
    );

    expect(response.status).toBe(200);
    expect(bucketCalls).toEqual(['student-photos']);
    expect(createBucketCalls).toEqual([]);
  });

  it('refuses uploads in demo mode with 403 demo_mode', async () => {
    demoOn = true;
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );

    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ error: 'demo_mode', feature: 'upload' });
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a missing or invalid studentId with 400', async () => {
    const missing = await run(() =>
      uploadRoute.POST(uploadEvent({ file: fileOf(JPEG_BYTES, 'image/jpeg') })),
    );
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: 'invalid_student_id' });

    const invalid = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: 'not-a-uuid', file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'invalid_student_id' });
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a missing file with 400 missing_file', async () => {
    const result = await run(() => uploadRoute.POST(uploadEvent({ studentId: STUDENT_ID })));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'missing_file' });
  });

  it('refuses an empty file with 400 empty_file', async () => {
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(new Uint8Array(), 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'empty_file' });
    expect(uploadCalls).toEqual([]);
  });

  it('refuses a file larger than 5 MB with 413 payload_too_large', async () => {
    const oversized = new Uint8Array(MAX_STUDENT_PHOTO_BYTES + 1);
    oversized.set(JPEG_BYTES, 0);
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(oversized, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(413);
    expect(result.body).toMatchObject({ error: 'payload_too_large' });
    expect(uploadCalls).toEqual([]);
  });

  it('refuses a Content-Length above 5 MB plus multipart headroom before parsing the form', async () => {
    const url = new URL('http://localhost/api/v1/students/photo/upload');
    const event = {
      url,
      request: new Request(url, {
        method: 'POST',
        headers: { 'content-length': String(MAX_STUDENT_PHOTO_BYTES + 64 * 1024 + 1) },
      }),
      params: {},
      locals: {},
    } as unknown as RequestEvent;

    const result = await run(() => uploadRoute.POST(event));
    expect(result.status).toBe(413);
    expect(result.body).toMatchObject({ error: 'payload_too_large' });
  });

  it('accepts a near-5 MB file when Content-Length includes multipart headroom', async () => {
    const nearMax = new Uint8Array(MAX_STUDENT_PHOTO_BYTES);
    nearMax.set(JPEG_BYTES, 0);
    const url = new URL('http://localhost/api/v1/students/photo/upload');
    const form = new FormData();
    form.set('studentId', STUDENT_ID);
    form.set('file', fileOf(nearMax, 'image/jpeg', 'near-limit.jpg'));
    const realRequest = new Request(url, { method: 'POST', body: form });
    const event = {
      url,
      request: {
        headers: new Headers({
          'content-length': String(MAX_STUDENT_PHOTO_BYTES + 64 * 1024),
        }),
        formData: () => realRequest.formData(),
      },
      params: {},
      locals: {},
    } as unknown as RequestEvent;

    const result = await run(() => uploadRoute.POST(event));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ path: `${CENTER_A}/${STUDENT_ID}.jpg` });
    expect(uploadCalls).toHaveLength(1);
    expect(uploadCalls[0]?.options).toEqual({ contentType: 'image/jpeg', upsert: true });
    expect(rpcCalls).toEqual([
      {
        name: 'admin_manage_student',
        args: {
          p_actor_id: USER_ID,
          p_center_id: CENTER_A,
          p_action: 'set_photo',
          p_student_id: STUDENT_ID,
          p_payload: { photoPath: `${CENTER_A}/${STUDENT_ID}.jpg` },
        },
      },
    ]);
  });

  it('refuses a PDF file with 415', async () => {
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({
          studentId: STUDENT_ID,
          file: fileOf(PDF_BYTES, 'application/pdf', 'photo.pdf'),
        }),
      ),
    );
    expect(result.status).toBe(415);
    expect(result.body).toMatchObject({ error: 'invalid_mime' });
    expect(uploadCalls).toEqual([]);
  });

  it('refuses spoofed magic bytes with 415 invalid_file_signature', async () => {
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({
          studentId: STUDENT_ID,
          file: fileOf(PDF_BYTES, 'image/png', 'spoof.png'),
        }),
      ),
    );
    expect(result.status).toBe(415);
    expect(result.body).toMatchObject({ error: 'invalid_file_signature' });
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a missing student with 404 and zero Storage calls', async () => {
    students = [];
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'student_not_found' });
    expect(bucketCalls).toEqual([]);
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a cross-center student with 404 and zero Storage calls', async () => {
    students = [{ id: STUDENT_ID, center_id: CENTER_B }];
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'student_not_found' });
    expect(bucketCalls).toEqual([]);
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses super_admin with 403 and zero Storage calls', async () => {
    callerRole = 'super_admin';
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(403);
    expect(bucketCalls).toEqual([]);
    expect(uploadCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });

  it('refuses a caller with no center with 400 missing_center_id', async () => {
    callerCenterId = null;
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'missing_center_id' });
    expect(uploadCalls).toEqual([]);
  });

  it('returns 500 when the Storage upload fails', async () => {
    uploadError = { message: 'storage unavailable' };
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: 'storage unavailable' });
    expect(rpcCalls).toEqual([]);
  });

  it('returns 500 when admin_manage_student fails', async () => {
    rpcError = { message: '403 unauthorized' };
    const result = await run(() =>
      uploadRoute.POST(
        uploadEvent({ studentId: STUDENT_ID, file: fileOf(JPEG_BYTES, 'image/jpeg') }),
      ),
    );
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: '403 unauthorized' });
    expect(uploadCalls).toHaveLength(1);
  });
});

describe('GET /api/v1/students/photo/signed-url', () => {
  it.each<Role>(['staff', 'admin', 'owner'])(
    'allows %s to sign an own-center path with a 60-second TTL',
    async (role) => {
      callerRole = role;
      const path = `${CENTER_A}/${STUDENT_ID}.png`;
      const response = await signedRoute.GET(signedEvent(path));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ signedUrl: `https://signed.test/${path}` });
      expect(signedCalls).toEqual([{ bucket: 'student-photos', path, ttl: 60 }]);
    },
  );

  it('rejects traversal and malformed paths with 400 and no signing call', async () => {
    const badPaths = [
      `${CENTER_A}/../${STUDENT_ID}.jpg`,
      `/${CENTER_A}/${STUDENT_ID}.jpg`,
      `${CENTER_A}\\${STUDENT_ID}.jpg`,
      `${CENTER_A}/${STUDENT_ID}.jpg\0`,
      `${CENTER_A}/${STUDENT_ID}.gif`,
      `not-a-uuid/${STUDENT_ID}.jpg`,
    ];
    for (const path of badPaths) {
      const result = await run(() => signedRoute.GET(signedEvent(path)));
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: 'invalid_path' });
    }
    expect(signedCalls).toEqual([]);
  });

  it('returns 400 for a missing path', async () => {
    const result = await run(() => signedRoute.GET(signedEvent()));
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ error: 'invalid_path' });
    expect(signedCalls).toEqual([]);
  });

  it('returns 404 for a valid path belonging to another center, with no signing call', async () => {
    const result = await run(() => signedRoute.GET(signedEvent(`${CENTER_B}/${STUDENT_ID}.jpg`)));
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'not_found' });
    expect(signedCalls).toEqual([]);
  });

  it('refuses super_admin with 403 and no signing call', async () => {
    callerRole = 'super_admin';
    const result = await run(() => signedRoute.GET(signedEvent(`${CENTER_A}/${STUDENT_ID}.jpg`)));
    expect(result.status).toBe(403);
    expect(signedCalls).toEqual([]);
  });

  it('refuses a caller with no center with 400 missing_center_id', async () => {
    callerCenterId = null;
    const result = await run(() => signedRoute.GET(signedEvent(`${CENTER_A}/${STUDENT_ID}.jpg`)));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'missing_center_id' });
    expect(signedCalls).toEqual([]);
  });

  it('returns 500 when createSignedUrl fails', async () => {
    signedError = { message: 'signing failed' };
    const result = await run(() => signedRoute.GET(signedEvent(`${CENTER_A}/${STUDENT_ID}.jpg`)));
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: 'signing failed' });
  });
});
