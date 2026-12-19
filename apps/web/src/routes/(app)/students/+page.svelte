<script lang="ts">
  import { onMount } from 'svelte';
  import { liveQuery } from 'dexie';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import { db } from '$lib/db';
  import {
    filterLocalStudents,
    refreshStudentsFromServer,
    retryRejectedStudent,
  } from '$lib/db/students';
  import { cachedFeeHeads, refreshFeeCatalog } from '$lib/fees/catalog';
  import {
    compressStudentPhoto,
    fetchStudentPhotoUrl,
    flushPendingStudentPhotos,
    StudentPhotoError,
    uploadStudentPhoto,
    type UploadStudentPhotoResult,
  } from '$lib/fees/photo-client';
  import type { CachedFeeHead, LocalStudent } from '$lib/db';

  /**
   * CLT-T-105 (plan 024 §7 step 10): the student register.
   *
   * The list reads Dexie first, so it opens offline. A background refresh copies the
   * server's rows in, which is how a roll number assigned at sync replaces `#PENDING`.
   *
   * CLT-T-111: each row shows a 40x40 photo from a 60-second signed URL, or initials.
   * Pending photos upload after sync; a synced row can add or update its photo.
   */
  const labels = messages.students;
  const PENDING = '#PENDING';

  let query = $state('');
  let statusFilter = $state<'active' | 'all' | 'withdrawn'>('active');
  let allStudents = $state<LocalStudent[]>([]);
  const students = $derived(filterLocalStudents(allStudents, query));
  let heads = $state<CachedFeeHead[]>([]);
  let loading = $state(true);
  let retrying = $state<string | null>(null);
  let retryMessage = $state('');
  let photoUrls = $state<Record<string, { path: string; url: string }>>({});
  let photoBusyId = $state<string | null>(null);
  let photoFeedback = $state<{ studentId: string; message: string; isError: boolean } | null>(null);

  const visible = $derived(
    students.filter((student) => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'withdrawn') return student.status === 'withdrawn';
      return student.status !== 'withdrawn';
    }),
  );

  function headName(headId: string | undefined): string {
    if (!headId) return '—';
    return heads.find((head) => head.id === headId)?.name ?? '—';
  }

  function initials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    const letters = `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
    return letters || '?';
  }

  function hasPendingPhoto(student: LocalStudent): boolean {
    return (
      student.pending_photo_bytes instanceof Uint8Array &&
      student.pending_photo_bytes.byteLength > 0
    );
  }

  function clearStudentPhotoUrl(studentId: string): void {
    photoUrls = Object.fromEntries(Object.entries(photoUrls).filter(([id]) => id !== studentId));
  }

  async function ensurePhotoUrls(): Promise<void> {
    const rows = students.filter((student) => Boolean(student.photo_path));
    await Promise.all(
      rows.map(async (student) => {
        const path = student.photo_path;
        if (!path) return;
        const current = photoUrls[student.id];
        if (current && current.path === path) return;
        const url = await fetchStudentPhotoUrl(path);
        if (url) {
          photoUrls = { ...photoUrls, [student.id]: { path, url } };
        }
      }),
    );
  }

  function photoErrorMessage(cause: unknown): string {
    if (cause instanceof StudentPhotoError) {
      switch (cause.code) {
        case 'empty_file':
          return labels.photoEmpty;
        case 'payload_too_large':
          return labels.photoTooLarge;
        case 'invalid_mime':
          return labels.photoInvalid;
        case 'invalid_file_signature':
          return labels.photoInvalidSignature;
        default:
          return labels.photoCompressFailed;
      }
    }
    return labels.photoCompressFailed;
  }

  function uploadErrorMessage(result: Extract<UploadStudentPhotoResult, { ok: false }>): string {
    if (result.error === 'demo_mode') return labels.photoDemoBlocked;
    if (result.retryable) return labels.photoOffline;
    switch (result.error) {
      case 'empty_file':
        return labels.photoEmpty;
      case 'payload_too_large':
        return labels.photoTooLarge;
      case 'invalid_mime':
        return labels.photoInvalid;
      case 'invalid_file_signature':
        return labels.photoInvalidSignature;
      default:
        return labels.photoUploadFailed;
    }
  }

  async function pickPhoto(student: LocalStudent, event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    photoFeedback = null;
    photoBusyId = student.id;
    try {
      const compressed = await compressStudentPhoto(file);
      const result = await uploadStudentPhoto(student.id, compressed.bytes, compressed.mime);
      if (result.ok) {
        photoFeedback = {
          studentId: student.id,
          message: labels.photoUploaded,
          isError: false,
        };
        clearStudentPhotoUrl(student.id);
      } else {
        photoFeedback = {
          studentId: student.id,
          message: uploadErrorMessage(result),
          isError: true,
        };
      }
    } catch (cause) {
      photoFeedback = {
        studentId: student.id,
        message: photoErrorMessage(cause),
        isError: true,
      };
    } finally {
      photoBusyId = null;
    }
  }

  async function retry(studentId: string): Promise<void> {
    retrying = studentId;
    retryMessage = '';
    try {
      const queued = await retryRejectedStudent(studentId);
      retryMessage = queued ? labels.retryQueued : labels.rejectedUnknown;
    } finally {
      retrying = null;
    }
  }

  onMount(() => {
    // CLT-T-156: a live Query keeps the list in step with sync. When push assigns the
    // roll number (or pull writes a synced student), the row updates in place.
    const sub = liveQuery(() => db.localStudents.toArray()).subscribe({
      next: (rows) => {
        allStudents = rows;
        loading = false;
        void ensurePhotoUrls();
      },
      error: () => {
        loading = false;
      },
    });
    void (async () => {
      heads = await cachedFeeHeads();
      // Online-only top-up: one failure is offline, not an error the user must act on.
      await Promise.all([refreshFeeCatalog(), refreshStudentsFromServer()]);
      // CLT-T-111: photos saved offline upload once their student rows are synced.
      await flushPendingStudentPhotos();
      heads = await cachedFeeHeads();
    })();
    return () => sub.unsubscribe();
  });
</script>

<svelte:head>
  <title>{labels.pageTitle}</title>
</svelte:head>

<div class="p-6 max-w-4xl mx-auto w-full">
  <CouponHead tab={labels.tab} title={labels.pageTitle} subtitle={labels.pageSubtitle} />

  <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div class="flex flex-1 flex-col gap-2 sm:flex-row">
      <div class="flex-1">
        <label for="student-search" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.search}</label
        >
        <input
          id="student-search"
          type="search"
          bind:value={query}
          placeholder={labels.searchPlaceholder}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>
      <div>
        <label for="student-status" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.status}</label
        >
        <select
          id="student-status"
          bind:value={statusFilter}
          class="px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="active">{labels.statusActive}</option>
          <option value="withdrawn">{labels.statusWithdrawn}</option>
          <option value="all">{labels.statusAll}</option>
        </select>
      </div>
    </div>
    <a href="/students/new" class="shrink-0">
      <Button variant="default">{labels.register}</Button>
    </a>
  </div>

  <Card class="p-0 overflow-hidden">
    {#if loading}
      <p class="p-6 text-sm text-[var(--muted)]">{labels.loading}</p>
    {:else if visible.length === 0}
      <p class="p-6 text-sm text-[var(--muted)]">{labels.empty}</p>
    {:else}
      <ul class="divide-y divide-black/5">
        {#each visible as student (student.id)}
          <li class="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div class="flex min-w-0 items-start gap-3">
              <div class="relative h-10 w-10 shrink-0">
                {#if photoUrls[student.id]?.url}
                  <img
                    src={photoUrls[student.id]?.url ?? ''}
                    alt={`${labels.photoAlt}: ${student.name}`}
                    class="h-10 w-10 rounded-full object-cover border border-black/10 dark:border-white/10"
                    onerror={() => clearStudentPhotoUrl(student.id)}
                  />
                {:else}
                  <span
                    aria-hidden="true"
                    class="flex h-10 w-10 items-center justify-center rounded-full bg-black/5 dark:bg-white/10 text-xs font-semibold text-[var(--muted)]"
                  >
                    {initials(student.name)}
                  </span>
                {/if}
              </div>
              <div class="min-w-0">
                <p class="font-semibold text-[var(--ink)] truncate">{student.name}</p>
                <p class="text-xs text-[var(--muted)]">
                  <span class="font-mono">{student.roll_no ?? PENDING}</span>
                  · {student.guardian_name} · {student.guardian_phone_1}
                </p>
                <p class="text-xs text-[var(--muted)]">
                  {headName(student.tuition_fee_head_id)}
                  {#if student.status === 'withdrawn'}· {labels.statusWithdrawn}{/if}
                </p>
                {#if student.sync_status === 'rejected'}
                  <p class="text-xs font-semibold text-rose-700">
                    {labels.rejected}: {student.sync_rejection_reason ?? labels.rejectedUnknown}
                  </p>
                {/if}
                {#if hasPendingPhoto(student)}
                  <p
                    class="mt-1 inline-flex items-center rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-700"
                  >
                    {labels.photoPendingBadge}
                  </p>
                {/if}
                {#if photoFeedback?.studentId === student.id}
                  <p
                    class={photoFeedback.isError
                      ? 'mt-1 text-xs font-semibold text-rose-700'
                      : 'mt-1 text-xs font-semibold text-green-700'}
                  >
                    {photoFeedback.message}
                  </p>
                {/if}
              </div>
            </div>
            <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
              {#if student.sync_status === 'synced' && student.status !== 'withdrawn'}
                <label
                  class="inline-flex cursor-pointer items-center rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs font-medium"
                >
                  <span>
                    {photoBusyId === student.id
                      ? labels.photoUploading
                      : student.photo_path
                        ? labels.updatePhoto
                        : labels.addPhoto}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    class="sr-only"
                    disabled={photoBusyId === student.id}
                    onchange={(event) => void pickPhoto(student, event)}
                  />
                </label>
              {/if}
              {#if student.sync_status === 'rejected'}
                <Button
                  variant="default"
                  onclick={() => void retry(student.id)}
                  disabled={retrying === student.id}
                >
                  {labels.retry}
                </Button>
              {:else if student.status !== 'withdrawn'}
                <a href={`/entries/new?student=${student.id}`} class="shrink-0">
                  <Button variant="default">{labels.takeFee}</Button>
                </a>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </Card>

  {#if retryMessage}
    <p class="mt-4 text-center text-xs text-[var(--muted)]">{retryMessage}</p>
  {/if}

  {#if session.user?.centerCode}
    <p class="mt-4 text-center text-xs text-[var(--muted)]">
      {labels.centerHint}: {session.user.centerCode}
    </p>
  {/if}
</div>
