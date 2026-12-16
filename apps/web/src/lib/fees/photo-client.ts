import { db } from '$lib/db';
import { authFetch } from '$lib/api/client';
import {
  detectStudentPhotoMagicBytes,
  validateStudentPhotoUpload,
  type StudentPhotoExt,
  type StudentPhotoMime,
} from '$lib/fees/photo-validation';

/**
 * CLT-T-111 (plan 024 §5 item 7, §7 step 10, §8.4, §8.6, §9 item 2): client side of
 * the optional student photo.
 *
 * The photo is compressed on the device to about 150 KB before it is stored or
 * uploaded. An offline registration keeps the compressed bytes on the local student
 * row (never in the create_student outbox op), and they upload after the student syncs.
 * The screens read photos only through a 60-second signed URL.
 */

export const TARGET_COMPRESSED_PHOTO_BYTES = 150 * 1024;
export const MAX_PHOTO_DIMENSION = 800;
export const PHOTO_COMPRESSION_QUALITIES = [0.85, 0.72, 0.58, 0.45] as const;
export const PHOTO_URL_CACHE_TTL_MS = 45_000;

export type StudentPhotoErrorCode =
  | 'empty_file'
  | 'payload_too_large'
  | 'invalid_mime'
  | 'invalid_file_signature'
  | 'compression_failed';

export class StudentPhotoError extends Error {
  readonly code: StudentPhotoErrorCode;
  readonly statusCode: number;

  constructor(code: StudentPhotoErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'StudentPhotoError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface PhotoRenderOptions {
  maxDimension: number;
  quality: number;
}

/**
 * Draws and encodes the photo. The default renderer uses a canvas; tests pass a
 * renderer so the compression loop runs in Node without a browser DOM.
 */
export type StudentPhotoRenderer = (file: File, options: PhotoRenderOptions) => Promise<Uint8Array>;

export interface CompressedStudentPhoto {
  bytes: Uint8Array;
  mime: StudentPhotoMime;
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

async function defaultRenderer(file: File, options: PhotoRenderOptions): Promise<Uint8Array> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new StudentPhotoError('compression_failed', 'Image rendering is not available.', 500);
  }

  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, options.maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new StudentPhotoError('compression_failed', 'Canvas is not available.', 500);
    }
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', options.quality),
    );
    if (!blob) {
      throw new StudentPhotoError('compression_failed', 'Could not encode the photo.', 500);
    }
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

/**
 * Validates the file before any canvas work (size 1 B..5 MB, allowed MIME and leading
 * magic bytes), then resizes to fit 800x800 and lowers JPEG quality until the result
 * is at or under about 150 KB (or the lowest quality step).
 */
export async function compressStudentPhoto(
  file: File,
  renderer: StudentPhotoRenderer = defaultRenderer,
): Promise<CompressedStudentPhoto> {
  const validation = validateStudentPhotoUpload(file.size, file.type);
  if (!validation.valid) {
    const error = validation.error ?? 'invalid_mime';
    const message =
      error === 'payload_too_large'
        ? 'Photo exceeds the 5 MB limit.'
        : error === 'empty_file'
          ? 'Photo file is empty.'
          : 'Photo must be a JPEG, PNG or WebP image.';
    throw new StudentPhotoError(error, message, validation.statusCode ?? 400);
  }

  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const magic = detectStudentPhotoMagicBytes(header);
  if (!magic) {
    throw new StudentPhotoError(
      'invalid_file_signature',
      'File signature does not match JPEG, PNG or WebP.',
      415,
    );
  }

  let lowestQualityBytes: Uint8Array | null = null;
  for (const quality of PHOTO_COMPRESSION_QUALITIES) {
    const bytes = await renderer(file, {
      maxDimension: MAX_PHOTO_DIMENSION,
      quality,
    });
    lowestQualityBytes = bytes;
    if (bytes.byteLength > 0 && bytes.byteLength <= TARGET_COMPRESSED_PHOTO_BYTES) {
      return { bytes, mime: 'image/jpeg' };
    }
  }

  if (!lowestQualityBytes || lowestQualityBytes.byteLength === 0) {
    throw new StudentPhotoError('compression_failed', 'Could not compress the photo.', 500);
  }
  return { bytes: lowestQualityBytes, mime: 'image/jpeg' };
}

const MIME_EXTENSIONS: Record<StudentPhotoMime, StudentPhotoExt> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export type UploadStudentPhotoResult =
  { ok: true; path: string } | { ok: false; error: string; retryable: boolean };

