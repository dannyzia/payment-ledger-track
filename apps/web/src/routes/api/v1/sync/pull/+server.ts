import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext } from '$lib/server/auth';
import { requireAssurance } from '$lib/server/assurance';
import { getServiceSupabase } from '$lib/server/supabase';
import { getDbPool } from '$lib/server/db';
import { checkRateLimit, getSafeClientIp } from '$lib/server/ratelimit';
import { PULL_ENTRIES_SQL } from '$lib/server/pull-query';
import { looseFrom } from '$lib/server/loose-db';

/**
 * Plan 024 tables (`fee_heads`, `fee_head_rates`, `students`) are not in the
 * hand-maintained `database.types.ts` yet, so this reads them through a minimal typed
 * shape instead of widening the generated file for four columns at a time.
 */
type LooseSelect = {
  select: (columns: string) => LooseSelect;
  eq: (column: string, value: string) => LooseSelect;
  order: (column: string) => LooseSelect;
} & PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function selectRows<T>(
  client: unknown,
  table: string,
  centerId: string | null,
  orderBy?: string,
): Promise<T[]> {
  let query = (client as { from: (name: string) => LooseSelect }).from(table).select('*');
  if (centerId) query = query.eq('center_id', centerId);
  if (orderBy) query = query.order(orderBy);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

export const GET: RequestHandler = async (event) => {
  const clientIp = getSafeClientIp(event);

  // 1. Caller Authentication and Active Profile Check (PRD §9.1)
  const caller = await getCallerContext(event);
  if (!caller.active) {
    return new Response(JSON.stringify({ error: 'user_deactivated' }), { status: 403 });
  }
  // Plan 027: the franchisor is read-only and has no sync surface.
  if (caller.role === 'franchisor') {
    return new Response(JSON.stringify({ error: 'role_not_supported' }), { status: 403 });
  }
  if (caller.role === 'super_admin') requireAssurance(caller, 'aal2');

  const url = event.url;
  const sinceStr = url.searchParams.get('since');
  const includeMeta = url.searchParams.get('includeMeta') === 'true';
  const deviceId = url.searchParams.get('deviceId');

  // Tenant context (Hard Rule 9): the caller's verified center, falling back to the
  // requested center only for super_admin. Every query below is scoped by it.
  const effectiveCenterId = caller.centerId ?? url.searchParams.get('centerId');
  if (!effectiveCenterId && caller.role !== 'super_admin') {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }
  if (
    effectiveCenterId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveCenterId)
  ) {
    return new Response(JSON.stringify({ error: 'invalid_center_id' }), { status: 400 });
  }

  // 2. Strict Query Parameters Validation
  if (!sinceStr) {
    return new Response(JSON.stringify({ error: 'missing_cursor' }), { status: 400 });
  }

  if (!/^\d+$/.test(sinceStr)) {
    return new Response(
      JSON.stringify({ error: 'invalid_cursor', message: 'since must be a non-negative integer' }),
      { status: 400 },
    );
  }

  if (!deviceId || deviceId === '00000000-0000-0000-0000-000000000000') {
    return new Response(
      JSON.stringify({
        error: 'missing_device_id',
        message: 'Valid non-nil deviceId UUID required',
      }),
      { status: 400 },
    );
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deviceId)) {
    return new Response(JSON.stringify({ error: 'invalid_device_id' }), { status: 400 });
  }

  // 3. Rate Limiting Check (PRD §9.1: max 60 requests/minute per device/IP)
  const rateLimitKey = `${deviceId}:${clientIp}`;
  const rateLimit = checkRateLimit(rateLimitKey, 60, 60000);
  if (!rateLimit.allowed) {
    return new Response(JSON.stringify({ error: 'too_many_requests' }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': rateLimit.retryAfter.toString(),
      },
    });
  }

  const supabase = getServiceSupabase();

  // 4. Device Revocation Check across multi-user shared devices (PRD §9.1, H3, M4, H5)
  let deviceQuery = supabase.from('devices').select('revoked').eq('device_id', deviceId);
  if (effectiveCenterId) deviceQuery = deviceQuery.eq('center_id', effectiveCenterId);
  const { data: deviceRows } = await deviceQuery;

  if (deviceRows && deviceRows.some((d) => d.revoked)) {
    return new Response(JSON.stringify({ error: 'device_revoked' }), { status: 403 });
  }

  // 5. Monotonic Watermark Calculation and Filtered Entries Extraction via SQL CTE
  const pool = getDbPool();

  // Check current server sequence to detect cursor ahead of server (HTTP 409).
  // A null center (super_admin requesting no tenant) means no tenant filter (design §4.4).
  const { rows: seqRows } = await pool.query(
    'select coalesce(max(server_seq), 0) as current_seq from entries where ($1::uuid is null or center_id = $1)',
    [effectiveCenterId],
  );
  const currentSeq = BigInt(seqRows[0]?.current_seq || '0');
  const sinceBigInt = BigInt(sinceStr);

  if (sinceBigInt > currentSeq) {
    return new Response(
      JSON.stringify({ error: 'cursor_past_watermark', currentSequence: currentSeq.toString() }),
      { status: 409 },
    );
  }

  const { rows } = await pool.query(PULL_ENTRIES_SQL, [
    sinceBigInt,
    caller.role,
    caller.userId,
    effectiveCenterId,
  ]);

  const watermark =
    rows.length > 0 && rows[0].watermark !== null ? rows[0].watermark.toString() : sinceStr;
  const scannedCount = rows.length > 0 ? Number(rows[0].scanned_count) : 0;
  const entries = rows.filter((r) => r.id !== null);
  const hasMore = scannedCount === 200;
  const nextCursor = watermark;

  let maxDeliveredRateVersion: number | null = null;
  const responsePayload: Record<string, unknown> = {
    entries,
    hasMore,
    nextCursor,
  };

  // 6. Metadata and Relational Configurations (Delivered when includeMeta === true or since === '0')
  // Every metadata query is scoped to the caller's center; the filter is omitted
  // only for a super_admin who has not selected a center (design §4.4).
  if (includeMeta || sinceStr === '0') {
    let rateProfilesQuery = supabase
      .from('rate_profiles')
      .select('*, method_rates(*)')
      .eq('status', 'published');
    if (effectiveCenterId) rateProfilesQuery = rateProfilesQuery.eq('center_id', effectiveCenterId);
    const { data: rawRateProfiles, error: rpErr } = await rateProfilesQuery;
    if (rpErr) throw rpErr;

    // Ordered by sort_order (PRD §7.1 DDL column)
    let methodsQuery = supabase.from('payment_methods').select('*').order('sort_order');
    if (effectiveCenterId) methodsQuery = methodsQuery.eq('center_id', effectiveCenterId);
    const { data: methods, error: mErr } = await methodsQuery;
    if (mErr) throw mErr;

    let payablesQuery = supabase.from('payables').select('*');
    if (effectiveCenterId) payablesQuery = payablesQuery.eq('center_id', effectiveCenterId);
    const { data: payables, error: pErr } = await payablesQuery;
    if (pErr) throw pErr;

    let monthClosesQuery = supabase.from('month_closes').select('*');
    if (effectiveCenterId) monthClosesQuery = monthClosesQuery.eq('center_id', effectiveCenterId);
    const { data: monthCloses, error: mcErr } = await monthClosesQuery;
    if (mcErr) throw mcErr;

    let settingsQuery = supabase
      .from('app_settings')
      .select(
        'center_id, timezone, currency, locale, net_label, reconcile_tolerance_poisha, fee_upcoming_notice_day, fee_last_payment_day, fiscal_year_mode, updated_at',
      );
    if (effectiveCenterId) {
      settingsQuery = settingsQuery.eq('center_id', effectiveCenterId);
    } else {
      settingsQuery = settingsQuery.limit(1);
    }
    const { data: settingsRow, error: sErr } = await settingsQuery.maybeSingle();
    if (sErr) throw sErr;
    const settings = settingsRow ?? null;

    type RawRateProfile = {
      id: string;
      version: number;
      status: 'draft' | 'published';
      effective_from: string;
      vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
      vat_bp: number;
      vat_poisha?: string | number | null;
      commission_bp: number;
      commission_mode?: string | null;
      commission_poisha?: string | number | null;
      commission_base: 'gross_minus_vat' | 'gross';
      charges_borne_by?: string | null;
      note?: string | null;
      method_rates?: Array<{
        method_id: string;
        charge_bp: number;
        charge_mode?: string | null;
        charge_poisha?: string | number | null;
        charges_borne_by?: string | null;
      }> | null;
    };
    type MappedRateProfile = {
      id: string;
      version: number;
      status: 'draft' | 'published';
      effective_from: string;
      vat_mode: string;
      vat_bp: number;
      vat_poisha: string;
      commission_bp: number;
      commission_mode: 'percent' | 'fixed';
      commission_poisha: string;
      commission_base: string;
      charges_borne_by: 'business' | 'customer';
      note?: string | null;
      method_rates: Record<
        string,
        {
          fee_bp: number;
          charge_mode: 'percent' | 'fixed';
          charge_poisha: string;
          charges_borne_by: 'business' | 'customer';
        }
      >;
    };
    // Plan 024: the fee catalog travels with the metadata, so a fee payment and a
    // receipt work offline. Head rates hang off the published profile they belong to.
    type RawHeadRate = {
      rate_profile_id: string;
      fee_head_id: string;
      amount_poisha: string | number;
      vat_mode: 'manual' | 'percent_of_gross' | 'percent_inclusive';
      vat_bp: number;
      vat_poisha: string | number;
      commission_bp: number;
      commission_mode?: string | null;
      commission_poisha?: string | number | null;
    };
    const feeHeads = await selectRows<Record<string, unknown>>(
      supabase,
      'fee_heads',
      effectiveCenterId,
      'sort_order',
    );
    const feeHeadRates = await selectRows<RawHeadRate>(
      supabase,
      'fee_head_rates',
      effectiveCenterId,
    );
    const headRatesByProfile = new Map<
      string,
      Record<
        string,
        {
          amount_poisha: string;
          vat_mode: string;
          vat_bp: number;
          vat_poisha: string;
          commission_bp: number;
          commission_mode: 'percent' | 'fixed';
          commission_poisha: string;
        }
      >
    >();
    for (const row of feeHeadRates) {
      const bucket = headRatesByProfile.get(row.rate_profile_id) ?? {};
      bucket[row.fee_head_id] = {
        amount_poisha: String(row.amount_poisha),
        vat_mode: row.vat_mode,
        vat_bp: row.vat_bp,
        vat_poisha: String(row.vat_poisha),
        commission_bp: row.commission_bp,
        commission_mode: row.commission_mode === 'fixed' ? 'fixed' : 'percent',
        commission_poisha: String(row.commission_poisha ?? '0'),
      };
      headRatesByProfile.set(row.rate_profile_id, bucket);
    }

    const students = await selectRows<Record<string, unknown>>(
      supabase,
      'students',
      effectiveCenterId,
    );

    let rateProfiles: MappedRateProfile[] = [];
    if (rawRateProfiles && rawRateProfiles.length > 0) {
      maxDeliveredRateVersion = Math.max(
        ...(rawRateProfiles as RawRateProfile[]).map((p) => p.version),
      );

      // Transform method_rates array into dictionary map keyed by method_id
      rateProfiles = (rawRateProfiles as RawRateProfile[]).map((p) => {
        const methodRatesMap: Record<
          string,
          {
            fee_bp: number;
            charge_mode: 'percent' | 'fixed';
            charge_poisha: string;
            charges_borne_by: 'business' | 'customer';
          }
        > = {};
        const profileChargesBorneBy: 'business' | 'customer' =
          p.charges_borne_by === 'customer' ? 'customer' : 'business';
        if (Array.isArray(p.method_rates)) {
          for (const mr of p.method_rates) {
            methodRatesMap[mr.method_id] = {
              fee_bp: mr.charge_bp, // Map Postgres charge_bp to fee_bp basis points
              charge_mode: mr.charge_mode === 'fixed' ? 'fixed' : 'percent',
              charge_poisha: String(mr.charge_poisha ?? '0'),
              charges_borne_by:
                mr.charges_borne_by === 'customer'
                  ? 'customer'
                  : mr.charges_borne_by === 'business'
                    ? 'business'
                    : profileChargesBorneBy,
            };
          }
        }
        return {
          id: p.id,
          version: p.version,
          status: p.status,
          effective_from: p.effective_from,
          vat_mode: p.vat_mode,
          vat_bp: p.vat_bp,
          vat_poisha: String(p.vat_poisha ?? '0'),
          commission_bp: p.commission_bp,
          commission_mode: p.commission_mode === 'fixed' ? 'fixed' : 'percent',
          commission_poisha: String(p.commission_poisha ?? '0'),
          commission_base: p.commission_base,
          charges_borne_by: profileChargesBorneBy,
          note: p.note,
          method_rates: methodRatesMap,
        };
      });
    }

    responsePayload.settings = settings;
    responsePayload.rateProfiles = rateProfiles.map((profile) => ({
      ...profile,
      fee_head_rates: headRatesByProfile.get(profile.id) ?? {},
    }));
    responsePayload.methods = methods;
    responsePayload.payables = payables;
    responsePayload.monthCloses = monthCloses;
    responsePayload.feeHeads = feeHeads;
    responsePayload.students = students;

    // Plan 025: dues, message templates and recent communication attempts ride
    // along with the metadata so `/pending` and the communication drawer work offline.
    let feeDuesQuery = looseFrom(supabase, 'fee_dues').select('*');
    if (effectiveCenterId) feeDuesQuery = feeDuesQuery.eq('center_id', effectiveCenterId);
    const { data: rawFeeDues, error: fdErr } = await feeDuesQuery;
    if (fdErr) throw new Error(fdErr.message);
    responsePayload.feeDues = ((rawFeeDues ?? []) as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      amount_poisha: String(row.amount_poisha ?? '0'),
    }));

    let templatesQuery = looseFrom(supabase, 'message_templates').select('*');
    if (effectiveCenterId) templatesQuery = templatesQuery.eq('center_id', effectiveCenterId);
    const { data: messageTemplates, error: mtErr } = await templatesQuery.order('channel');
    if (mtErr) throw new Error(mtErr.message);
    responsePayload.messageTemplates = messageTemplates ?? [];

    let logsQuery = looseFrom(supabase, 'communication_log').select('*');
    if (effectiveCenterId) logsQuery = logsQuery.eq('center_id', effectiveCenterId);
    const { data: communicationLogs, error: clErr } = await logsQuery
      .order('sent_at', { ascending: false })
      .limit(500);
    if (clErr) throw new Error(clErr.message);
    responsePayload.communicationLogs = communicationLogs ?? [];

    // Plan 026: expense heads and entries ride along so the expense ledger works offline.
    const expenseHeads = await selectRows<Record<string, unknown>>(
      supabase,
      'expense_heads',
      effectiveCenterId,
      'sort_order',
    );
    const rawExpenseEntries = await selectRows<Record<string, unknown>>(
      supabase,
      'expense_entries',
      effectiveCenterId,
      'entry_date',
    );
    responsePayload.expenseHeads = expenseHeads;
    responsePayload.expenseEntries = rawExpenseEntries.map((row) => ({
      ...row,
      expense_number: String(row.expense_number ?? '0'),
      amount_poisha: String(row.amount_poisha ?? '0'),
      vat_poisha: String(row.vat_poisha ?? '0'),
      charge_poisha: String(row.charge_poisha ?? '0'),
      total_outflow_poisha: String(row.total_outflow_poisha ?? '0'),
    }));

    if (caller.role === 'admin' || caller.role === 'owner' || caller.role === 'super_admin') {
      let profilesQuery = supabase.from('profiles').select('id, full_name, role, active');
      if (effectiveCenterId) profilesQuery = profilesQuery.eq('center_id', effectiveCenterId);
      const { data: profiles, error: prErr } = await profilesQuery;
      if (prErr) throw prErr;
      let settlementsQuery = supabase.from('settlements').select('*');
      if (effectiveCenterId) settlementsQuery = settlementsQuery.eq('center_id', effectiveCenterId);
      const { data: settlements, error: setErr } = await settlementsQuery;
      if (setErr) throw setErr;
      // Plan 026: settlement payments ride along so the Cash Flow report can
      // compute actual paid outflows offline on every device.
      let settlementPaymentsQuery = supabase.from('settlement_payments').select('*');
      if (effectiveCenterId) {
        settlementPaymentsQuery = settlementPaymentsQuery.eq('center_id', effectiveCenterId);
      }
      const { data: settlementPayments, error: spayErr } = await settlementPaymentsQuery;
      if (spayErr) throw spayErr;
      let statementsQuery = supabase.from('statements').select('*');
      if (effectiveCenterId) statementsQuery = statementsQuery.eq('center_id', effectiveCenterId);
      const { data: statements, error: stErr } = await statementsQuery;
      if (stErr) throw stErr;
      // Which payables a statement covers lives in this join table; the client
      // needs it to decide whether a month is fully reconciled (E2E, 2026-11-07).
      let statementPayablesQuery = supabase
        .from('statement_payables')
        .select('statement_id, payable_id');
      if (effectiveCenterId) {
        statementPayablesQuery = statementPayablesQuery.eq('center_id', effectiveCenterId);
      }
      const { data: statementPayables, error: spErr } = await statementPayablesQuery;
      if (spErr) throw spErr;
      let rejectedOpsQuery = supabase
        .from('sync_ops')
        .select('*')
        .eq('resolution_status', 'pending');
      if (effectiveCenterId) rejectedOpsQuery = rejectedOpsQuery.eq('center_id', effectiveCenterId);
      const { data: rejectedOps, error: roErr } = await rejectedOpsQuery;
      if (roErr) throw roErr;

      responsePayload.profiles = profiles;
      responsePayload.settlements = settlements;
      responsePayload.settlementPayments = (settlementPayments ?? []).map((row) => ({
        ...row,
        amount_poisha: String(row.amount_poisha ?? '0'),
      }));
      responsePayload.statements = statements;
      responsePayload.statementPayables = statementPayables ?? [];
      responsePayload.rejectedOps = rejectedOps ?? [];
    } else {
      let rejectedOpsQuery = supabase
        .from('sync_ops')
        .select('*')
        .eq('actor_id', caller.userId)
        .eq('resolution_status', 'pending');
      if (effectiveCenterId) rejectedOpsQuery = rejectedOpsQuery.eq('center_id', effectiveCenterId);
      const { data: rejectedOps, error: roErr } = await rejectedOpsQuery;
      if (roErr) throw roErr;

      responsePayload.rejectedOps = rejectedOps ?? [];
    }
  }

  // 7. Update Device Sync State and Watermark Presence (PRD §7.3, H3, M4, H4).
  // Skipped when no center is selected (super_admin without a centerId), because the
  // device registry is keyed by (center_id, device_id, user_id).
  if (effectiveCenterId) {
    await supabase.rpc('upsert_device_sync_state', {
      p_center_id: effectiveCenterId,
      p_device_id: deviceId,
      p_user_id: caller.userId,
      p_rate_version: maxDeliveredRateVersion ?? undefined,
    });
  }

  return new Response(JSON.stringify(responsePayload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
