-- 20261222000027_platform_commission_draft.sql
-- CLT-T-180 (CLT-D-061): commission is franchisor-set. The platform seat
-- (super_admin, profiles.center_id NULL) sets commission basis points on a centre's
-- rate profile; centre admins edit Base and VAT amounts only.
--
-- What already existed:
--   * `publish_rate_profile` (20261214000017) admits a super_admin actor, so the seat
--     can publish a draft on any centre.
--   * `rpc_clone_center_rates` (20261120000013, redefined 20261214000017) copies one
--     centre's published profile onto ANOTHER centre and publishes it at once. It copies
--     the source commission and cannot set it.
--   * `create_or_update_draft_rate_profile` resolves the actor through
--     `profiles.center_id = p_center_id`, which the seat (center_id NULL) can never
--     satisfy, so the seat cannot create a draft on a centre.
--
-- This migration adds the missing path: a seat-only routine that clones the centre's
-- OWN current published profile into a new draft (or updates the centre's existing
-- draft) with commission_bp, commission_base and per-head commission_bp settable.
-- Published rows are never touched: the draft is a new version, and publication stays
-- with `publish_rate_profile` (draft -> published, no backdating, Asia/Dhaka).
--
-- Lock hierarchy (AGENTS.md §4): only the rate-version lock (class 1003) on the centre
-- is taken, the same key `publish_rate_profile` takes. No entry, month or sequence lock
-- is involved.
--
-- service_role only; the calling actor must be an active platform super_admin.