async function readErrorCode(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.length > 0) return body.error;
  } catch {
    // A non-JSON error body falls back to the status-derived code.
  }
  return fallback;
}

/**
 * Uploads one compressed photo and stores the returned path on the local student.
 *
 * Demo mode and client refusals are not retryable. A network failure or 5xx keeps the
 * pending bytes in Dexie so the next sync or register visit can try again.
 */
export async function uploadStudentPhoto(
  studentId: string,
  bytes: Uint8Array,
  mime: StudentPhotoMime,
): Promise<UploadStudentPhotoResult> {
  const formData = new FormData();
  formData.append('studentId', studentId);
  formData.append(
    'file',
    new File([copyBytes(bytes)], `photo.${MIME_EXTENSIONS[mime]}`, { type: mime }),
  );

  let res: Response;
  try {
    res = await authFetch('/api/v1/students/photo/upload', {
      method: 'POST',
      body: formData,
    });
  } catch {
    return { ok: false, error: 'network_error', retryable: true };
  }

  if (res.status === 200) {
    let path: string | null = null;
    try {
      const body = (await res.json()) as { path?: unknown };
      if (typeof body.path === 'string' && body.path.length > 0) path = body.path;
    } catch {
      path = null;
    }
    if (!path) {
      return { ok: false, error: 'invalid_response', retryable: true };
    }

    try {
      if (db.localStudents && typeof db.localStudents.update === 'function') {
        await db.localStudents.update(studentId, {
          photo_path: path,
          pending_photo_bytes: undefined,
          pending_photo_mime: undefined,
        });
      }
    } catch {
      // The server has the photo; a local cache write failure must not undo that.
    }
    photoUrlCache.delete(path);
    return { ok: true, path };
  }

  const fallback = res.status === 403 ? 'demo_mode' : `http_${res.status}`;
  const error = await readErrorCode(res, fallback);
  const retryable = res.status >= 500;
  return { ok: false, error, retryable };
}

/**
 * Uploads every synced student row whose compressed photo is still pending.
 * Pending or rejected registrations are skipped until the next refresh/sync.
 * Never throws; a missing Dexie table (for example a mocked db in a unit test)
 * simply reports zero rows.
 */
export async function flushPendingStudentPhotos(): Promise<{ uploaded: number; failed: number }> {
  const result = { uploaded: 0, failed: 0 };
  try {
    const table = db?.localStudents;
    if (!table || typeof table.toArray !== 'function') return result;

    const rows = await table.toArray();
    for (const student of rows) {
      const bytes = student.pending_photo_bytes;
      if (
        student.sync_status !== 'synced' ||
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength === 0
      ) {
        continue;
      }
      const mime =
        student.pending_photo_mime ?? detectStudentPhotoMagicBytes(bytes)?.mime ?? 'image/jpeg';
      const upload = await uploadStudentPhoto(student.id, bytes, mime);
      if (upload.ok) {
        result.uploaded += 1;
      } else {
        result.failed += 1;
      }
    }
  } catch {
    // Offline, missing IndexedDB or a mocked db leaves the pending bytes untouched.
  }
  return result;
}

interface CachedPhotoUrl {
  signedUrl: string;
  expiresAt: number;
}

const photoUrlCache = new Map<string, CachedPhotoUrl>();

/** Clears the in-memory signed URL cache (used on center change and in tests). */
export function clearPhotoUrlCache(): void {
  photoUrlCache.clear();
}

/**
 * Returns a 60-second signed URL for a student photo, cached in memory for 45 seconds
 * so many rows on the register share one request. Returns null on any failure.
 */
export async function fetchStudentPhotoUrl(path: string): Promise<string | null> {
  if (!path) return null;

  const cached = photoUrlCache.get(path);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.signedUrl;
  }

  try {
    const res = await authFetch(
      `/api/v1/students/photo/signed-url?path=${encodeURIComponent(path)}`,
    );
    if (!res.ok) {
      photoUrlCache.delete(path);
      return null;
    }
    const body = (await res.json()) as { signedUrl?: unknown };
    if (typeof body.signedUrl !== 'string' || body.signedUrl.length === 0) {
      photoUrlCache.delete(path);
      return null;
    }
    photoUrlCache.set(path, {
      signedUrl: body.signedUrl,
      expiresAt: Date.now() + PHOTO_URL_CACHE_TTL_MS,
    });
    return body.signedUrl;
  } catch {
    return null;
  }
}
