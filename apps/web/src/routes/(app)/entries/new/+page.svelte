<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Chip from '$lib/ui/Chip.svelte';
  import SyncIndicator from '$lib/ui/SyncIndicator.svelte';
  import ReceiptBreakdown from '$lib/ui/ReceiptBreakdown.svelte';
  import DuplicateWarning from '$lib/ui/DuplicateWarning.svelte';
  import StudentPicker from '$lib/ui/StudentPicker.svelte';
  import { messages } from '$lib/i18n/messages';
  import { resolveEffectiveRateProfile, getMaxKnownRateVersion } from '$lib/db/rates';
  import { saveLocalEntry, checkDuplicate } from '$lib/db/entries';
  import { getLocalStudent } from '$lib/db/students';
  import {
    cachedFeeHeads,
    cachedHeadRates,
    headRateFor,
    refreshFeeCatalog,
  } from '$lib/fees/catalog';
  import { headRequiresPeriodMonth, resolveFeeSnapshot } from '$lib/fees/fee-snapshot';
  import { findDuplicateFeeEntry, periodStartFor } from '$lib/fees/duplicates';
  import {
    db,
    type CachedFeeHead,
    type CachedFeeHeadRate,
    type CachedPaymentMethod,
    type CachedRateProfile,
    type LocalStudent,
  } from '$lib/db';
  import { session } from '$lib/auth/session.svelte';
  import { todayDhakaDate } from '$lib/dues/state';
  import { calculateEntry, DeductionsExceedGrossError, mulBp, type RateSnapshot } from '@clt/calc';
  import { parseBdtToPoisha, formatPoishaToBdt } from '@clt/shared';

  /**
   * CLT-T-105 (plan 024 §3.4, §7 step 10): `Fee payment` mode turns the ordinary entry
   * into a student fee. The student and head give the amount, VAT and commission; the
   * method still gives the charge. The save, sync, void and supersede paths are unchanged.
   */
  const studentLabels = messages.students;

  // Form State initialized to Asia/Dhaka current date (PRD §8.1)
  let entryDate = $state(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date()),
  );
  let customerName = $state('');
  let subQty = $state(1);
  let subDescription = $state('');
  let grossInput = $state('');
  let selectedMethodId = $state<string>(''); // Method UUID
  let txnRef = $state('');
  let manualVatInput = $state('');
  let isVatOverridden = $state(false);
  let vatOverrideMode = $state<'amount' | 'percent'>('amount');
  let vatOverrideAmountInput = $state('');
  let vatOverridePercentInput = $state('');
  let vatOverrideReason = $state('Counter override');
  let notes = $state('');

  // Presentation derivation for the coupon-head date flag (visual only — no save logic).
  let dateFlag = $derived.by(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entryDate);
    if (!m) return null;
    const mon = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))),
    );
    return { mon: mon.toUpperCase(), day: m[3] };
  });

  // Honest serial preview: the display shape with no invented number — the real
  // serial is allocated per centre server-side at sync time.
  let serialPreview = $derived.by(() => {
    const code = session.user?.centerCode;
    const ym = entryDate.slice(0, 7).replace('-', '');
    return code ? `E-${code}-${ym}-······` : '#LOCAL-······';
  });

  // Operational State
  let methods = $state<CachedPaymentMethod[]>([]);
  let activeProfile = $state<CachedRateProfile | null>(null);
  let latestRateVersion = $state<number>(1);
  let isSaving = $state(false);
  let duplicateVisible = $state(false);
  let isMonthClosed = $state(false);
  let saveSuccessMessage = $state('');
  let saveErrorMessage = $state('');
  let txnRefError = $state('');

  // Fee mode state (CLT-T-105)
  let feeMode = $state(false);
  let selectedStudent = $state<LocalStudent | null>(null);
  let feeHeads = $state<CachedFeeHead[]>([]);
  let feeHeadRates = $state<CachedFeeHeadRate[]>([]);
  let selectedHeadId = $state('');
  let periodMonth = $state(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date()).slice(0, 7) +
      '-01',
  );
  let overrideReason = $state('');
  let feeAmountTouched = $state(false);
  let feeDuplicateVisible = $state(false);
  /** Which half of the month a half-monthly head pays for (CLT-D-044). */
  let periodHalf = $state<'first' | 'second'>('first');

  // Supersede Mode State (S07)
  let supersedingOriginalId = $state<string | null>(null);
  let supersedingOriginalBadge = $state<string | null>(null);
  /** The fee identity of the entry being corrected; a supersede keeps it unchanged. */
  let supersedingOriginalFee = $state<{
    student_id?: string | undefined;
    fee_head_id?: string | undefined;
    period_month?: string | undefined;
  } | null>(null);
  let requireExplicitMethodSelection = $state(false);
  let unavailableSupersedeMethodWarning = $state('');

  // Computed selected method record
  let selectedHead = $derived(feeHeads.find((head) => head.id === selectedHeadId) ?? null);
  let selectedHeadRate = $derived(
    selectedHeadId ? headRateFor(feeHeadRates, selectedHeadId) : null,
  );
  let requiresPeriodMonth = $derived(
    selectedHead ? headRequiresPeriodMonth(selectedHead.kind) : false,
  );
  /** CLT-D-062: in fixed (manual) VAT mode, collected Gross = Base + VAT. */
  function feeScheduledGross(rate: CachedFeeHeadRate): bigint {
    const base = BigInt(rate.amount_poisha);
    return rate.vat_mode === 'manual' ? base + BigInt(rate.vat_poisha) : base;
  }
  let scheduledPoisha = $derived(selectedHeadRate ? feeScheduledGross(selectedHeadRate) : 0n);

  function bdtFromPoisha(poisha: bigint): string {
    const taka = poisha / 100n;
    const rem = poisha % 100n;
    return `${taka.toString()}.${rem.toString().padStart(2, '0')}`;
  }

  function applyHeadAmount(): void {
    if (!selectedHeadRate) return;
    if (!feeAmountTouched) grossInput = bdtFromPoisha(feeScheduledGross(selectedHeadRate));
  }

  function buildProfileSnapshot(
    profile: CachedRateProfile,
    methodRate: CachedRateProfile['method_rates'][string],
  ): RateSnapshot {
    const commissionMode = profile.commission_mode ?? 'percent';
    const chargeMode = methodRate.charge_mode ?? 'percent';
    return {
      rateProfileId: profile.id,
      version: profile.version,
      engineVersion: 1,
      vat: {
        mode: profile.vat_mode,
        bp: profile.vat_bp ?? 0,
      },
      commission:
        commissionMode === 'fixed'
          ? {
              mode: 'fixed' as const,
              bp: 0,
              fixedPoisha: String(profile.commission_poisha ?? '0'),
              base: profile.commission_base,
            }
          : { bp: profile.commission_bp, base: profile.commission_base },
      chargeBp: chargeMode === 'fixed' ? 0 : methodRate.fee_bp,
      ...(chargeMode === 'fixed'
        ? {
            chargeMode: 'fixed' as const,
            chargeFixedPoisha: String(methodRate.charge_poisha ?? '0'),
          }
        : {}),
      chargesBorneBy: methodRate.charges_borne_by,
      rounding: 'half_up',
    };
  }

  function handleStudentSelect(student: LocalStudent): void {
    selectedStudent = student;
    customerName = student.name;
    feeMode = true;
    feeAmountTouched = false;
    const plan = student.tuition_fee_head_id;
    if (plan && feeHeads.some((head) => head.id === plan)) {
      selectedHeadId = plan;
    } else if (!selectedHeadId) {
      const tuition = feeHeads.find((head) => head.kind === 'tuition');
      if (tuition) selectedHeadId = tuition.id;
    }
    applyHeadAmount();
    void checkFeeDuplicate();
  }

  async function checkFeeDuplicate(): Promise<void> {
    if (!feeMode || !selectedStudent || !selectedHead) {
      feeDuplicateVisible = false;
      return;
    }
    const rows = await db.entries.toArray();
    feeDuplicateVisible =
      findDuplicateFeeEntry(rows, {
        studentId: selectedStudent.id,
        headId: selectedHead.id,
        headKind: selectedHead.kind,
        periodMonth: requiresPeriodMonth ? periodMonth : null,
      }) !== null;
  }

  /** A head decides the period shape: none, a month, or a half of the month. */
  function handleHeadChange(): void {
    const head = feeHeads.find((row) => row.id === selectedHeadId);
    periodMonth =
      periodStartFor(head?.kind ?? 'tuition', periodMonth.slice(0, 7), periodHalf) ?? periodMonth;
    feeAmountTouched = false;
    applyHeadAmount();
    void checkFeeDuplicate();
  }

  function handleHalfChange(): void {
    periodMonth = periodStartFor('half', periodMonth.slice(0, 7), periodHalf) ?? periodMonth;
    void checkFeeDuplicate();
  }

  let currentMethod = $derived(methods.find((m) => m.id === selectedMethodId));
  let requiresTxnRef = $derived(currentMethod?.requires_txn_ref ?? false);

  // CLT-R-026: only offer methods the active profile can price. Offering a
  // cached method the profile has no rate for makes an unpriceable chip the
  // default selection and leaves Save disabled behind "Selected payment method
  // is not configured in the active rate profile".
  let selectableMethods = $derived(
    activeProfile
      ? methods.filter((m) => activeProfile!.method_rates[m.id] !== undefined)
      : methods,
  );

  // Keep the selection on a priceable method, adopting the first configured one
  // when the previous default was stale or is not configured for this date.
  // Never overwrite explicit selection requirement when superseding an entry
  // whose original payment method is no longer available.
  $effect(() => {
    if (requireExplicitMethodSelection) return;
    const available = selectableMethods;
    if (available.length > 0 && !available.some((m) => m.id === selectedMethodId)) {
      selectedMethodId = available[0].id;
    }
  });

  // Historical Rate Difference Notice
  let hasRateDeviation = $derived(
    activeProfile !== null && activeProfile.version !== latestRateVersion,
  );

  async function loadInitialContext() {
    // 1. Load active payment methods with memory filter to avoid IndexedDB boolean key bugs
    const allMethods = await db.methods.orderBy('display_order').toArray();
    methods = allMethods.filter((m) => m.active);

    const supersedeId =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('supersede')
        : null;

    if (!supersedeId && methods.length > 0 && !selectedMethodId) {
      selectedMethodId = methods[0].id;
    }

    // 2. Resolve latest watermark version
    latestRateVersion = await getMaxKnownRateVersion();

    // 3. Resolve profile for selected date
    await updateProfileForDate();

    // CLT-T-105: the fee catalog, so a fee entry can be priced offline.
    await refreshFeeCatalog();
    feeHeads = await cachedFeeHeads();
    if (activeProfile) feeHeadRates = await cachedHeadRates(activeProfile.id);

    // `?student=<id>` opens the form ready for that student's fee (from /students).
    const searchParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const studentParam = searchParams?.get('student') ?? null;
    if (studentParam) {
      const student = await getLocalStudent(studentParam);
      if (student) handleStudentSelect(student);
    }

    // Plan 025 §5.4: /pending hands off `studentId`, `feeHeadId` and `periodMonth`.
    // Pre-fill Fee Payment mode, head, month and scheduled amount cleanly.
    if (!supersedeId && searchParams) {
      const prefillStudentId = searchParams.get('studentId');
      const prefillHeadId = searchParams.get('feeHeadId');
      const prefillPeriod = searchParams.get('periodMonth');
      const prefillDueId = searchParams.get('dueId');
      const prefillHalfParam = searchParams.get('periodHalf');
      if (prefillStudentId) {
        const student = await getLocalStudent(prefillStudentId);
        if (student) {
          handleStudentSelect(student);
          feeMode = true;
          if (prefillHeadId && feeHeads.some((head) => head.id === prefillHeadId)) {
            selectedHeadId = prefillHeadId;
            feeAmountTouched = false;
          }
          const head = feeHeads.find((item) => item.id === selectedHeadId);
          if (prefillPeriod && /^\d{4}-(0[1-9]|1[0-2])/.test(prefillPeriod)) {
            const month = prefillPeriod.slice(0, 7);
            const kind = head?.kind ?? 'tuition';
            let half: 'first' | 'second';
            if (prefillHalfParam === 'first' || prefillHalfParam === 'second') {
              half = prefillHalfParam;
            } else if (prefillPeriod.endsWith('-16')) {
              half = 'second';
            } else if (kind === 'half' && prefillDueId) {
              const today = todayDhakaDate();
              const day = Number(today.slice(8, 10));
              half = today.slice(0, 7) === month && day >= 16 ? 'second' : 'first';
            } else {
              half = 'first';
            }
            periodHalf = half;
            periodMonth = periodStartFor(kind, month, periodHalf) ?? periodMonth;
          }
          feeAmountTouched = false;
          applyHeadAmount();
          void checkFeeDuplicate();
        }
      }
    }

    // 4. Check for ?supersede=<id> query parameter
    if (supersedeId) {
      const orig = await db.entries.get(supersedeId);
      if (orig && orig.status === 'active') {
        supersedingOriginalId = orig.id;
        supersedingOriginalBadge = orig.local_id || orig.id.substring(0, 8);
        supersedingOriginalFee = orig.student_id
          ? {
              student_id: orig.student_id,
              fee_head_id: orig.fee_head_id,
              period_month: orig.period_month,
            }
          : null;
        entryDate = orig.entry_date;
        customerName = orig.customer_name;
        subQty = Math.max(1, orig.sub_qty);
        subDescription = orig.sub_description ?? '';

        // Pure integer derivation without floating point conversions (Rule 2)
        const gp = BigInt(orig.gross_poisha);
        const gTaka = gp / 100n;
        const gRem = gp % 100n;
        grossInput = `${gTaka.toString()}.${gRem.toString().padStart(2, '0')}`;

        const vatSource = orig.vat_input_poisha ?? orig.vat_poisha;
        if (vatSource && BigInt(vatSource) > 0n) {
          const vp = BigInt(vatSource);
          const vTaka = vp / 100n;
          const vRem = vp % 100n;
          manualVatInput = `${vTaka.toString()}.${vRem.toString().padStart(2, '0')}`;
        }

        if (orig.vat_override_poisha && BigInt(orig.vat_override_poisha) > 0n) {
          isVatOverridden = true;
          vatOverrideMode = 'amount';
          const vp = BigInt(orig.vat_override_poisha);
          const vTaka = vp / 100n;
          const vRem = vp % 100n;
          vatOverrideAmountInput = `${vTaka.toString()}.${vRem.toString().padStart(2, '0')}`;
          vatOverrideReason = orig.vat_override_reason ?? 'Counter override';
        }

        txnRef = orig.txn_ref ?? '';
        notes = orig.notes
          ? `[Supersedes ${supersedingOriginalBadge}] ${orig.notes}`
          : `[Supersedes ${supersedingOriginalBadge}]`;
        await updateProfileForDate();

        // A fee entry keeps its student, head and period through a correction. The
        // server copies them too, so a replacement can never lose the fee link.
        if (orig.student_id && orig.fee_head_id) {
          feeMode = true;
          selectedStudent = (await getLocalStudent(orig.student_id)) ?? null;
          selectedHeadId = orig.fee_head_id;
          periodMonth = orig.period_month ?? periodMonth;
          periodHalf = orig.period_month?.endsWith('-16') ? 'second' : 'first';
          overrideReason = orig.fee_amount_override_reason ?? '';
          feeAmountTouched = true;
        }

        const origMethod = allMethods.find((m) => m.id === orig.method_id);
        const isMethodActive = Boolean(origMethod && origMethod.active);
        const isMethodConfigured =
          !activeProfile || activeProfile.method_rates[orig.method_id] !== undefined;

        if (isMethodActive && isMethodConfigured) {
          selectedMethodId = orig.method_id;
          requireExplicitMethodSelection = false;
          unavailableSupersedeMethodWarning = '';
        } else {
          const methodLabel = origMethod?.name ?? orig.method_id;
          requireExplicitMethodSelection = true;
          selectedMethodId = '';
          unavailableSupersedeMethodWarning = !isMethodActive
            ? `Original payment method "${methodLabel}" is no longer active. Please pick an active replacement payment method before saving.`
            : `Original payment method "${methodLabel}" is not configured for ${orig.entry_date}. Please pick an active replacement payment method before saving.`;
        }
      } else if (orig && orig.status !== 'active') {
        saveErrorMessage = 'Cannot supersede transaction that is already voided or superseded.';
      }
    }
  }

  async function updateProfileForDate() {
    if (!entryDate || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return;

    activeProfile = await resolveEffectiveRateProfile(entryDate);
    if (activeProfile) {
      feeHeadRates = await cachedHeadRates(activeProfile.id);
      applyHeadAmount();
    }

    // Verify month closed status
    const monthPrefix = entryDate.slice(0, 7) + '-01';
    const closeRow = await db.monthCloses.get(monthPrefix);
    isMonthClosed = closeRow?.status === 'closed';

    await triggerDuplicateCheck();
  }

  // Pure derived Gross input validation (no state mutation inside derived)
  let grossInputError = $derived.by(() => {
    if (!grossInput.trim()) return '';
    if (grossInput.includes('.') && grossInput.split('.')[1].length > 2) {
      return 'Maximum 2 decimal digits allowed.';
    }
    try {
      parseBdtToPoisha(grossInput);
      return '';
    } catch {
      return 'Invalid amount format.';
    }
  });

  let grossPoisha = $derived.by(() => {
    if (!grossInput.trim() || !!grossInputError) return 0n;
    try {
      return parseBdtToPoisha(grossInput);
    } catch {
      return 0n;
    }
  });

  let manualVatPoisha = $derived.by(() => {
    if (!manualVatInput.trim()) return 0n;
    try {
      return parseBdtToPoisha(manualVatInput);
    } catch {
      return 0n;
    }
  });

  let vatOverrideError = $derived.by(() => {
    if (!isVatOverridden || activeProfile?.vat_mode === 'manual') return '';
    if (vatOverrideMode === 'amount') {
      if (!vatOverrideAmountInput.trim()) return '';
      if (vatOverrideAmountInput.includes('.') && vatOverrideAmountInput.split('.')[1].length > 2) {
        return 'Maximum 2 decimal digits allowed for VAT amount.';
      }
      try {
        const p = parseBdtToPoisha(vatOverrideAmountInput);
        if (p < 0n) return 'VAT amount cannot be negative.';
        if (grossPoisha > 0n && p > grossPoisha) return 'VAT override cannot exceed gross amount.';
        return '';
      } catch {
        return 'Invalid VAT amount format.';
      }
    } else {
      if (!vatOverridePercentInput.trim()) return '';
      const num = Number(vatOverridePercentInput);
      if (isNaN(num) || num < 0) return 'Invalid VAT percentage.';
      if (num > 100) return 'VAT percentage cannot exceed 100%.';
      return '';
    }
  });

  let vatOverridePoisha = $derived.by(() => {
    if (!isVatOverridden || activeProfile?.vat_mode === 'manual' || !!vatOverrideError) {
      return undefined;
    }
    if (vatOverrideMode === 'amount') {
      if (!vatOverrideAmountInput.trim()) return undefined;
      try {
        return parseBdtToPoisha(vatOverrideAmountInput);
      } catch {
        return undefined;
      }
    } else {
      if (!vatOverridePercentInput.trim()) return undefined;
      const num = Number(vatOverridePercentInput);
      if (isNaN(num) || num < 0 || num > 100) return undefined;
      const bp = Math.round(num * 100);
      return mulBp(grossPoisha, bp);
    }
  });

  let feeAmountDiffers = $derived(feeMode && grossPoisha !== scheduledPoisha);

  // The snapshot a fee entry stores: the head's VAT and commission, the method's charge.
  let feeResolved = $derived.by(() => {
    if (!feeMode || !activeProfile || !selectedHeadRate) return null;
    const methodRate = activeProfile.method_rates[selectedMethodId];
    if (!methodRate) return null;
    try {
      return resolveFeeSnapshot({
        profile: {
          id: activeProfile.id,
          version: activeProfile.version,
          commission_base: activeProfile.commission_base,
        },
        headRate: selectedHeadRate,
        methodRate,
        ...(feeAmountTouched && grossPoisha > 0n ? { grossPoisha } : {}),
      });
    } catch {
      return null;
    }
  });

  // Pure derived Authoritative Calculation via packages/calc (Rule 3)
  let calculationState = $derived.by(() => {
    if (!activeProfile || !selectedMethodId || grossPoisha <= 0n) {
      return {
        grossPoisha: 0n,
        vatPoisha: 0n,
        commissionPoisha: 0n,
        chargePoisha: 0n,
        businessChargePoisha: 0n,
        customerChargePoisha: 0n,
        netAfterDeductionsPoisha: 0n,
        error: '',
      };
    }

    const methodRate = activeProfile.method_rates[selectedMethodId];
    if (!methodRate) {
      return {
        grossPoisha,
        vatPoisha: 0n,
        commissionPoisha: 0n,
        chargePoisha: 0n,
        businessChargePoisha: 0n,
        customerChargePoisha: 0n,
        netAfterDeductionsPoisha: 0n,
        error: 'Selected payment method is not configured in the active rate profile.',
      };
    }

    // CLT-T-105: a fee entry is priced from the head, not from the profile defaults.
    if (feeMode) {
      const resolved = feeResolved;
      if (!resolved) {
        return {
          grossPoisha,
          vatPoisha: 0n,
          commissionPoisha: 0n,
          chargePoisha: 0n,
          businessChargePoisha: 0n,
          customerChargePoisha: 0n,
          netAfterDeductionsPoisha: 0n,
          error: studentLabels.missingHeadRate,
        };
      }
      try {
        const res = calculateEntry({
          grossPoisha: resolved.grossPoisha,
          snapshot: resolved.snapshot,
          vatInputPoisha: resolved.vatInputPoisha,
        });
        return { ...res, error: '' };
      } catch (e) {
        const msg =
          e instanceof DeductionsExceedGrossError
            ? 'Total deductions (VAT + Commission + Provider Fee) exceed gross collected. Net cannot be negative.'
            : e instanceof Error
              ? e.message
              : 'Calculation error';
        return {
          grossPoisha,
          vatPoisha: 0n,
          commissionPoisha: 0n,
          chargePoisha: 0n,
          businessChargePoisha: 0n,
          customerChargePoisha: 0n,
          netAfterDeductionsPoisha: 0n,
          error: msg,
        };
      }
    }

    const snapshot: RateSnapshot = buildProfileSnapshot(activeProfile, methodRate);

    const isOverrideActive =
      activeProfile.vat_mode !== 'manual' && isVatOverridden && vatOverridePoisha !== undefined;

    try {
      const res = calculateEntry({
        grossPoisha,
        snapshot,
        vatInputPoisha: activeProfile.vat_mode === 'manual' ? manualVatPoisha : undefined,
        vatOverridePoisha: isOverrideActive ? vatOverridePoisha : undefined,
        vatOverrideReason: isOverrideActive
          ? vatOverrideReason.trim() || 'Counter override'
          : undefined,
      });
      return { ...res, error: '' };
    } catch (e) {
      const msg =
        e instanceof DeductionsExceedGrossError
          ? 'Total deductions (VAT + Commission + Provider Fee) exceed gross collected. Net cannot be negative.'
          : e instanceof Error
            ? e.message
            : 'Calculation error';
      return {
        grossPoisha,
        vatPoisha: 0n,
        commissionPoisha: 0n,
        chargePoisha: 0n,
        businessChargePoisha: 0n,
        customerChargePoisha: 0n,
        netAfterDeductionsPoisha: 0n,
        error: msg,
      };
    }
  });

  let calculated = $derived(calculationState);
  let calculationError = $derived(calculationState.error);

  // The snapshot shown on the receipt card follows the fee snapshot in fee mode and
  // the profile snapshot otherwise, so fixed and percent rates both label correctly.
  let displaySnapshot = $derived.by<RateSnapshot | null>(() => {
    if (feeMode) return feeResolved?.snapshot ?? null;
    if (!activeProfile || !selectedMethodId) return null;
    const methodRate = activeProfile.method_rates[selectedMethodId];
    if (!methodRate) return null;
    return buildProfileSnapshot(activeProfile, methodRate);
  });

  async function triggerDuplicateCheck() {
    if (customerName.trim() && grossPoisha > 0n && selectedMethodId) {
      duplicateVisible = await checkDuplicate({
        entryDate,
        methodId: selectedMethodId,
        txnRef: txnRef.trim() || undefined,
        customerName: customerName.trim(),
        grossPoisha,
        excludeEntryId: supersedingOriginalId ?? undefined,
      });
    } else {
      duplicateVisible = false;
    }
  }

  async function handleLocalSave(e: SubmitEvent) {
    e.preventDefault();
    saveErrorMessage = '';
    txnRefError = '';

    if (!session.user) {
      saveErrorMessage = 'User session is not available. Please log in.';
      return;
    }
    if (!activeProfile) {
      saveErrorMessage = 'No active rate profile found for this date. Cannot record transaction.';
      return;
    }
    if (!selectedMethodId) {
      saveErrorMessage = 'Please select a payment method.';
      return;
    }
    if (!customerName.trim()) {
      saveErrorMessage = 'Customer name is required.';
      return;
    }
    if (
      grossPoisha <= 0n ||
      isMonthClosed ||
      !!calculationError ||
      !!grossInputError ||
      !!vatOverrideError
    ) {
      return;
    }
    if (requiresTxnRef && !txnRef.trim()) {
      // Rendered next to the field: the channel name is the part a staff member
      // needs, and the browser's own bubble cannot say which channel it means.
      txnRefError = `Enter the ${currentMethod?.name ?? 'payment channel'} transaction reference before saving.`;
      document.getElementById('input-txn-ref')?.focus();
      return;
    }

    const methodRate = activeProfile.method_rates[selectedMethodId];
    if (!methodRate) {
      saveErrorMessage = 'Selected payment method rate configuration is missing.';
      return;
    }

    // CLT-T-105 (plan 024 §8.3): a fee entry needs its student, head and, for a tuition
    // head, the month paid for. An amount off the schedule needs a reason.
    if (feeMode) {
      if (!selectedStudent) {
        saveErrorMessage = studentLabels.selectStudent;
        return;
      }
      if (!selectedHeadId || !feeResolved) {
        saveErrorMessage = studentLabels.missingHeadRate;
        return;
      }
      if (requiresPeriodMonth && !periodMonth) {
        saveErrorMessage = 'Choose the month this fee pays for.';
        return;
      }
      if (feeAmountDiffers && !overrideReason.trim()) {
        saveErrorMessage = studentLabels.overrideReasonRequired;
        return;
      }
      if (selectedStudent.sync_status === 'rejected') {
        saveErrorMessage = studentLabels.studentRejected;
        return;
      }
      // The database refuses this too (CLT-D-044); the counter gets the answer now.
      if (feeDuplicateVisible) {
        saveErrorMessage = studentLabels.duplicateBlocked;
        return;
      }
    }

    isSaving = true;
    saveSuccessMessage = '';
    const normalizedTxnRef = txnRef.trim() ? txnRef.trim().toUpperCase() : undefined;

    const completeSnapshot: RateSnapshot =
      feeMode && feeResolved
        ? feeResolved.snapshot
        : buildProfileSnapshot(activeProfile, methodRate);

    const grossToSave = feeMode && feeResolved ? feeResolved.grossPoisha : grossPoisha;

    try {
      const saved = await saveLocalEntry({
        entryDate,
        customerName: customerName.trim(),
        centerId: session.user?.centerId ?? undefined,
        subQty: Math.max(1, subQty),
        subDescription:
          feeMode && selectedHead ? selectedHead.name : subDescription.trim() || undefined,
        methodId: selectedMethodId,
        grossPoisha: grossToSave,
        vatPoisha: calculated.vatPoisha,
        commissionPoisha: calculated.commissionPoisha,
        businessChargePoisha: calculated.businessChargePoisha,
        customerChargePoisha: calculated.customerChargePoisha,
        netPoisha: calculated.netAfterDeductionsPoisha,
        snapshot: completeSnapshot,
        vatInputPoisha: feeMode
          ? feeResolved?.vatInputPoisha
          : activeProfile.vat_mode === 'manual'
            ? manualVatPoisha
            : undefined,
        vatOverridePoisha:
          !feeMode && activeProfile.vat_mode !== 'manual' && isVatOverridden
            ? vatOverridePoisha
            : undefined,
        vatOverrideReason:
          !feeMode && activeProfile.vat_mode !== 'manual' && isVatOverridden
            ? vatOverrideReason.trim() || 'Counter override'
            : undefined,
        txnRef: normalizedTxnRef,
        notes: notes.trim() || undefined,
        rateProfileId: activeProfile.id,
        userId: session.user.id,
        supersedesOriginalId: supersedingOriginalId ?? undefined,
        // A supersede keeps the original fee identity; the server copies it too.
        studentId: feeMode
          ? (supersedingOriginalFee?.student_id ?? selectedStudent?.id ?? undefined)
          : undefined,
        feeHeadId: feeMode
          ? (supersedingOriginalFee?.fee_head_id ?? (selectedHeadId || undefined))
          : undefined,
        periodMonth: feeMode
          ? (supersedingOriginalFee?.period_month ??
            (requiresPeriodMonth ? periodMonth : undefined))
          : undefined,
        feeAmountOverrideReason:
          feeMode && feeAmountDiffers ? overrideReason.trim() || undefined : undefined,
      });

      saveSuccessMessage = `Saved offline as ${saved.local_id} — pending background sync.`;

      // Reset form fields
      customerName = '';
      grossInput = '';
      txnRef = '';
      txnRefError = '';
      manualVatInput = '';
      isVatOverridden = false;
      vatOverrideMode = 'amount';
      vatOverrideAmountInput = '';
      vatOverridePercentInput = '';
      vatOverrideReason = 'Counter override';
      notes = '';
      subDescription = '';
      subQty = 1;
      supersedingOriginalId = null;
      supersedingOriginalBadge = null;
      requireExplicitMethodSelection = false;
      unavailableSupersedeMethodWarning = '';
      duplicateVisible = false;
      feeMode = false;
      selectedStudent = null;
      selectedHeadId = '';
      overrideReason = '';
      feeAmountTouched = false;
      feeDuplicateVisible = false;
      periodMonth =
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })
          .format(new Date())
          .slice(0, 7) + '-01';

      const customerInput = document.getElementById('input-customer');
      customerInput?.focus();
    } catch (err: unknown) {
      saveErrorMessage = `Save error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      isSaving = false;
    }
  }

  onMount(loadInitialContext);
</script>

<div class="p-6 max-w-4xl mx-auto w-full">
  <!-- Coupon head: navy band with the ENTRY tab-cap, serial chip and red date flag. -->
  <div class="on-navy relative -mx-6 px-6 pt-2.5 pb-3.5 mb-6">
    <div class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-3 min-w-0">
        <span class="coupon-tab shrink-0">Entry</span>
        <div class="min-w-0">
          <h1 class="text-xl font-bold tracking-tight text-[var(--ink)]">Record Transaction</h1>
          <p class="hidden sm:block text-xs text-[var(--muted)]">
            Files on this device first — syncs automatically when online.
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="hidden sm:flex items-center">
          <SyncIndicator />
        </span>
        <Chip variant="default">{session.isOnline ? 'Online' : 'Offline'}</Chip>
        <span
          class="hidden sm:inline carbon-nums text-[11px] tracking-[0.08em]"
          style="color: var(--navy-muted)">{serialPreview}</span
        >
        {#if dateFlag}
          <span class="date-flag text-center shrink-0" aria-hidden="true">
            <span class="text-[10px] opacity-90">{dateFlag.mon}</span>
            <span class="text-lg font-bold leading-none">{dateFlag.day}</span>
            <span class="text-[10px] opacity-90">{entryDate.slice(0, 4)}</span>
          </span>
        {/if}
      </div>
    </div>
  </div>

  {#if saveSuccessMessage}
    <div
      class="mb-6 p-4 rounded-xl bg-green-500/10 border border-green-500/20 text-green-700 text-sm"
    >
      {saveSuccessMessage}
    </div>
  {/if}

  {#if saveErrorMessage}
    <div
      class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm font-semibold"
    >
      {saveErrorMessage}
    </div>
  {/if}

  {#if !activeProfile && methods.length > 0}
    <div
      class="mb-6 p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 text-sm"
    >
      No published rate profile found effective for {entryDate}. Please verify the entry date or
      connect to sync published rates.
    </div>
  {/if}

  {#if isMonthClosed}
    <div
      class="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 text-sm font-semibold"
    >
      Selected month is closed. New entries cannot be recorded for closed calendar months.
    </div>
  {/if}

  {#if hasRateDeviation}
    <div
      class="mb-6 p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 text-xs"
    >
      Rates for {entryDate} differ from current rates (v{activeProfile?.version} vs current v{latestRateVersion}).
    </div>
  {/if}

  {#if calculationError}
    <div
      class="mb-6 p-4 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-900 dark:text-amber-300 text-xs font-semibold"
    >
      ⚠ {calculationError}
    </div>
  {/if}

  {#if unavailableSupersedeMethodWarning}
    <div
      role="alert"
      class="mb-6 p-4 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-900 dark:text-amber-300 text-xs font-semibold"
    >
      {unavailableSupersedeMethodWarning}
    </div>
  {/if}

  <div>
    <!-- Form Card — the coupon card below the page's "Entry" coupon head -->
    <div>
      <div class="relative">
        <Card class="p-6">
          {#if supersedingOriginalId}
            <div
              class="mb-4 p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-800 dark:text-blue-300 text-xs flex items-center justify-between"
            >
              <span
                >Superseding Entry: <strong>{supersedingOriginalBadge}</strong> (original entry will be
                marked superseded)</span
              >
              <button
                type="button"
                class="text-xs font-semibold underline hover:opacity-80 ml-2"
                onclick={() => {
                  supersedingOriginalId = null;
                  supersedingOriginalBadge = null;
                  requireExplicitMethodSelection = false;
                  unavailableSupersedeMethodWarning = '';
                }}>Cancel supersede</button
              >
            </div>
          {/if}

          <form
            onsubmit={handleLocalSave}
            class="flex flex-col gap-4 lg:grid lg:grid-cols-5 lg:gap-8"
          >
            <div class="flex flex-col gap-4 lg:col-span-3">
              <DuplicateWarning visible={duplicateVisible} />

              <!-- CLT-T-105 (plan 024 §3.4): a fee payment names a student and a head. -->
              <div class="card-inner p-3">
                <label class="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
                  <input
                    type="checkbox"
                    bind:checked={feeMode}
                    onchange={() => {
                      if (!feeMode) {
                        selectedStudent = null;
                        selectedHeadId = '';
                        feeAmountTouched = false;
                        feeDuplicateVisible = false;
                      }
                    }}
                  />
                  {studentLabels.feeMode}
                </label>

                {#if feeMode}
                  <div class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div class="sm:col-span-2">
                      <label
                        for="student-picker"
                        class="block text-xs font-semibold text-[var(--muted)] mb-1"
                        >{studentLabels.name}</label
                      >
                      {#if supersedingOriginalId}
                        <!-- A correction keeps the original student, head and period. -->
                        <p class="text-sm font-semibold text-[var(--ink)]">
                          {selectedStudent?.name ?? '—'}
                        </p>
                      {:else}
                        <StudentPicker selected={selectedStudent} onSelect={handleStudentSelect} />
                      {/if}
                    </div>

                    <div>
                      <label
                        for="fee-head"
                        class="block text-xs font-semibold text-[var(--muted)] mb-1"
                        >{studentLabels.feeHead}</label
                      >
                      <select
                        id="fee-head"
                        bind:value={selectedHeadId}
                        disabled={Boolean(supersedingOriginalId)}
                        onchange={handleHeadChange}
                        class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                      >
                        <option value="">—</option>
                        {#each feeHeads as head (head.id)}
                          <option value={head.id}>{head.name}</option>
                        {/each}
                      </select>
                    </div>

                    {#if requiresPeriodMonth}
                      <div>
                        <label
                          for="period-month"
                          class="block text-xs font-semibold text-[var(--muted)] mb-1"
                          >{studentLabels.periodMonth}</label
                        >
                        <input
                          id="period-month"
                          type="month"
                          value={periodMonth.slice(0, 7)}
                          disabled={Boolean(supersedingOriginalId)}
                          onchange={(event) => {
                            periodMonth =
                              periodStartFor(
                                selectedHead?.kind ?? 'tuition',
                                event.currentTarget.value,
                                periodHalf,
                              ) ?? periodMonth;
                            void checkFeeDuplicate();
                          }}
                          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
                        />
                      </div>
                      {#if selectedHead?.kind === 'half'}
                        <div>
                          <label
                            for="period-half"
                            class="block text-xs font-semibold text-[var(--muted)] mb-1"
                            >{studentLabels.periodHalf}</label
                          >
                          <select
                            id="period-half"
                            bind:value={periodHalf}
                            disabled={Boolean(supersedingOriginalId)}
                            onchange={handleHalfChange}
                            class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                          >
                            <option value="first">{studentLabels.halfFirst}</option>
                            <option value="second">{studentLabels.halfSecond}</option>
                          </select>
                        </div>
                      {/if}
                    {/if}

                    {#if feeAmountDiffers}
                      <div class="sm:col-span-2">
                        <label
                          for="fee-override-reason"
                          class="block text-xs font-semibold text-[var(--muted)] mb-1"
                          >{studentLabels.overrideReason} *</label
                        >
                        <input
                          id="fee-override-reason"
                          type="text"
                          bind:value={overrideReason}
                          class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                        />
                      </div>
                    {/if}
                  </div>

                  {#if feeDuplicateVisible}
                    <p class="mt-2 text-xs font-semibold text-amber-700">
                      {studentLabels.duplicateFeeWarning}
                    </p>
                  {/if}
                {/if}
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    for="input-date"
                    class="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >Date (Asia/Dhaka)</label
                  >
                  <input
                    id="input-date"
                    type="date"
                    required
                    bind:value={entryDate}
                    onchange={updateProfileForDate}
                    class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
                  />
                </div>

                <div>
                  <label
                    for="input-customer"
                    class="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >Customer Name</label
                  >
                  <input
                    id="input-customer"
                    type="text"
                    required
                    placeholder="e.g. Rahim Ahmed"
                    bind:value={customerName}
                    readonly={feeMode}
                    oninput={triggerDuplicateCheck}
                    class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                  />
                </div>

                <div>
                  <label
                    for="input-qty"
                    class="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >Sub Quantity / Sessions</label
                  >
                  <input
                    id="input-qty"
                    type="number"
                    min="1"
                    bind:value={subQty}
                    class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
                  />
                </div>

                <div>
                  <label
                    for="input-sub-desc"
                    class="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >Item / Session Description</label
                  >
                  <input
                    id="input-sub-desc"
                    type="text"
                    placeholder="Optional description"
                    bind:value={subDescription}
                    class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  for="input-gross"
                  class="block text-xs font-semibold text-[var(--muted)] mb-1"
                  >Gross Collected (BDT)</label
                >
                <input
                  id="input-gross"
                  type="text"
                  required
                  placeholder="0.00"
                  bind:value={grossInput}
                  oninput={() => {
                    if (feeMode) feeAmountTouched = true;
                    void triggerDuplicateCheck();
                  }}
                  class="w-full px-3 py-2.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-2xl font-bold carbon-nums text-[var(--carbon)] tracking-tight"
                />
                {#if grossInputError}
                  <p class="text-xs text-red-600 mt-1">{grossInputError}</p>
                {/if}
              </div>

              <!-- Payment Channel Chips dynamically rendered from db.methods -->
              <div>
                <!-- a11y_label_has_associated_control: grouping caption for the method chip buttons below; no single form control to associate (CLT-D-013 pattern) -->
                <!-- svelte-ignore a11y_label_has_associated_control -->
                <label class="block text-xs font-semibold text-[var(--muted)] mb-2"
                  >Payment Method</label
                >
                <div class="flex flex-wrap gap-2">
                  {#each selectableMethods as m (m.id)}
                    <button
                      type="button"
                      aria-pressed={selectedMethodId === m.id}
                      class="px-3 py-1.5 rounded-full text-xs font-medium border transition-all {selectedMethodId ===
                      m.id
                        ? 'bg-[var(--accent-2)] text-white border-transparent'
                        : 'bg-white/40 border-black/10 text-[var(--ink)] hover:bg-white/70'}"
                      onclick={() => {
                        selectedMethodId = m.id;
                        requireExplicitMethodSelection = false;
                        unavailableSupersedeMethodWarning = '';
                        txnRefError = '';
                        triggerDuplicateCheck();
                      }}
                    >
                      {m.name}
                    </button>
                  {/each}
                  {#if selectableMethods.length === 0}
                    <p class="text-xs text-[var(--muted)] py-1.5">
                      No payment methods on this device yet — connect once online to sync them.
                    </p>
                  {/if}
                </div>
              </div>

              <!-- Transaction Reference -->
              <div>
                <label
                  for="input-txn-ref"
                  class="block text-xs font-semibold text-[var(--muted)] mb-1"
                >
                  Transaction Reference {requiresTxnRef ? '(Mandatory)' : '(Optional)'}
                </label>
                <input
                  id="input-txn-ref"
                  type="text"
                  aria-invalid={txnRefError ? 'true' : undefined}
                  aria-describedby={txnRefError ? 'input-txn-ref-error' : undefined}
                  placeholder="e.g. BJT84920KL"
                  bind:value={txnRef}
                  oninput={(e) => {
                    txnRef = (e.target as HTMLInputElement).value.toUpperCase();
                    txnRefError = '';
                    triggerDuplicateCheck();
                  }}
                  class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono uppercase"
                />
                {#if txnRefError}
                  <p id="input-txn-ref-error" class="text-xs text-red-600 mt-1">{txnRefError}</p>
                {/if}
              </div>

              <!-- VAT Section: Manual or Configured Default with Override (CLT-POLICY-Q1) -->
              {#if activeProfile?.vat_mode === 'manual'}
                <div>
                  <label
                    for="input-vat"
                    class="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >Manual VAT Collected (BDT)</label
                  >
                  <input
                    id="input-vat"
                    type="text"
                    placeholder="0.00"
                    bind:value={manualVatInput}
                    class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm font-mono"
                  />
                </div>
              {:else if activeProfile?.vat_mode}
                <div
                  class="rounded-lg border border-black/10 dark:border-white/10 bg-white/40 dark:bg-black/20 p-3"
                >
                  <div class="flex items-center justify-between">
                    <div>
                      <span class="text-xs font-semibold text-[var(--ink)]">
                        VAT: {((activeProfile.vat_bp ?? 0) / 100).toFixed(2)}% of gross
                      </span>
                      <span class="text-xs font-mono text-[var(--muted)] ml-2">
                        ({formatPoishaToBdt(calculated.vatPoisha)})
                      </span>
                    </div>
                    {#if !isVatOverridden}
                      <button
                        type="button"
                        class="text-xs text-[var(--accent)] hover:underline font-medium"
                        onclick={() => {
                          isVatOverridden = true;
                          vatOverrideMode = 'amount';
                          const vp = calculated.vatPoisha;
                          const vTaka = vp / 100n;
                          const vRem = vp % 100n;
                          vatOverrideAmountInput = `${vTaka.toString()}.${vRem.toString().padStart(2, '0')}`;
                          vatOverridePercentInput = ((activeProfile?.vat_bp ?? 0) / 100).toFixed(2);
                        }}
                      >
                        Change VAT
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="text-xs text-red-600 hover:underline font-medium"
                        onclick={() => {
                          isVatOverridden = false;
                          vatOverrideAmountInput = '';
                          vatOverridePercentInput = '';
                        }}
                      >
                        Revert to default ({((activeProfile?.vat_bp ?? 0) / 100).toFixed(2)}%)
                      </button>
                    {/if}
                  </div>

                  {#if isVatOverridden}
                    <div class="mt-3 pt-3 border-t border-black/10 dark:border-white/10 space-y-2">
                      <div class="flex items-center gap-2 mb-2">
                        <span class="text-xs text-[var(--muted)]">Override by:</span>
                        <button
                          type="button"
                          class="px-2 py-0.5 rounded text-xs {vatOverrideMode === 'amount'
                            ? 'bg-[var(--accent-2)] text-white font-medium'
                            : 'bg-black/5 dark:bg-white/5 text-[var(--ink)]'}"
                          onclick={() => (vatOverrideMode = 'amount')}
                        >
                          Amount (BDT)
                        </button>
                        <button
                          type="button"
                          class="px-2 py-0.5 rounded text-xs {vatOverrideMode === 'percent'
                            ? 'bg-[var(--accent-2)] text-white font-medium'
                            : 'bg-black/5 dark:bg-white/5 text-[var(--ink)]'}"
                          onclick={() => (vatOverrideMode = 'percent')}
                        >
                          Rate (%)
                        </button>
                      </div>

                      {#if vatOverrideMode === 'amount'}
                        <div>
                          <label
                            for="input-vat-override-amount"
                            class="block text-[11px] font-semibold text-[var(--muted)] mb-1"
                            >Override VAT Amount (BDT)</label
                          >
                          <input
                            id="input-vat-override-amount"
                            type="text"
                            placeholder="0.00"
                            bind:value={vatOverrideAmountInput}
                            class="w-full px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/70 text-sm font-mono"
                          />
                        </div>
                      {:else}
                        <div>
                          <label
                            for="input-vat-override-percent"
                            class="block text-[11px] font-semibold text-[var(--muted)] mb-1"
                            >Override VAT Rate (%)</label
                          >
                          <input
                            id="input-vat-override-percent"
                            type="number"
                            step="0.01"
                            min="0"
                            max="100"
                            placeholder="0.00"
                            bind:value={vatOverridePercentInput}
                            class="w-full px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/70 text-sm font-mono"
                          />
                        </div>
                      {/if}

                      {#if vatOverrideError}
                        <p class="text-xs text-red-600">{vatOverrideError}</p>
                      {/if}

                      <div>
                        <label
                          for="input-vat-override-reason"
                          class="block text-[11px] font-semibold text-[var(--muted)] mb-1"
                          >Override Reason</label
                        >
                        <input
                          id="input-vat-override-reason"
                          type="text"
                          placeholder="e.g. Special customer exemption"
                          bind:value={vatOverrideReason}
                          class="w-full px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-white/70 text-xs"
                        />
                      </div>
                    </div>
                  {/if}
                </div>
              {/if}

              <div>
                <label
                  for="input-notes"
                  class="block text-xs font-semibold text-[var(--muted)] mb-1">Notes</label
                >
                <textarea
                  id="input-notes"
                  rows="2"
                  placeholder="Additional comments or context"
                  bind:value={notes}
                  class="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/50 text-sm"
                ></textarea>
              </div>
            </div>

            <div class="flex flex-col gap-4 lg:col-span-2">
              <div class="mt-5 lg:mt-0">
                <ReceiptBreakdown
                  grossPoisha={calculated.grossPoisha}
                  vatPoisha={calculated.vatPoisha}
                  commissionPoisha={calculated.commissionPoisha}
                  chargePoisha={calculated.chargePoisha}
                  netPoisha={calculated.netAfterDeductionsPoisha}
                  chargesBorneBy={activeProfile?.method_rates[selectedMethodId]?.charges_borne_by ??
                    'business'}
                  methodName={currentMethod?.name ?? 'Method Charge'}
                  vatMode={displaySnapshot?.vat.mode ?? activeProfile?.vat_mode}
                  vatBp={displaySnapshot?.vat.bp ?? activeProfile?.vat_bp}
                  isVatOverridden={activeProfile?.vat_mode !== 'manual' &&
                    isVatOverridden &&
                    vatOverridePoisha !== undefined}
                  commissionBp={displaySnapshot?.commission.bp}
                  commissionMode={displaySnapshot?.commission.mode}
                  commissionFixedPoisha={displaySnapshot?.commission.fixedPoisha}
                  chargeBp={displaySnapshot?.chargeBp}
                  chargeMode={displaySnapshot?.chargeMode}
                  chargeFixedPoisha={displaySnapshot?.chargeFixedPoisha}
                />
              </div>

              <div class="perf mt-5"></div>
              <Button
                id="btn-save"
                variant="default"
                type="submit"
                class="btn-stamp w-full py-3 text-sm mt-2"
                disabled={isSaving ||
                  isMonthClosed ||
                  grossPoisha <= 0n ||
                  !customerName.trim() ||
                  !selectedMethodId ||
                  !activeProfile ||
                  !!grossInputError ||
                  !!vatOverrideError ||
                  !!calculationError}
              >
                {isSaving
                  ? 'Stamping…'
                  : supersedingOriginalId
                    ? 'Supersede & File'
                    : 'Stamp & File'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  </div>
</div>

<style>
  /* Empty-state gross figure reads at full carbon ink (placeholder AA). */
  #input-gross::placeholder {
    color: var(--carbon);
    opacity: 1;
  }
</style>
