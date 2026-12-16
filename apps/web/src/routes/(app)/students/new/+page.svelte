<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import CouponHead from '$lib/ui/CouponHead.svelte';
  import { messages } from '$lib/i18n/messages';
  import { session } from '$lib/auth/session.svelte';
  import { saveLocalStudent } from '$lib/db/students';
  import { cachedFeeHeads, refreshFeeCatalog } from '$lib/fees/catalog';
  import { compressStudentPhoto, StudentPhotoError } from '$lib/fees/photo-client';
  import type { StudentPhotoMime } from '$lib/fees/photo-validation';
  import type { CachedFeeHead } from '$lib/db';

  /**
   * CLT-T-105 (plan 024 §7 step 10, §3.3): register a student.
   *
   * The save is local (Hard Rule 6): the student gets a client UUID at once and the roll
   * number arrives from the server on the next sync. The screen therefore never says
   * "saved" in a way that implies the roll number exists yet.
   *
   * CLT-T-111: the photo is optional and compressed on the device before save. The
   * compressed bytes stay on the local student row and upload after sync.
   */
  const labels = messages.students;

  function todayDhaka(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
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

  let name = $state('');
  let guardianName = $state('');
  let guardianPhone1 = $state('');
  let guardianPhone2 = $state('');
  let guardianWhatsapp = $state('');
  let guardianEmail = $state('');
  let guardianAddress = $state('');
  let enrolledOn = $state(todayDhaka());
  let planHeadId = $state('');
  let heads = $state<CachedFeeHead[]>([]);
  let saving = $state(false);
  let error = $state('');
  let savedRollPending = $state(false);
  let photoInput = $state<HTMLInputElement | null>(null);
  let photoPreviewUrl = $state<string | null>(null);
  let photoBytes = $state<Uint8Array | null>(null);
  let photoMime = $state<StudentPhotoMime | null>(null);
  let photoBusy = $state(false);
  let photoError = $state('');

  const planHeads = $derived(
    heads.filter((head) => head.kind === 'tuition' || head.kind === 'half'),
  );

  function clearPhotoPreview(): void {
    if (photoPreviewUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(photoPreviewUrl);
    }
    photoPreviewUrl = null;
  }

  onDestroy(clearPhotoPreview);

  async function handlePhotoSelect(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    photoError = '';
    clearPhotoPreview();
    photoBytes = null;
    photoMime = null;
    photoBusy = true;
    try {
      const compressed = await compressStudentPhoto(file);
      photoBytes = compressed.bytes;
      photoMime = compressed.mime;
      const copy = new Uint8Array(compressed.bytes.byteLength);
      copy.set(compressed.bytes);
      const previewBlob = new Blob([copy], { type: compressed.mime });
      photoPreviewUrl = URL.createObjectURL(previewBlob);
    } catch (cause) {
      photoError = photoErrorMessage(cause);
    } finally {
      photoBusy = false;
    }
  }

  function removePhoto(): void {
    clearPhotoPreview();
    photoBytes = null;
    photoMime = null;
    photoError = '';
    if (photoInput) photoInput.value = '';
  }

  onMount(() => {
    void (async () => {
      await refreshFeeCatalog();
      heads = await cachedFeeHeads();
    })();
  });

  async function handleSave(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = '';

    if (!session.user) {
      error = labels.sessionMissing;
      return;
    }
    if (!name.trim() || !guardianName.trim() || !guardianPhone1.trim()) {
      error = labels.requiredMissing;
      return;
    }

    saving = true;
    try {
      await saveLocalStudent({
        name,
        guardianName,
        guardianPhone1,
        guardianPhone2: guardianPhone2 || undefined,
        guardianWhatsapp: guardianWhatsapp || undefined,
        guardianEmail: guardianEmail || undefined,
        guardianAddress: guardianAddress || undefined,
        pendingPhotoBytes: photoBytes ?? undefined,
        pendingPhotoMime: photoMime ?? undefined,
        tuitionFeeHeadId: planHeadId || undefined,
        enrolledOn,
        centerId: session.user.centerId ?? undefined,
        userId: session.user.id,
      });
      savedRollPending = true;
      await goto('/students');
    } catch (cause) {
      error = cause instanceof Error ? cause.message : labels.saveFailed;
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head>
  <title>{labels.newTitle}</title>
</svelte:head>

<div class="p-6 max-w-3xl mx-auto w-full">
  <CouponHead tab={labels.tab} title={labels.newTitle} subtitle={labels.newSubtitle} />

  {#if error}
    <div class="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm">
      {error}
    </div>
  {/if}

  {#if savedRollPending}
    <div
      class="mb-4 p-3 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm"
    >
      {labels.savedPending}
    </div>
  {/if}

  <Card class="p-6">
    <form onsubmit={handleSave} class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div class="sm:col-span-2">
        <label for="student-name" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.name} *</label
        >
        <input
          id="student-name"
          type="text"
          required
          bind:value={name}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div class="sm:col-span-2">
        <p class="block text-xs font-semibold text-[var(--muted)] mb-1">{labels.photoLabel}</p>
        <div class="flex items-center gap-3">
          {#if photoPreviewUrl}
            <img
              src={photoPreviewUrl}
              alt={labels.photoPreviewAlt}
              class="h-16 w-16 rounded-lg object-cover border border-black/10 dark:border-white/10"
            />
          {:else}
            <div
              class="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-black/15 dark:border-white/15 px-1 text-center text-[10px] leading-tight text-[var(--muted)]"
            >
              {labels.photoLabel}
            </div>
          {/if}
          <div class="flex flex-wrap items-center gap-2">
            <label
              for="student-photo"
              class="inline-flex cursor-pointer items-center rounded-lg border border-black/10 dark:border-white/10 px-3 py-2 text-sm"
            >
              {photoBusy ? labels.photoPreparing : labels.photoChoose}
            </label>
            <input
              id="student-photo"
              bind:this={photoInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onchange={handlePhotoSelect}
              class="sr-only"
            />
            {#if photoPreviewUrl}
              <button
                type="button"
                onclick={removePhoto}
                class="text-sm text-[var(--muted)] underline"
              >
                {labels.photoRemove}
              </button>
            {/if}
          </div>
        </div>
        <p class="mt-1 text-xs text-[var(--muted)]">{labels.photoHint}</p>
        {#if photoError}
          <p class="mt-1 text-xs font-semibold text-rose-700">{photoError}</p>
        {/if}
      </div>

      <div>
        <label for="guardian-name" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianName} *</label
        >
        <input
          id="guardian-name"
          type="text"
          required
          bind:value={guardianName}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div>
        <label for="guardian-phone" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianPhone1} *</label
        >
        <input
          id="guardian-phone"
          type="tel"
          required
          inputmode="tel"
          bind:value={guardianPhone1}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div>
        <label for="guardian-phone2" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianPhone2}</label
        >
        <input
          id="guardian-phone2"
          type="tel"
          inputmode="tel"
          bind:value={guardianPhone2}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div>
        <label for="guardian-whatsapp" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianWhatsapp}</label
        >
        <input
          id="guardian-whatsapp"
          type="tel"
          inputmode="tel"
          bind:value={guardianWhatsapp}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div>
        <label for="guardian-email" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianEmail}</label
        >
        <input
          id="guardian-email"
          type="email"
          bind:value={guardianEmail}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        />
      </div>

      <div>
        <label for="enrolled-on" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.enrolledOn}</label
        >
        <input
          id="enrolled-on"
          type="date"
          required
          bind:value={enrolledOn}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
        />
      </div>

      <div class="sm:col-span-2">
        <label for="guardian-address" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.guardianAddress}</label
        >
        <textarea
          id="guardian-address"
          rows="2"
          bind:value={guardianAddress}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        ></textarea>
      </div>

      <div class="sm:col-span-2">
        <label for="plan-head" class="block text-xs font-semibold text-[var(--muted)] mb-1"
          >{labels.plan}</label
        >
        <select
          id="plan-head"
          bind:value={planHeadId}
          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
        >
          <option value="">{labels.planNone}</option>
          {#each planHeads as head (head.id)}
            <option value={head.id}>{head.name}</option>
          {/each}
        </select>
        <p class="mt-1 text-xs text-[var(--muted)]">{labels.planHint}</p>
      </div>

      <div class="sm:col-span-2 flex items-center justify-between gap-3 pt-2">
        <a href="/students" class="text-sm text-[var(--muted)] underline">{labels.cancel}</a>
        <Button variant="default" type="submit" disabled={saving || photoBusy}>
          {saving ? labels.saving : labels.save}
        </Button>
      </div>
    </form>
  </Card>
</div>
