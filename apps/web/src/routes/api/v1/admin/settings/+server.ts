import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { getCallerContext } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { feesRpc } from '$lib/server/fees-rpc';

const updateSettingsSchema = z.object({
  net_label: z.string().min(1).max(100),
  reconcile_tolerance_poisha: z.number().int().min(0),
  fee_upcoming_notice_day: z.number().int().min(1).max(28).optional(),
  fee_last_payment_day: z.number().int().min(1).max(28).optional(),
  fiscal_year_mode: z.enum(['calendar', 'bd_fiscal']).optional(),
});

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  if (caller.role !== 'admin' && caller.role !== 'owner') {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 403 });
  }

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  const supabase = getServiceSupabase();
  // app_settings is keyed by center_id (one row per center); the old boolean id singleton is gone.
  const { data, error } = await supabase
    .from('app_settings')
    .select(
      'center_id, timezone, currency, locale, net_label, reconcile_tolerance_poisha, fee_upcoming_notice_day, fee_last_payment_day, fiscal_year_mode, updated_at',
    )
    .eq('center_id', centerId)
    .single();

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  return new Response(JSON.stringify({ settings: data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

export const PATCH: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  if (caller.role !== 'admin' && caller.role !== 'owner') {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 403 });
  }

  const centerId = caller.centerId;
  if (!centerId) {
    return new Response(JSON.stringify({ error: 'missing_center_id' }), { status: 400 });
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_json' }), { status: 400 });
  }
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: 'invalid_payload', issues: parsed.error.issues }), {
      status: 400,
    });
  }

  const settingsPayload: Record<string, string | number> = {
    net_label: parsed.data.net_label,
    reconcile_tolerance_poisha: parsed.data.reconcile_tolerance_poisha,
  };
  if (parsed.data.fee_upcoming_notice_day !== undefined) {
    settingsPayload.fee_upcoming_notice_day = parsed.data.fee_upcoming_notice_day;
  }
  if (parsed.data.fee_last_payment_day !== undefined) {
    settingsPayload.fee_last_payment_day = parsed.data.fee_last_payment_day;
  }
  if (parsed.data.fiscal_year_mode !== undefined) {
    settingsPayload.fiscal_year_mode = parsed.data.fiscal_year_mode;
  }

  const supabase = getServiceSupabase();
  const rpcArgs: Record<string, unknown> = {
    p_center_id: centerId,
    p_settings: settingsPayload,
    p_actor_id: caller.userId,
  };
  if (parsed.data.fiscal_year_mode !== undefined) {
    rpcArgs.p_fiscal_year_mode = parsed.data.fiscal_year_mode;
  }
  const { error } = await feesRpc(supabase)('admin_update_settings', rpcArgs);

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 422 });
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
