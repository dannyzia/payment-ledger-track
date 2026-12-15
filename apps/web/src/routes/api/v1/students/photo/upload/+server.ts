import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext, requireRole } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { looseFrom } from '$lib/server/loose-db';
import { feesRpc } from '$lib/server/fees-rpc';
import { demoBlockedResponse, isDemoMode } from '$lib/demo';
import {
  MAX_STUDENT_PHOTO_BYTES,
  detectStudentPhotoMagicBytes,
  validateStudentPhotoUpload,
} from '$lib/fees/photo-validation';

/**
 * POST /api/v1/students/photo/upload — upload an optional student photo
 * (plan 024 §8.4). Private `student-photos` bucket, 5 MB limit, image magic
 * bytes only. The photo path is persisted through `admin_manage_student` so
 * audit_log records the change in the same database transaction.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  if (isDemoMode()) return demoBlockedResponse('upload');
  requireRole(caller, ['staff', 'admin', 'owner']);

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  // Fast-fail before reading a large body into memory. Allow multipart framing
  // overhead on top of the 5 MB file limit so a valid near-limit upload is not refused.
  const contentLength = event.request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_STUDENT_PHOTO_BYTES + 64 * 1024) {
    return new Response(
      JSON.stringify({ error: 'payload_too_large', message: 'File exceeds 5 MB limit' }),
      { status: 413 },
    );
  }

  let formData: FormData;
  try {
    formData = await event.request.formData();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_form_data' }), { status: 400 });
  }

  const studentId = formData.get('studentId');
  if (typeof studentId !== 'string' || !UUID_RE.test(studentId)) {
    return new Response(JSON.stringify({ error: 'invalid_student_id' }), { status: 400 });
  }

  const file = formData.get('file');
  if (!file || !(file instanceof File)) {
    return new Response(JSON.stringify({ error: 'missing_file' }), { status: 400 });
  }

  const validation = validateStudentPhotoUpload(file.size, file.type);
  if (!validation.valid) {
    const extra =
      validation.error === 'payload_too_large' ? { message: 'File exceeds 5 MB limit' } : {};
    return new Response(JSON.stringify({ error: validation.error, ...extra }), {
      status: validation.statusCode ?? 400,
    });
  }

  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const magic = detectStudentPhotoMagicBytes(bytes);
  if (!magic) {
    return new Response(
      JSON.stringify({
        error: 'invalid_file_signature',
        message: 'Binary signature does not match allowed types (JPEG, PNG, WebP)',
      }),
      { status: 415 },
    );
  }

  const supabase = getServiceSupabase();

  // Verify the student belongs to the caller's center before any Storage call.
  const { data: student, error: studentError } = await looseFrom(supabase, 'students')
    .select('id')
    .eq('id', studentId)
    .eq('center_id', centerId)
    .maybeSingle();
  if (studentError || !student) {
    return new Response(JSON.stringify({ error: 'student_not_found' }), { status: 404 });
  }

  // Ensure the private photo bucket exists.
  const { data: bucket } = await supabase.storage.getBucket('student-photos');
  if (!bucket) {
    await supabase.storage.createBucket('student-photos', { public: false });
  }

  const path = `${centerId}/${studentId}.${magic.ext}`;
  const { error: uploadError } = await supabase.storage
    .from('student-photos')
    .upload(path, arrayBuffer, {
      contentType: magic.mime,
      upsert: true,
    });
  if (uploadError) {
    return new Response(JSON.stringify({ error: uploadError.message }), { status: 500 });
  }

  const { error: rpcError } = await feesRpc(supabase)('admin_manage_student', {
    p_actor_id: caller.userId,
    p_center_id: centerId,
    p_action: 'set_photo',
    p_student_id: studentId,
    p_payload: { photoPath: path },
  });
  if (rpcError) {
    return new Response(JSON.stringify({ error: rpcError.message }), { status: 500 });
  }

  return new Response(JSON.stringify({ path }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
