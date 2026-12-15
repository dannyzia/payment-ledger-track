/**
 * Plan 024 §5 item 7, §7 step 8, §8.4 — student photo validation.
 *
 * The student photo is optional. It is stored in the private `student-photos`
 * bucket under `<center_id>/<student_id>.<ext>` and read through a 60-second
 * signed URL. Only JPEG, PNG and WebP are accepted; PDFs and every other
 * signature are refused.
 */

export const MAX_STUDENT_PHOTO_BYTES = 5 * 1024 * 1024;

export type StudentPhotoExt = 'jpg' | 'png' | 'webp';
export type StudentPhotoMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface StudentPhotoMagic {
  ext: StudentPhotoExt;
  mime: StudentPhotoMime;
}

export const ALLOWED_STUDENT_PHOTO_MIME_TYPES: readonly StudentPhotoMime[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

/**
 * Inspects leading binary bytes to determine the true photo type, defeating
 * MIME or extension spoofing. Accepts only JPEG, PNG and WebP.
 */
export function detectStudentPhotoMagicBytes(bytes: Uint8Array): StudentPhotoMagic | null {
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }

  return null;
}

export interface StudentPhotoUploadValidation {
  valid: boolean;
  error?: 'empty_file' | 'payload_too_large' | 'invalid_mime';
  statusCode?: 400 | 413 | 415;
}

/**
 * Pure validation helper for student photo uploads: size between 1 byte and
 * 5 MB, and only the three allowed image MIME types.
 */
export function validateStudentPhotoUpload(
  size: number,
  mime: string,
): StudentPhotoUploadValidation {
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: 'empty_file', statusCode: 400 };
  }
  if (size > MAX_STUDENT_PHOTO_BYTES) {
    return { valid: false, error: 'payload_too_large', statusCode: 413 };
  }
  if (!ALLOWED_STUDENT_PHOTO_MIME_TYPES.includes(mime as StudentPhotoMime)) {
    return { valid: false, error: 'invalid_mime', statusCode: 415 };
  }
  return { valid: true };
}

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const STUDENT_PHOTO_PATH_RE = new RegExp(`^${UUID_SOURCE}/${UUID_SOURCE}\\.(jpg|png|webp)$`, 'i');

/**
 * Accepts only `<uuid>/<uuid>.(jpg|png|webp)`. Rejects traversal sequences,
 * leading slashes, backslashes and null bytes.
 */
export function validateStudentPhotoPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (path.includes('..') || path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
    return false;
  }
  return STUDENT_PHOTO_PATH_RE.test(path);
}
