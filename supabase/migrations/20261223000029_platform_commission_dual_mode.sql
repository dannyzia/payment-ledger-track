-- 20261223000029_platform_commission_dual_mode.sql
-- CLT-T-193 (CLT-D-062, Stage 3): the optional Super Admin support override at
-- /admin/super/rates uses the same dual-mode rules as the center rate panel.
-- Commission is EITHER integer basis points (`percent`) OR integer poisha
-- (`fixed`), never both (Hard Rule 2). This widens
-- `rpc_create_center_commission_draft` with `p_commission_mode` and
-- `p_commission_poisha`, and also copies the dual-mode VAT, method-charge and
-- per-head commission columns when cloning a center's published profile.
--
-- Existing 6-argument callers keep working through the defaults. The lock
-- hierarchy is unchanged (class 1003 rate-version lock on the target center).

drop function if exists public.rpc_create_center_commission_draft(
  uuid, uuid, integer, text, jsonb, date
);

create or replace function public.rpc_create_center_commission_draft(
  p_actor_id uuid,
  p_center_id uuid,
  p_commission_bp integer,
  p_commission_base text default null,
  p_head_commission_bps jsonb default null,
  p_effective_from date default null,
  p_commission_mode text default 'percent',
  p_commission_poisha bigint default 0
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_role user_role;
  v_actor_active boolean;
  v_center_number int;
  v_today date := (now() at time zone 'Asia/Dhaka')::date;
  v_effective_from date;
  v_source record;
  v_draft record;
  v_draft_id uuid;
  v_version int;
  v_method record;
  v_source_charge_bp int;
  v_source_charge_mode text;
  v_source_charge_poisha bigint;
  v_source_borne_by text;
  v_head record;
  v_head_commission_bp int;
  v_head_commission_mode text;
  v_head_commission_poisha bigint;
  v_override record;
  v_old_commission_bp int;
  v_old_commission_mode text;
  v_old_commission_poisha bigint;
  v_old_commission_base text;
  v_commission_mode text := coalesce(p_commission_mode, 'percent');
  v_commission_poisha bigint := coalesce(p_commission_poisha, 0);
begin
  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, ''), true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  -- 1. Only the platform seat may set commission.
  select role, active into v_actor_role, v_actor_active
  from profiles
  where id = p_actor_id and center_id is null;

  if v_actor_role is distinct from 'super_admin' or v_actor_active is not true then
    raise exception '403 unauthorized';
  end if;

  -- 2. Input guards. Dual-mode commission: percent basis points OR fixed poisha.
  if v_commission_mode not in ('percent', 'fixed') then
    raise exception '422 invalid_commission_mode';
  end if;
  if p_commission_bp is null or p_commission_bp < 0 or p_commission_bp > 10000 then
    raise exception '422 invalid_commission_bp';
  end if;
  if v_commission_poisha < 0 then
    raise exception '422 invalid_commission_poisha';
  end if;
  if (v_commission_mode = 'percent' and v_commission_poisha <> 0)
     or (v_commission_mode = 'fixed' and p_commission_bp <> 0) then
    raise exception '422 commission_mode_conflict';
  end if;

  if p_commission_base is not null and p_commission_base not in ('gross_minus_vat', 'gross') then
    raise exception '422 invalid_commission_base';
  end if;

  v_effective_from := coalesce(p_effective_from, v_today);
  if v_effective_from < v_today then
    raise exception '422 effective_date_in_past';
  end if;

  -- 3. The center must exist.
  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- 4. Rate-version lock on this center (class 1003), the key publish_rate_profile uses.
  perform pg_advisory_xact_lock((1003 << 16) | (v_center_number & 65535), 1);

  -- 5. The center's own latest published profile is the template. It is read only.
  select id, vat_mode, vat_bp, vat_poisha, commission_base, commission_bp,
         commission_mode, commission_poisha, charges_borne_by
  into v_source
  from rate_profiles
  where center_id = p_center_id and status = 'published'
  order by version desc
  limit 1;

  if v_source.id is null then
    raise exception '422 rate_profile_not_found';
  end if;

  -- 6. Reuse the center's open draft when one exists; otherwise append a new draft.
  select id, commission_bp, commission_mode, commission_poisha, commission_base
  into v_draft
  from rate_profiles
  where center_id = p_center_id and status = 'draft'
  order by created_at desc
  limit 1;

  if v_draft.id is not null then
    v_draft_id := v_draft.id;
    v_old_commission_bp := v_draft.commission_bp;
    v_old_commission_mode := v_draft.commission_mode;
    v_old_commission_poisha := v_draft.commission_poisha;
    v_old_commission_base := v_draft.commission_base;

    update rate_profiles
    set effective_from = v_effective_from,
        commission_bp = p_commission_bp,
        commission_mode = v_commission_mode,
        commission_poisha = v_commission_poisha,
        commission_base = coalesce(p_commission_base, v_draft.commission_base)
    where id = v_draft_id and center_id = p_center_id and status = 'draft';
  else
    v_old_commission_bp := v_source.commission_bp;
    v_old_commission_mode := v_source.commission_mode;
    v_old_commission_poisha := v_source.commission_poisha;
    v_old_commission_base := v_source.commission_base;

    select coalesce(max(version), 0) + 1 into v_version
    from rate_profiles where center_id = p_center_id;

    insert into rate_profiles (
      center_id, version, status, effective_from, vat_mode, vat_bp, vat_poisha,
      commission_base, commission_bp, commission_mode, commission_poisha,
      charges_borne_by, note, created_by
    ) values (
      p_center_id, v_version, 'draft', v_effective_from,
      v_source.vat_mode, v_source.vat_bp, v_source.vat_poisha,
      coalesce(p_commission_base, v_source.commission_base), p_commission_bp,
      v_commission_mode, v_commission_poisha,
      v_source.charges_borne_by,
      'Commission set by platform seat', p_actor_id
    )
    returning id into v_draft_id;

    -- One method rate per active method, copying the published dual-mode charge
    -- columns and per-method bearer by method.
    for v_method in
      select id from payment_methods
      where center_id = p_center_id and active = true
      order by sort_order, id
    loop
      v_source_charge_bp := 0;
      v_source_charge_mode := 'percent';
      v_source_charge_poisha := 0;
      v_source_borne_by := coalesce(v_source.charges_borne_by, 'business');

      select mr.charge_bp, mr.charge_mode, mr.charge_poisha, mr.charges_borne_by
      into v_source_charge_bp, v_source_charge_mode, v_source_charge_poisha, v_source_borne_by
      from method_rates mr
      where mr.center_id = p_center_id
        and mr.rate_profile_id = v_source.id
        and mr.method_id = v_method.id;

      v_source_charge_bp := coalesce(v_source_charge_bp, 0);
      v_source_charge_mode := coalesce(v_source_charge_mode, 'percent');
      v_source_charge_poisha := coalesce(v_source_charge_poisha, 0);
      v_source_borne_by := coalesce(v_source_borne_by, coalesce(v_source.charges_borne_by, 'business'));

      insert into method_rates (
        center_id, rate_profile_id, method_id, charge_bp, charge_mode, charge_poisha, charges_borne_by
      ) values (
        p_center_id, v_draft_id, v_method.id, v_source_charge_bp, v_source_charge_mode,
        v_source_charge_poisha, v_source_borne_by
      );
    end loop;
  end if;

  -- 7. Per-head commission for every active head of this center. The center's own
  -- amounts and VAT are left exactly as they are: only commission changes.
  for v_head in
    select fh.id as fee_head_id
    from fee_heads fh
    where fh.center_id = p_center_id and fh.active = true
    order by fh.sort_order, fh.id
  loop
    v_head_commission_bp := p_commission_bp;
    v_head_commission_mode := v_commission_mode;
    v_head_commission_poisha := v_commission_poisha;

    if p_head_commission_bps is not null and jsonb_typeof(p_head_commission_bps) = 'array' then
      v_override := null;
      select
        (x->>'commission_bp')::int as commission_bp,
        x->>'commission_mode' as commission_mode,
        (x->>'commission_poisha')::bigint as commission_poisha
      into v_override
      from jsonb_array_elements(p_head_commission_bps) x
      where x->>'fee_head_id' = v_head.fee_head_id::text
      limit 1;

      if found then
        if v_override.commission_mode is not null then
          v_head_commission_mode := v_override.commission_mode;
        end if;
        if v_override.commission_bp is not null then
          v_head_commission_bp := v_override.commission_bp;
        end if;
        if v_override.commission_poisha is not null then
          v_head_commission_poisha := v_override.commission_poisha;
        end if;
        -- A legacy override that names only commission_bp means percent mode.
        if v_override.commission_bp is not null
           and v_override.commission_mode is null
           and v_override.commission_poisha is null then
          v_head_commission_mode := 'percent';
          v_head_commission_poisha := 0;
        end if;
      end if;
    end if;

    if v_head_commission_mode not in ('percent', 'fixed') then
      raise exception '422 invalid_commission_mode';
    end if;
    if v_head_commission_bp < 0 or v_head_commission_bp > 10000 then
      raise exception '422 invalid_commission_bp';
    end if;
    if v_head_commission_poisha < 0 then
      raise exception '422 invalid_commission_poisha';
    end if;
    if (v_head_commission_mode = 'percent' and v_head_commission_poisha <> 0)
       or (v_head_commission_mode = 'fixed' and v_head_commission_bp <> 0) then
      raise exception '422 commission_mode_conflict';
    end if;

    insert into fee_head_rates (
      center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp,
      vat_poisha, commission_bp, commission_mode, commission_poisha
    )
    select
      p_center_id, v_draft_id, fh.id,
      coalesce(src.amount_poisha, 0), coalesce(src.vat_mode, 'manual'),
      coalesce(src.vat_bp, 0), coalesce(src.vat_poisha, 0),
      v_head_commission_bp, v_head_commission_mode, v_head_commission_poisha
    from fee_heads fh
    left join fee_head_rates src
      on src.center_id = p_center_id
     and src.rate_profile_id = v_source.id
     and src.fee_head_id = fh.id
    where fh.id = v_head.fee_head_id
      and fh.center_id = p_center_id
      and fh.active = true
    on conflict (rate_profile_id, fee_head_id) do update set
      commission_bp = excluded.commission_bp,
      commission_mode = excluded.commission_mode,
      commission_poisha = excluded.commission_poisha;
  end loop;

  -- 8. Audit inside the same transaction (Hard Rule 5).
  perform log_audit_event(
    p_center_id, p_actor_id, 'rate_profile.platform_commission', 'rate_profiles',
    v_draft_id::text,
    jsonb_build_object(
      'commission_bp', v_old_commission_bp,
      'commission_mode', v_old_commission_mode,
      'commission_poisha', v_old_commission_poisha,
      'commission_base', v_old_commission_base
    ),
    jsonb_build_object(
      'commission_bp', p_commission_bp,
      'commission_mode', v_commission_mode,
      'commission_poisha', v_commission_poisha,
      'commission_base', coalesce(p_commission_base, v_old_commission_base),
      'effective_from', v_effective_from,
      'status', 'draft',
      'source_profile_id', v_source.id
    )
  );

  return v_draft_id;
end;
$$;

revoke all on function public.rpc_create_center_commission_draft(
  uuid, uuid, integer, text, jsonb, date, text, bigint
) from public, anon, authenticated;
grant execute on function public.rpc_create_center_commission_draft(
  uuid, uuid, integer, text, jsonb, date, text, bigint
) to service_role;

comment on function public.rpc_create_center_commission_draft(
  uuid, uuid, integer, text, jsonb, date, text, bigint
) is
  'Platform seat sets dual-mode commission on a center rate profile: clones the center''s current published profile into a new draft (or updates its open draft) with commission_bp / commission_mode / commission_poisha, commission_base and optional per-head commission overrides, audited as rate_profile.platform_commission. Never edits a published row. Requires an active platform super_admin actor. service_role only.';