create or replace function rpc_create_center_commission_draft(
  p_actor_id uuid,
  p_center_id uuid,
  p_commission_bp integer,
  p_commission_base text default null,
  p_head_commission_bps jsonb default null,
  p_effective_from date default null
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
  v_head record;
  v_head_commission_bp int;
  v_override_bp int;
  v_old_commission_bp int;
  v_old_commission_base text;
begin
  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, ''), true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  -- 1. Only the platform seat may set commission. The seat holds no centre, so a
  -- centre-scoped profile (admin/owner) never matches.
  select role, active into v_actor_role, v_actor_active
  from profiles
  where id = p_actor_id and center_id is null;

  if v_actor_role is distinct from 'super_admin' or v_actor_active is not true then
    raise exception '403 unauthorized';
  end if;

  -- 2. Input guards. Basis points are integers 0..10000 (Rule 1, Rule 11).
  if p_commission_bp is null or p_commission_bp < 0 or p_commission_bp > 10000 then
    raise exception '422 invalid_commission_bp';
  end if;

  if p_commission_base is not null and p_commission_base not in ('gross_minus_vat', 'gross') then
    raise exception '422 invalid_commission_base';
  end if;

  v_effective_from := coalesce(p_effective_from, v_today);
  if v_effective_from < v_today then
    raise exception '422 effective_date_in_past';
  end if;

  -- 3. The centre must exist.
  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- 4. Rate-version lock on this centre (class 1003), the key publish_rate_profile uses.
  perform pg_advisory_xact_lock((1003 << 16) | (v_center_number & 65535), 1);

  -- 5. The centre's own latest published profile is the template. It is read only.
  select id, vat_mode, vat_bp, commission_base, commission_bp, charges_borne_by
  into v_source
  from rate_profiles
  where center_id = p_center_id and status = 'published'
  order by version desc
  limit 1;

  if v_source.id is null then
    raise exception '422 rate_profile_not_found';
  end if;

  -- 6. Reuse the centre's open draft when one exists (a draft is mutable); otherwise
  -- append a new draft version. A published row is never updated.
  select id, commission_bp, commission_base into v_draft
  from rate_profiles
  where center_id = p_center_id and status = 'draft'
  order by created_at desc
  limit 1;

  if v_draft.id is not null then
    v_draft_id := v_draft.id;
    v_old_commission_bp := v_draft.commission_bp;
    v_old_commission_base := v_draft.commission_base;

    update rate_profiles
    set effective_from = v_effective_from,
        commission_bp = p_commission_bp,
        commission_base = coalesce(p_commission_base, v_draft.commission_base)
    where id = v_draft_id and center_id = p_center_id and status = 'draft';
  else
    v_old_commission_bp := v_source.commission_bp;
    v_old_commission_base := v_source.commission_base;

    select coalesce(max(version), 0) + 1 into v_version
    from rate_profiles where center_id = p_center_id;

    insert into rate_profiles (
      center_id, version, status, effective_from, vat_mode, vat_bp,
      commission_base, commission_bp, charges_borne_by, note, created_by
    ) values (
      p_center_id, v_version, 'draft', v_effective_from,
      v_source.vat_mode, v_source.vat_bp,
      coalesce(p_commission_base, v_source.commission_base), p_commission_bp,
      v_source.charges_borne_by,
      'Commission set by platform seat', p_actor_id
    )
    returning id into v_draft_id;

    -- One method rate per active method, copied from the published profile by method;
    -- a method the published profile does not cover is written at 0 bp so the
    -- coverage gate in publish_rate_profile is satisfied by the centre's own list.
    for v_method in
      select id from payment_methods
      where center_id = p_center_id and active = true
      order by sort_order, id
    loop
      select mr.charge_bp into v_source_charge_bp
      from method_rates mr
      where mr.center_id = p_center_id
        and mr.rate_profile_id = v_source.id
        and mr.method_id = v_method.id;

      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values (p_center_id, v_draft_id, v_method.id, coalesce(v_source_charge_bp, 0));
    end loop;

    -- Per-head rows are written after the branch below, for every active head.
  end if;

  -- 7. Per-head commission for every active head of this centre. The row is created
  -- from the published profile's amount and VAT when the draft has none yet (the
  -- AFTER INSERT trigger `trg_rate_profiles_seed_fee_head_rates` may have seeded a row
  -- already, which the ON CONFLICT clause updates). On an existing draft the centre's
  -- own amounts and VAT are left exactly as they are: only commission changes.
  for v_head in
    select fh.id as fee_head_id
    from fee_heads fh
    where fh.center_id = p_center_id and fh.active = true
    order by fh.sort_order, fh.id
  loop
    v_head_commission_bp := p_commission_bp;
    if p_head_commission_bps is not null and jsonb_typeof(p_head_commission_bps) = 'array' then
      v_override_bp := null;
      select (x->>'commission_bp')::int into v_override_bp
      from jsonb_array_elements(p_head_commission_bps) x
      where x->>'fee_head_id' = v_head.fee_head_id::text
      limit 1;
      if v_override_bp is not null then
        v_head_commission_bp := v_override_bp;
      end if;
    end if;

    if v_head_commission_bp < 0 or v_head_commission_bp > 10000 then
      raise exception '422 invalid_commission_bp';
    end if;

    insert into fee_head_rates (
      center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp,
      vat_poisha, commission_bp
    )
    select
      p_center_id, v_draft_id, fh.id,
      coalesce(src.amount_poisha, 0), coalesce(src.vat_mode, 'manual'),
      coalesce(src.vat_bp, 0), coalesce(src.vat_poisha, 0), v_head_commission_bp
    from fee_heads fh
    left join fee_head_rates src
      on src.center_id = p_center_id
     and src.rate_profile_id = v_source.id
     and src.fee_head_id = fh.id
    where fh.id = v_head.fee_head_id
      and fh.center_id = p_center_id
      and fh.active = true
    on conflict (rate_profile_id, fee_head_id) do update set
      commission_bp = excluded.commission_bp;
  end loop;

  -- 8. Audit inside the same transaction (Hard Rule 5).
  perform log_audit_event(
    p_center_id, p_actor_id, 'rate_profile.platform_commission', 'rate_profiles',
    v_draft_id::text,
    jsonb_build_object(
      'commission_bp', v_old_commission_bp,
      'commission_base', v_old_commission_base
    ),
    jsonb_build_object(
      'commission_bp', p_commission_bp,
      'commission_base', coalesce(p_commission_base, v_old_commission_base),
      'effective_from', v_effective_from,
      'status', 'draft',
      'source_profile_id', v_source.id
    )
  );

  return v_draft_id;
end;
$$;

revoke all on function rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date) from public;
revoke all on function rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date) from anon;
revoke all on function rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date) from authenticated;
grant execute on function rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date) to service_role;

comment on function rpc_create_center_commission_draft(uuid, uuid, integer, text, jsonb, date) is
  'Platform seat sets commission on a centre rate profile: clones the centre''s current published profile into a new draft (or updates its open draft) with commission_bp, commission_base and optional per-head commission_bp settable, audited as rate_profile.platform_commission. Never edits a published row. Requires an active platform super_admin actor. service_role only.';
