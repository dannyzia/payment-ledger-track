-- 20261223000028_dual_mode_rates.sql
-- CLT-T-189 (CLT-D-062, Stage 2): center-owned dual-mode rates.
--
-- Every center owns its own commission, VAT, and payment-method charge. Each
-- component is EITHER a percentage (integer basis points) OR a fixed BDT amount
-- (integer poisha), never both. Existing rows default to `percent` with
-- `*_poisha = 0`, so no historical entry changes (Hard Rule 4).
--
-- Also adds per-method `charges_borne_by` on `method_rates`, backfilled once
-- from the parent profile. New drafts, clones, publish, sync push, supersede,
-- and expenses all carry and verify the new columns.
--
-- Lock hierarchy (AGENTS.md §4) is unchanged: rate paths take class 1003 on the
-- center; entry paths take month, sequence, and row locks in the same order.

-- 1. Schema additions -------------------------------------------------------
alter table rate_profiles
  add column vat_poisha bigint not null default 0 check (vat_poisha >= 0),
  add column commission_mode text not null default 'percent'
    check (commission_mode in ('percent', 'fixed')),
  add column commission_poisha bigint not null default 0 check (commission_poisha >= 0);

alter table rate_profiles
  add constraint chk_rate_profiles_vat_mode_exclusive check (
    (vat_mode = 'manual' and vat_bp = 0)
    or (vat_mode <> 'manual' and vat_poisha = 0)
  ),
  add constraint chk_rate_profiles_commission_mode_exclusive check (
    (commission_mode = 'percent' and commission_poisha = 0)
    or (commission_mode = 'fixed' and commission_bp = 0)
  );

alter table fee_head_rates
  add column commission_mode text not null default 'percent'
    check (commission_mode in ('percent', 'fixed')),
  add column commission_poisha bigint not null default 0 check (commission_poisha >= 0);

alter table fee_head_rates
  add constraint chk_fee_head_rates_vat_mode_exclusive check (
    (vat_mode = 'manual' and vat_bp = 0)
    or (vat_mode <> 'manual' and vat_poisha = 0)
  ),
  add constraint chk_fee_head_rates_commission_mode_exclusive check (
    (commission_mode = 'percent' and commission_poisha = 0)
    or (commission_mode = 'fixed' and commission_bp = 0)
  );

alter table method_rates
  add column charge_mode text not null default 'percent'
    check (charge_mode in ('percent', 'fixed')),
  add column charge_poisha bigint not null default 0 check (charge_poisha >= 0),
  add column charges_borne_by text not null default 'business'
    check (charges_borne_by in ('business', 'customer'));

alter table method_rates
  add constraint chk_method_rates_charge_mode_exclusive check (
    (charge_mode = 'percent' and charge_poisha = 0)
    or (charge_mode = 'fixed' and charge_bp = 0)
  );

-- The expense charge backstop allows a fixed method charge (charge_bp = 0 with
-- a non-zero charge_poisha) while keeping the half-up percent formula for
-- percentage rows.
alter table expense_entries drop constraint chk_expense_charge_math;
alter table expense_entries add constraint chk_expense_charge_math check (
  (charge_bp = 0 and charge_poisha >= 0)
  or (charge_bp > 0 and charge_poisha = ((amount_poisha * charge_bp::bigint) + 5000) / 10000)
);

-- Backfill per-method bearer from the parent profile once. No entry row is touched.
-- Published profile rates are normally immutable, and archived or suspended centers
-- keep historical method_rates rows, so both guards are paused only for this one-time
-- data backfill and restored before the migration commits.
alter table method_rates disable trigger trg_method_rates_draft_publish_lock;
alter table method_rates disable trigger trg_method_rates_center_writable;
update method_rates mr
set charges_borne_by = rp.charges_borne_by
from rate_profiles rp
where rp.id = mr.rate_profile_id
  and rp.center_id = mr.center_id;
alter table method_rates enable trigger trg_method_rates_center_writable;
alter table method_rates enable trigger trg_method_rates_draft_publish_lock;

-- 2. Seed trigger carries the new columns into new drafts -------------------
create or replace function public.fn_rate_profiles_seed_fee_head_rates()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_source uuid;
begin
  select id into v_source
  from rate_profiles
  where center_id = NEW.center_id and status = 'published'
  order by effective_from desc, version desc
  limit 1;

  insert into fee_head_rates (
    center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha,
    commission_bp, commission_mode, commission_poisha
  )
  select
    NEW.center_id, NEW.id, fh.id,
    coalesce(src.amount_poisha, 0),
    coalesce(src.vat_mode, 'manual'),
    coalesce(src.vat_bp, 0),
    coalesce(src.vat_poisha, 0),
    coalesce(src.commission_bp, 0),
    coalesce(src.commission_mode, 'percent'),
    coalesce(src.commission_poisha, 0)
  from fee_heads fh
  left join fee_head_rates src
    on src.center_id = NEW.center_id
   and src.rate_profile_id = v_source
   and src.fee_head_id = fh.id
  where fh.center_id = NEW.center_id and fh.active = true
  on conflict (rate_profile_id, fee_head_id) do nothing;

  return NEW;
end;
$$;

-- 3. create_or_update_draft_rate_profile ------------------------------------
-- Signature keeps the existing arguments in order and appends the dual-mode
-- profile arguments with defaults. Per-row `charge_mode`, `charge_poisha`,
-- `charges_borne_by` and `commission_mode`, `commission_poisha` are read from
-- the JSON arrays when present.
drop function if exists public.create_or_update_draft_rate_profile(
  uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb
);

create or replace function public.create_or_update_draft_rate_profile(
  p_center_id uuid,
  p_profile_id uuid,
  p_effective_from date,
  p_vat_mode text,
  p_vat_bp integer,
  p_commission_base text,
  p_commission_bp integer,
  p_method_rates jsonb,
  p_actor_id uuid,
  p_fee_head_rates jsonb default null,
  p_vat_poisha bigint default 0,
  p_commission_mode text default 'percent',
  p_commission_poisha bigint default 0
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_id uuid;
  v_mr record;
  v_fr record;
  v_old record;
  v_version int;
  v_foreign_method uuid;
  v_head_ok boolean;
  v_vat_poisha bigint := coalesce(p_vat_poisha, 0);
  v_commission_mode text := coalesce(p_commission_mode, 'percent');
  v_commission_poisha bigint := coalesce(p_commission_poisha, 0);
  v_charge_mode text;
  v_charge_bp int;
  v_charge_poisha bigint;
  v_borne_by text;
  v_row_vat_mode text;
  v_row_vat_bp int;
  v_row_vat_poisha bigint;
  v_row_comm_mode text;
  v_row_comm_bp int;
  v_row_comm_poisha bigint;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_caller_role is null or v_caller_active is not true or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_effective_from < (now() at time zone 'Asia/Dhaka')::date then
    raise exception '422 effective_date_in_past';
  end if;

  -- Profile-level dual-mode validation.
  if p_vat_mode is null or p_vat_mode not in ('manual', 'percent_of_gross', 'percent_inclusive') then
    raise exception '422 invalid_vat_mode';
  end if;
  if p_vat_bp is null or p_vat_bp < 0 or p_vat_bp > 10000 then
    raise exception '422 invalid_vat_bp';
  end if;
  if v_vat_poisha < 0 then
    raise exception '422 invalid_vat_poisha';
  end if;
  if (p_vat_mode = 'manual' and p_vat_bp <> 0)
     or (p_vat_mode <> 'manual' and v_vat_poisha <> 0) then
    raise exception '422 vat_mode_conflict';
  end if;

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

  if p_profile_id is null then
    v_id := gen_random_uuid();
    select coalesce(max(version), 0) + 1 into v_version from rate_profiles where center_id = p_center_id;

    insert into rate_profiles (
      id, center_id, version, status, effective_from, vat_mode, vat_bp, vat_poisha,
      commission_base, commission_bp, commission_mode, commission_poisha, created_by
    ) values (
      v_id, p_center_id, v_version, 'draft', p_effective_from, p_vat_mode, p_vat_bp,
      v_vat_poisha, p_commission_base, p_commission_bp, v_commission_mode,
      v_commission_poisha, p_actor_id
    );

    for v_mr in select * from jsonb_to_recordset(coalesce(p_method_rates, '[]'::jsonb)) as x(
      method_id uuid, charge_bp int, charge_mode text, charge_poisha bigint, charges_borne_by text
    ) loop
      select id into v_foreign_method from payment_methods where id = v_mr.method_id and center_id = p_center_id;
      if v_foreign_method is null then
        raise exception '422 invalid_payment_method_for_center';
      end if;

      v_charge_mode := coalesce(v_mr.charge_mode, 'percent');
      v_charge_bp := coalesce(v_mr.charge_bp, 0);
      v_charge_poisha := coalesce(v_mr.charge_poisha, 0);
      v_borne_by := coalesce(v_mr.charges_borne_by, 'business');
      if v_charge_mode not in ('percent', 'fixed') then
        raise exception '422 invalid_charge_mode';
      end if;
      if v_charge_bp < 0 or v_charge_bp > 10000 then
        raise exception '422 invalid_charge_bp';
      end if;
      if v_charge_poisha < 0 then
        raise exception '422 invalid_charge_poisha';
      end if;
      if (v_charge_mode = 'percent' and v_charge_poisha <> 0)
         or (v_charge_mode = 'fixed' and v_charge_bp <> 0) then
        raise exception '422 charge_mode_conflict';
      end if;
      if v_borne_by not in ('business', 'customer') then
        raise exception '422 invalid_charges_borne_by';
      end if;

      insert into method_rates (
        center_id, rate_profile_id, method_id, charge_bp, charge_mode, charge_poisha, charges_borne_by
      ) values (
        p_center_id, v_id, v_mr.method_id, v_charge_bp, v_charge_mode, v_charge_poisha, v_borne_by
      );
    end loop;

    perform log_audit_event(
      p_center_id, p_actor_id, 'rate_profile.create', 'rate_profiles', v_id::text,
      null,
      jsonb_build_object(
        'version', v_version, 'status', 'draft', 'effective_from', p_effective_from,
        'vat_mode', p_vat_mode, 'vat_bp', p_vat_bp, 'vat_poisha', v_vat_poisha,
        'commission_bp', p_commission_bp, 'commission_mode', v_commission_mode,
        'commission_poisha', v_commission_poisha
      )
    );
  else
    v_id := p_profile_id;
    select status, effective_from, vat_mode, vat_bp, vat_poisha, commission_base,
           commission_bp, commission_mode, commission_poisha
    into v_old
    from rate_profiles where id = v_id and center_id = p_center_id;

    if v_old.status is null then
      raise exception '404 draft_rate_profile_not_found';
    end if;

    if v_old.status != 'draft' then
      raise exception '422 cannot_update_non_draft_profile';
    end if;

    update rate_profiles
    set effective_from = p_effective_from,
        vat_mode = p_vat_mode,
        vat_bp = p_vat_bp,
        vat_poisha = v_vat_poisha,
        commission_base = p_commission_base,
        commission_bp = p_commission_bp,
        commission_mode = v_commission_mode,
        commission_poisha = v_commission_poisha
    where id = v_id and center_id = p_center_id and status = 'draft';

    delete from method_rates where rate_profile_id = v_id and center_id = p_center_id;
    delete from fee_head_rates where rate_profile_id = v_id and center_id = p_center_id;

    for v_mr in select * from jsonb_to_recordset(coalesce(p_method_rates, '[]'::jsonb)) as x(
      method_id uuid, charge_bp int, charge_mode text, charge_poisha bigint, charges_borne_by text
    ) loop
      select id into v_foreign_method from payment_methods where id = v_mr.method_id and center_id = p_center_id;
      if v_foreign_method is null then
        raise exception '422 invalid_payment_method_for_center';
      end if;

      v_charge_mode := coalesce(v_mr.charge_mode, 'percent');
      v_charge_bp := coalesce(v_mr.charge_bp, 0);
      v_charge_poisha := coalesce(v_mr.charge_poisha, 0);
      v_borne_by := coalesce(v_mr.charges_borne_by, 'business');
      if v_charge_mode not in ('percent', 'fixed') then
        raise exception '422 invalid_charge_mode';
      end if;
      if v_charge_bp < 0 or v_charge_bp > 10000 then
        raise exception '422 invalid_charge_bp';
      end if;
      if v_charge_poisha < 0 then
        raise exception '422 invalid_charge_poisha';
      end if;
      if (v_charge_mode = 'percent' and v_charge_poisha <> 0)
         or (v_charge_mode = 'fixed' and v_charge_bp <> 0) then
        raise exception '422 charge_mode_conflict';
      end if;
      if v_borne_by not in ('business', 'customer') then
        raise exception '422 invalid_charges_borne_by';
      end if;

      insert into method_rates (
        center_id, rate_profile_id, method_id, charge_bp, charge_mode, charge_poisha, charges_borne_by
      ) values (
        p_center_id, v_id, v_mr.method_id, v_charge_bp, v_charge_mode, v_charge_poisha, v_borne_by
      );
    end loop;

    perform log_audit_event(
      p_center_id, p_actor_id, 'rate_profile.update', 'rate_profiles', v_id::text,
      jsonb_build_object(
        'effective_from', v_old.effective_from, 'vat_mode', v_old.vat_mode,
        'vat_bp', v_old.vat_bp, 'vat_poisha', v_old.vat_poisha,
        'commission_bp', v_old.commission_bp, 'commission_mode', v_old.commission_mode,
        'commission_poisha', v_old.commission_poisha
      ),
      jsonb_build_object(
        'effective_from', p_effective_from, 'vat_mode', p_vat_mode,
        'vat_bp', p_vat_bp, 'vat_poisha', v_vat_poisha,
        'commission_bp', p_commission_bp, 'commission_mode', v_commission_mode,
        'commission_poisha', v_commission_poisha
      )
    );
  end if;

  -- Per-head rows. Each head must belong to the center and be active.
  if p_fee_head_rates is not null and jsonb_typeof(p_fee_head_rates) = 'array' then
    for v_fr in
      select * from jsonb_to_recordset(p_fee_head_rates) as x(
        fee_head_id uuid, amount_poisha bigint, vat_mode text, vat_bp int,
        vat_poisha bigint, commission_bp int, commission_mode text, commission_poisha bigint
      )
    loop
      select true into v_head_ok
      from fee_heads
      where id = v_fr.fee_head_id and center_id = p_center_id and active = true;

      if v_head_ok is not true then
        raise exception '422 invalid_fee_head_for_center';
      end if;

      v_row_vat_mode := coalesce(v_fr.vat_mode, 'manual');
      v_row_vat_bp := coalesce(v_fr.vat_bp, 0);
      v_row_vat_poisha := coalesce(v_fr.vat_poisha, 0);
      v_row_comm_mode := coalesce(v_fr.commission_mode, 'percent');
      v_row_comm_bp := coalesce(v_fr.commission_bp, 0);
      v_row_comm_poisha := coalesce(v_fr.commission_poisha, 0);

      if v_row_vat_mode not in ('manual', 'percent_of_gross', 'percent_inclusive') then
        raise exception '422 invalid_vat_mode';
      end if;
      if v_row_vat_bp < 0 or v_row_vat_bp > 10000 then
        raise exception '422 invalid_vat_bp';
      end if;
      if v_row_vat_poisha < 0 then
        raise exception '422 invalid_vat_poisha';
      end if;
      if (v_row_vat_mode = 'manual' and v_row_vat_bp <> 0)
         or (v_row_vat_mode <> 'manual' and v_row_vat_poisha <> 0) then
        raise exception '422 vat_mode_conflict';
      end if;

      if v_row_comm_mode not in ('percent', 'fixed') then
        raise exception '422 invalid_commission_mode';
      end if;
      if v_row_comm_bp < 0 or v_row_comm_bp > 10000 then
        raise exception '422 invalid_commission_bp';
      end if;
      if v_row_comm_poisha < 0 then
        raise exception '422 invalid_commission_poisha';
      end if;
      if (v_row_comm_mode = 'percent' and v_row_comm_poisha <> 0)
         or (v_row_comm_mode = 'fixed' and v_row_comm_bp <> 0) then
        raise exception '422 commission_mode_conflict';
      end if;

      insert into fee_head_rates (
        center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha,
        commission_bp, commission_mode, commission_poisha
      ) values (
        p_center_id, v_id, v_fr.fee_head_id, coalesce(v_fr.amount_poisha, 0),
        v_row_vat_mode, v_row_vat_bp, v_row_vat_poisha,
        v_row_comm_bp, v_row_comm_mode, v_row_comm_poisha
      )
      on conflict (rate_profile_id, fee_head_id) do update set
        amount_poisha = excluded.amount_poisha,
        vat_mode = excluded.vat_mode,
        vat_bp = excluded.vat_bp,
        vat_poisha = excluded.vat_poisha,
        commission_bp = excluded.commission_bp,
        commission_mode = excluded.commission_mode,
        commission_poisha = excluded.commission_poisha;
    end loop;
  else
    -- Copy-forward for an old client. The published rows are copied unchanged; the
    -- completeness gate in `publish_rate_profile` still decides whether they cover
    -- every active head.
    insert into fee_head_rates (
      center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha,
      commission_bp, commission_mode, commission_poisha
    )
    select p_center_id, v_id, fr.fee_head_id, fr.amount_poisha, fr.vat_mode, fr.vat_bp,
           fr.vat_poisha, fr.commission_bp, fr.commission_mode, fr.commission_poisha
    from fee_head_rates fr
    where fr.center_id = p_center_id
      and fr.rate_profile_id = (
        select rp.id from rate_profiles rp
        where rp.center_id = p_center_id and rp.status = 'published'
        order by rp.version desc
        limit 1
      )
    on conflict (rate_profile_id, fee_head_id) do nothing;
  end if;

  return v_id;
end;
$$;

revoke all on function public.create_or_update_draft_rate_profile(
  uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb, bigint, text, bigint
) from public, anon, authenticated;
grant execute on function public.create_or_update_draft_rate_profile(
  uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb, bigint, text, bigint
) to service_role;

-- 4. publish_rate_profile (percentage 100% guard only) ----------------------
create or replace function public.publish_rate_profile(
  p_center_id uuid,
  p_profile_id uuid,
  p_actor_id uuid
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_number int;
  v_status text;
  v_effective_from date;
  v_vat_mode text;
  v_vat_bp int;
  v_commission_mode text;
  v_comm_bp int;
  v_max_charge_bp int;
  v_uncovered_method text;
  v_missing_head text;
  v_next_version int;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id
    and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('admin', 'owner', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  perform pg_advisory_xact_lock((1003 << 16) | (v_center_number & 65535), 1);

  select status, effective_from, vat_mode, vat_bp, commission_mode, commission_bp
  into v_status, v_effective_from, v_vat_mode, v_vat_bp, v_commission_mode, v_comm_bp
  from rate_profiles where id = p_profile_id and center_id = p_center_id;

  if v_status is null then
    raise exception '404 rate_profile_not_found';
  end if;

  if v_status != 'draft' then
    raise exception '422 cannot_publish_non_draft';
  end if;

  if v_effective_from < (now() at time zone 'Asia/Dhaka')::date then
    raise exception '422 cannot_backdate_rate_profile';
  end if;

  -- Only percentage components count toward the 100% guard. Fixed-mode rows
  -- carry basis points of zero by constraint, so fixed rows never cause a false
  -- positive here.
  select max(case when charge_mode = 'fixed' then 0 else charge_bp end)
  into v_max_charge_bp
  from method_rates where rate_profile_id = p_profile_id and center_id = p_center_id;
  if (
    case when v_vat_mode = 'manual' then 0 else v_vat_bp end
    + case when v_commission_mode = 'fixed' then 0 else v_comm_bp end
    + coalesce(v_max_charge_bp, 0)
  ) > 10000 then
    raise exception '422 deductions_exceed_100_percent';
  end if;

  select pm.code into v_uncovered_method
  from payment_methods pm
  where pm.center_id = p_center_id
    and pm.active = true
    and not exists (
      select 1 from method_rates mr
      where mr.rate_profile_id = p_profile_id
        and mr.center_id = p_center_id
        and mr.method_id = pm.id
    )
  limit 1;

  if v_uncovered_method is not null then
    raise exception '422 method_not_covered_in_published_profile';
  end if;

  -- Plan 024 §8.3: every active fee head needs a row before the profile applies.
  select fh.code into v_missing_head
  from fee_heads fh
  where fh.center_id = p_center_id
    and fh.active = true
    and not exists (
      select 1 from fee_head_rates fhr
      where fhr.center_id = p_center_id
        and fhr.rate_profile_id = p_profile_id
        and fhr.fee_head_id = fh.id
    )
  limit 1;

  if v_missing_head is not null then
    raise exception '422 fee_head_rates_incomplete';
  end if;

  select coalesce(max(version), 0) + 1 into v_next_version
  from rate_profiles where center_id = p_center_id and status = 'published';

  update rate_profiles
  set status = 'published',
      version = v_next_version,
      published_at = now()
  where id = p_profile_id and center_id = p_center_id and status = 'draft';

  perform log_audit_event(
    p_center_id, p_actor_id, 'rate_profile.publish', 'rate_profiles', p_profile_id::text,
    jsonb_build_object('status', 'draft'),
    jsonb_build_object('status', 'published', 'version', v_next_version, 'effective_from', v_effective_from)
  );
end;
$$;

revoke all on function public.publish_rate_profile(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_rate_profile(uuid, uuid, uuid) to service_role;

-- 5. rpc_clone_center_rates (copies dual-mode columns and per-method bearer) -
create or replace function public.rpc_clone_center_rates(
  p_actor_id uuid,
  p_target_center_id uuid,
  p_source_center_id uuid
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_role user_role;
  v_target_center_number int;
  v_source_profile_id uuid;
  v_source_vat_mode text;
  v_source_vat_bp int;
  v_source_commission_base text;
  v_source_commission_bp int;
  v_source_charges_borne_by text;
  v_source_vat_poisha bigint;
  v_source_commission_mode text;
  v_source_commission_poisha bigint;
  v_version int;
  v_draft_id uuid;
  v_method record;
  v_source_method_id uuid;
  v_charge_bp int;
  v_charge_mode text;
  v_charge_poisha bigint;
  v_charge_borne_by text;
begin
  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_target_center_id::text, true);

  -- 1. Only the platform seat may clone. A centre profile still wins when the actor
  -- holds one, exactly as the step-13 overrides resolve their actor.
  select role into v_actor_role
  from profiles
  where id = p_actor_id
    and (center_id = p_target_center_id or center_id is null)
    and active = true
  order by center_id nulls last
  limit 1;

  if v_actor_role is distinct from 'super_admin' then
    raise exception '403 unauthorized';
  end if;

  -- 2. Both centres must exist.
  select center_number into v_target_center_number from centers where id = p_target_center_id;
  if v_target_center_number is null then
    raise exception '422 center_not_found';
  end if;

  if not exists (select 1 from centers where id = p_source_center_id) then
    raise exception '422 center_not_found';
  end if;

  -- 3. The source centre's latest published profile is the template.
  select id, vat_mode, vat_bp, vat_poisha, commission_base, commission_bp,
         commission_mode, commission_poisha, charges_borne_by
  into v_source_profile_id, v_source_vat_mode, v_source_vat_bp, v_source_vat_poisha,
       v_source_commission_base, v_source_commission_bp, v_source_commission_mode,
       v_source_commission_poisha, v_source_charges_borne_by
  from rate_profiles
  where center_id = p_source_center_id and status = 'published'
  order by version desc
  limit 1;

  if v_source_profile_id is null then
    raise exception '422 source_rate_profile_not_found';
  end if;

  -- 4. Rate-version lock on the target (Class 1003), the same key publish_rate_profile
  -- takes on this centre.
  perform pg_advisory_xact_lock((1003 << 16) | (v_target_center_number & 65535), 1);

  -- 5. The new draft. Effective today in Asia/Dhaka: publish_rate_profile refuses a
  -- backdated profile, and the clone is meant to apply from the day it is made.
  select coalesce(max(version), 0) + 1 into v_version
  from rate_profiles where center_id = p_target_center_id;

  insert into rate_profiles (
    center_id, version, status, effective_from, vat_mode, vat_bp, vat_poisha,
    commission_base, commission_bp, commission_mode, commission_poisha,
    charges_borne_by, note, created_by
  ) values (
    p_target_center_id, v_version, 'draft', (now() at time zone 'Asia/Dhaka')::date,
    v_source_vat_mode, v_source_vat_bp, v_source_vat_poisha,
    v_source_commission_base, v_source_commission_bp,
    coalesce(v_source_commission_mode, 'percent'), v_source_commission_poisha,
    v_source_charges_borne_by,
    'Cloned from center ' || p_source_center_id::text, p_actor_id
  )
  returning id into v_draft_id;

  -- 6. One rate per active target method, matched to the source by code. A method the
  -- target has and the source does not is written at 0 bp, so publish_rate_profile's
  -- coverage check is satisfied by the target's own method list.
  for v_method in
    select id, code
    from payment_methods
    where center_id = p_target_center_id and active = true
    order by sort_order, id
  loop
    v_source_method_id := null;
    v_charge_bp := 0;
    v_charge_mode := 'percent';
    v_charge_poisha := 0;
    v_charge_borne_by := coalesce(v_source_charges_borne_by, 'business');

    select pm.id into v_source_method_id
    from payment_methods pm
    where pm.center_id = p_source_center_id and pm.code = v_method.code;

    if v_source_method_id is not null then
      select mr.charge_bp, mr.charge_mode, mr.charge_poisha, mr.charges_borne_by
      into v_charge_bp, v_charge_mode, v_charge_poisha, v_charge_borne_by
      from method_rates mr
      where mr.center_id = p_source_center_id
        and mr.rate_profile_id = v_source_profile_id
        and mr.method_id = v_source_method_id;
      v_charge_bp := coalesce(v_charge_bp, 0);
      v_charge_mode := coalesce(v_charge_mode, 'percent');
      v_charge_poisha := coalesce(v_charge_poisha, 0);
      v_charge_borne_by := coalesce(v_charge_borne_by, coalesce(v_source_charges_borne_by, 'business'));
    end if;

    insert into method_rates (
      center_id, rate_profile_id, method_id, charge_bp, charge_mode, charge_poisha, charges_borne_by
    ) values (
      p_target_center_id, v_draft_id, v_method.id, v_charge_bp, v_charge_mode,
      v_charge_poisha, v_charge_borne_by
    );
  end loop;

  -- 6b. Per-head fee rates, matched by head code. The seed trigger inserted placeholder
  -- rows for each active target head; overwrite them from the source profile, or zero /
  -- manual / 0 / 0 when the source centre does not carry that head code.
  insert into fee_head_rates (
    center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha,
    commission_bp, commission_mode, commission_poisha
  )
  select
    p_target_center_id,
    v_draft_id,
    target_head.id,
    coalesce(src.amount_poisha, 0),
    coalesce(src.vat_mode, 'manual'),
    coalesce(src.vat_bp, 0),
    coalesce(src.vat_poisha, 0),
    coalesce(src.commission_bp, 0),
    coalesce(src.commission_mode, 'percent'),
    coalesce(src.commission_poisha, 0)
  from fee_heads target_head
  left join fee_heads source_head
    on source_head.center_id = p_source_center_id
   and source_head.code = target_head.code
  left join fee_head_rates src
    on src.center_id = p_source_center_id
   and src.rate_profile_id = v_source_profile_id
   and src.fee_head_id = source_head.id
  where target_head.center_id = p_target_center_id
    and target_head.active = true
  on conflict (rate_profile_id, fee_head_id) do update set
    amount_poisha = excluded.amount_poisha,
    vat_mode = excluded.vat_mode,
    vat_bp = excluded.vat_bp,
    vat_poisha = excluded.vat_poisha,
    commission_bp = excluded.commission_bp,
    commission_mode = excluded.commission_mode,
    commission_poisha = excluded.commission_poisha;

  -- 7. Publish the draft atomically; the seat is already admitted to this routine.
  perform publish_rate_profile(p_target_center_id, v_draft_id, p_actor_id);

  perform log_audit_event(
    p_target_center_id, p_actor_id, 'rate_profile.clone', 'rate_profiles', v_draft_id::text,
    null,
    jsonb_build_object(
      'source_center_id', p_source_center_id,
      'source_profile_id', v_source_profile_id,
      'cloned_profile_id', v_draft_id
    )
  );

  return v_draft_id;
end;
$$;

revoke all on function public.rpc_clone_center_rates(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.rpc_clone_center_rates(uuid, uuid, uuid) to service_role;

-- 6. rpc_push_sync_op (dual-mode snapshot integrity and arithmetic backstops) -
create or replace function public.rpc_push_sync_op(
  p_center_id uuid,
  p_device_id text,
  p_caller_id uuid,
  p_caller_role user_role,
  p_ops jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_results jsonb := '[]'::jsonb;
  v_op jsonb;
  v_op_id uuid;
  v_op_type text;
  v_entry_id uuid;
  v_entry_date date;
  v_entry_month date;
  v_month date;
  v_m record;
  v_client_created_at timestamptz;
  v_max_known_version int;
  v_server_hash text;
  v_existing_center uuid;
  v_existing_op_hash text;
  v_existing_result text;
  v_existing_reason text;
  v_existing_seq bigint;
  v_existing_num bigint;
  v_existing_creator uuid;
  v_orig_entry_hash text;
  v_device_revoked boolean := false;
  v_stale_threshold_poisha bigint := 5000000; -- 50,000 BDT
  v_center_number int;
  v_center_code text;
begin

  perform set_config('clt.audit_actor', coalesce(p_caller_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select center_number, code into v_center_number, v_center_code
  from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- 023 §6.3: a suspended or archived center accepts no writes from anyone,
  -- the platform's own callers included. Checked before any lock is taken.
  if not fn_center_writable(p_center_id) then
    raise exception '403 %', fn_center_write_block_reason(p_center_id);
  end if;

  -- The caller must be an active member of the center it pushes into, or the platform
  -- seat (center_id NULL), which has no device and pushes only audited amendments.
  -- Both alternatives live in this file because it is the definition that survives; the
  -- header explains why a re-issue anywhere else silently drops them.
  if not exists (
    select 1 from profiles
    where id = p_caller_id and center_id = p_center_id and active = true
  ) and not exists (
    select 1 from profiles
    where id = p_caller_id and center_id is null and role = 'super_admin' and active = true
  ) then
    raise exception '403 unauthorized';
  end if;

  -- 1. Multi-Month Advisory Locks in Ascending Order (PRD §7.2, Finding 2)
  -- Regex guards prevent malformed inputs from aborting the lock gathering query
  for v_m in
    with extracted_months as (
      -- Direct entryDate on payload (create_entry)
      select date_trunc('month', (op->'payload'->>'entryDate')::date)::date as m
      from jsonb_array_elements(p_ops) op
      where (op->'payload'->>'entryDate') ~ '^\d{4}-\d{2}-\d{2}$'
      union
      -- Replacement entryDate (supersede_entry)
      select date_trunc('month', (op->'payload'->'replacement'->>'entryDate')::date)::date as m
      from jsonb_array_elements(p_ops) op
      where (op->'payload'->'replacement'->>'entryDate') ~ '^\d{4}-\d{2}-\d{2}$'
      union
      -- DB entry_date for void_entry, request_void, and original entry of supersede_entry
      select date_trunc('month', e.entry_date)::date as m
      from jsonb_array_elements(p_ops) op
      join entries e on e.id in (
        case when (op->'payload'->>'entryId') ~ '^[0-9a-fA-F-]{36}$' then (op->'payload'->>'entryId')::uuid else null end,
        case when (op->'payload'->>'originalEntryId') ~ '^[0-9a-fA-F-]{36}$' then (op->'payload'->>'originalEntryId')::uuid else null end
      )
      where e.center_id = p_center_id
    )
    select distinct m from extracted_months where m is not null order by m asc
  loop
    perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_m.m)::int * 12 + extract(month from v_m.m)::int);
  end loop;

  -- 2. Sequence Advisory Lock (PRD §7.2 Step 2)
  perform pg_advisory_xact_lock((1002 << 16) | (v_center_number & 65535), 1);

  -- 3. Device Presence Registration & Revocation Check (H3, M4)
  select exists (
    select 1 from devices where center_id = p_center_id and device_id = p_device_id and revoked = true
  ) into v_device_revoked;

  -- A platform caller has no device row in this center (devices reference a center
  -- profile), so there is no presence to register; the revocation check above already
  -- found no device and therefore does not block it.
  if not v_device_revoked and exists (
    select 1 from profiles where id = p_caller_id and center_id = p_center_id
  ) then
    perform upsert_device_sync_state(p_center_id, p_device_id, p_caller_id, null);
  end if;

  -- 4. Process Each Operation inside Isolated Subtransaction (F48)
  for v_op in select * from jsonb_array_elements(p_ops) loop
    begin
      v_op_id := (v_op->>'opId')::uuid;
      v_op_type := v_op->>'type';
      v_client_created_at := (v_op->>'clientCreatedAt')::timestamptz;

      -- Canonical RFC 8785 SHA-256 hash computed in SvelteKit layer, with database SHA-256 fallback
      -- digest() lives in Supabase's 'extensions' schema; the pinned search_path
      -- (public, pg_temp) cannot resolve the unqualified name, so qualify it.
      v_server_hash := coalesce(v_op->>'serverHash', encode(extensions.digest((v_op->'payload')::text, 'sha256'), 'hex'));

      -- Check device revocation inside subtransaction (PRD §9.1, Test #62)
      if v_device_revoked then
        raise exception 'device_revoked';
      end if;

      -- A. Idempotency Check on op_id First (PRD §9.1 Step 6c, Finding 8, Test #61)
      -- op_id is globally unique; a different center's op_id is rejected without
      -- reading or overwriting its row.
      select center_id, payload_hash, result, reason
      into v_existing_center, v_existing_op_hash, v_existing_result, v_existing_reason
      from sync_ops where op_id = v_op_id;

      if v_existing_center is not null and v_existing_center <> p_center_id then
        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'op_id_conflict_foreign_center');
        continue;
      end if;

      if v_existing_op_hash is not null then
        if v_existing_op_hash = v_server_hash then
          if v_existing_result = 'ok' then
            -- Fetch server_seq and entry_number if create_entry op
            select server_seq, entry_number into v_existing_seq, v_existing_num
            from entries
            where id = (select entry_id from sync_ops where op_id = v_op_id and center_id = p_center_id)
              and center_id = p_center_id;

            v_results := v_results || jsonb_build_object(
              'opId', v_op_id,
              'status', 'duplicate',
              'server_seq', v_existing_seq,
              'entry_number', v_existing_num,
              'reason', v_existing_reason
            );
          else
            v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', v_existing_result, 'reason', v_existing_reason);
          end if;
          continue;
        else
          -- Altered payload for same op_id: log tamper detected and reject directly
          perform log_audit_event(
            p_center_id, p_caller_id, 'security.tamper_detected', 'sync_ops', v_op_id::text,
            null,
            jsonb_build_object('op_id', v_op_id, 'error', 'op_id_conflict_tampered')
          );
          insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, result, resolution_status, reason)
          values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, 'rejected', 'pending', 'op_id_conflict_tampered')
          on conflict (op_id) do update set reason = EXCLUDED.reason, result = 'rejected', resolution_status = 'pending';

          v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'op_id_conflict_tampered');
          continue;
        end if;
      end if;

      -- B. Transport Integrity Verification (Finding 8)
      if (v_op->>'payloadHash') is not null and (v_op->>'payloadHash') != v_server_hash then
        perform log_audit_event(
          p_center_id, p_caller_id, 'security.tamper_detected', 'sync_ops', v_op_id::text,
          null,
          jsonb_build_object('op_id', v_op_id, 'client_hash', v_op->>'payloadHash', 'server_hash', v_server_hash)
        );
        insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, result, resolution_status, reason)
        values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, 'rejected', 'pending', 'payload_hash_mismatch');

        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'payload_hash_mismatch');
        continue;
      end if;

      -- C. Clock Skew and Age Validations (PRD §9.1 Step 6d, 6e)
      if v_client_created_at > (now() + interval '5 minutes') then
        raise exception 'future_timestamp_skew';
      end if;

      if v_client_created_at + fn_center_retention_offset(p_center_id) < (now() - interval '90 days') then
        raise exception 'queue_expired_needs_review';
      end if;

      -- D. Route Operation Types
      -- A student is written before the fee entries that point at it (plan 024 §5).
      if v_op_type = 'create_student' then
        declare
          v_student uuid := (v_op->'payload'->>'id')::uuid;
          v_existing_student uuid;
          v_roll text;
        begin
          if v_student is null then
            raise exception 'missing_student_id';
          end if;

          select id, roll_no into v_existing_student, v_roll
          from students where id = v_student and center_id = p_center_id;

          if v_existing_student is not null then
            v_results := v_results || jsonb_build_object(
              'opId', v_op_id, 'status', 'duplicate', 'studentId', v_student, 'roll_no', v_roll
            );
            continue;
          end if;

          v_roll := (admin_manage_student(p_caller_id, p_center_id, 'create', v_student, v_op->'payload')->>'roll_no');

          insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, result, resolution_status)
          values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, 'ok', 'resolved');

          v_results := v_results || jsonb_build_object(
            'opId', v_op_id, 'status', 'ok', 'studentId', v_student, 'roll_no', v_roll
          );
        end;

      elsif v_op_type = 'create_entry' then
        declare
          v_gross bigint;
          v_vat bigint;
          v_comm bigint;
          v_charge bigint;
          v_biz_charge bigint;
          v_cust_charge bigint;
          v_net bigint;
          v_method_id uuid;
          v_method_active boolean;
          v_requires_txn_ref boolean;
          v_rate_profile_id uuid;
          v_snapshot jsonb;
          v_sub_id uuid;
          v_sub_ver int;
          v_sub_eff date;
          v_exp_id uuid;
          v_dev_rate_ver int;
          v_dev_rate_at timestamptz;
          v_latest_published_id uuid;
          v_stale_rates boolean := false;
          v_stale_status text := 'none';
          v_dup_txn boolean := false;
          v_txn_ref text;
          v_any_profile_for_date boolean;
          v_expected_charge_bp int;
          v_expected_charge_mode text;
          v_expected_charge_poisha bigint;
          v_expected_borne_by text;
          v_expected_vat_mode text;
          v_expected_vat_bp int;
          v_expected_comm_bp int;
          v_expected_comm_mode text;
          v_expected_comm_poisha bigint;
          v_expected_comm_base text;
          v_expected_version int;
          v_student_id uuid;
          v_fee_head_id uuid;
          v_period_month date;
          v_override_reason text;
          v_fee_amount bigint;
          v_head_kind text;
          v_student_name text;
          v_fee_vat_mode text;
          v_fee_vat_bp int;
          v_fee_vat_poisha bigint;
          v_fee_comm_bp int;
          v_fee_comm_mode text;
          v_fee_comm_poisha bigint;
        begin
          v_entry_id := (v_op->'payload'->>'id')::uuid;
          v_entry_date := (v_op->'payload'->>'entryDate')::date;
          v_month := date_trunc('month', v_entry_date)::date;

          -- Plan 024 §8.3: a fee entry names a student and a head.
          v_student_id := nullif(v_op->'payload'->>'studentId', '')::uuid;
          v_fee_head_id := nullif(v_op->'payload'->>'feeHeadId', '')::uuid;
          v_period_month := nullif(v_op->'payload'->>'periodMonth', '')::date;
          v_override_reason := nullif(btrim(coalesce(v_op->'payload'->>'feeAmountOverrideReason', '')), '');

          if (v_student_id is null) <> (v_fee_head_id is null) then
            raise exception 'invalid_fee_shape';
          end if;

          -- Month Closed Check (PRD §7.3, §9.1)
          if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
            raise exception 'month_closed';
          end if;

          -- Rate Profile Watermark & Date Matching Order (Anti-Cherry-Picking)
          if v_op->>'maxKnownRateVersion' is null then
            raise exception 'missing_rate_watermark';
          end if;
          v_max_known_version := (v_op->>'maxKnownRateVersion')::int;
          v_rate_profile_id := (v_op->'payload'->>'rateProfileId')::uuid;

          -- Step 1: Check if ANY published profile covers the entry date in this center
          select exists (
            select 1 from rate_profiles
            where center_id = p_center_id and status = 'published' and effective_from <= v_entry_date
          ) into v_any_profile_for_date;

          if not v_any_profile_for_date then
            raise exception 'no_rate_profile_for_date';
          end if;

          -- Step 2: Verify submitted rate profile exists, is published, and is this center's
          select id, version, effective_from into v_sub_id, v_sub_ver, v_sub_eff
          from rate_profiles
          where id = v_rate_profile_id and center_id = p_center_id and status = 'published';

          if v_sub_id is null then
            raise exception 'rate_profile_not_found';
          end if;

          -- Step 3: Anti-Cherry-Picking Check: resolve highest applicable version known to client
          select id into v_exp_id
          from rate_profiles
          where center_id = p_center_id
            and status = 'published' and effective_from <= v_entry_date and version <= v_max_known_version
          order by effective_from desc, version desc limit 1;

          if v_sub_id != v_exp_id then
            raise exception 'rate_profile_date_mismatch';
          end if;

          -- Device Watermark Grounding (H3, H4)
          select last_rate_version, last_rate_version_at into v_dev_rate_ver, v_dev_rate_at
          from devices where center_id = p_center_id and device_id = p_device_id and user_id = p_caller_id;
          if v_dev_rate_ver is not null and v_max_known_version < v_dev_rate_ver and v_client_created_at > v_dev_rate_at then
            raise exception 'rate_profile_date_mismatch';
          end if;

          -- Check Stale Rates (> 50,000 BDT triggers review)
          select id into v_latest_published_id
          from rate_profiles
          where center_id = p_center_id
            and status = 'published' and effective_from <= (now() at time zone 'Asia/Dhaka')::date
          order by effective_from desc, version desc limit 1;

          if v_latest_published_id is not null and v_rate_profile_id != v_latest_published_id then
            v_stale_rates := true;
            if (v_op->'payload'->>'grossPoisha')::bigint > v_stale_threshold_poisha then
              v_stale_status := 'flagged';
            end if;
          end if;

          v_method_id := (v_op->'payload'->>'methodId')::uuid;
          v_gross := (v_op->'payload'->>'grossPoisha')::bigint;
          v_vat := (v_op->'payload'->>'vatPoisha')::bigint;
          v_comm := (v_op->'payload'->>'commissionPoisha')::bigint;
          v_charge := (v_op->'payload'->>'chargePoisha')::bigint;
          v_biz_charge := coalesce((v_op->'payload'->>'businessChargePoisha')::bigint, 0);
          v_cust_charge := coalesce((v_op->'payload'->>'customerChargePoisha')::bigint, 0);
          v_net := coalesce((v_op->'payload'->>'netAfterDeductionsPoisha')::bigint, (v_op->'payload'->>'netPoisha')::bigint, 0);
          v_snapshot := v_op->'payload'->'snapshot';

          -- Engine Version Check
          if coalesce((v_snapshot->>'engineVersion')::int, 0) != 1 then
            raise exception 'upgrade_required';
          end if;

          -- Payment Method Active & Reference Validation (scoped to the center)
          select active, requires_txn_ref into v_method_active, v_requires_txn_ref
          from payment_methods where id = v_method_id and center_id = p_center_id;
          if v_method_active is not true then
            raise exception 'inactive_payment_method';
          end if;

          v_txn_ref := nullif(upper(trim(coalesce(v_op->'payload'->>'txnRef', ''))), '');
          if v_requires_txn_ref and v_txn_ref is null then
            raise exception 'missing_txn_ref';
          end if;

          -- Snapshot Integrity Check (PRD §6.5 item 3, §16.2 Test #1, F1)
          select version, vat_mode, vat_bp, commission_bp, commission_base,
                 commission_mode, commission_poisha
          into v_expected_version, v_expected_vat_mode, v_expected_vat_bp,
               v_expected_comm_bp, v_expected_comm_base,
               v_expected_comm_mode, v_expected_comm_poisha
          from rate_profiles where id = v_rate_profile_id and center_id = p_center_id;

          if v_fee_head_id is not null then
            -- The student and the head must belong to this center, and the head
            -- must have a rate in the effective profile.
            select s.name, fh.kind into v_student_name, v_head_kind
            from students s
            join fee_heads fh on fh.id = v_fee_head_id and fh.center_id = s.center_id
            where s.id = v_student_id and s.center_id = p_center_id
              and s.status = 'active';

            if v_student_name is null then
              raise exception 'student_not_found_or_inactive';
            end if;

            select fr.amount_poisha, fr.vat_mode, fr.vat_bp, fr.vat_poisha, fr.commission_bp,
                   fr.commission_mode, fr.commission_poisha
            into v_fee_amount, v_fee_vat_mode, v_fee_vat_bp, v_fee_vat_poisha,
                 v_fee_comm_bp, v_fee_comm_mode, v_fee_comm_poisha
            from fee_head_rates fr
            where fr.center_id = p_center_id
              and fr.rate_profile_id = v_rate_profile_id
              and fr.fee_head_id = v_fee_head_id;

            if v_fee_amount is null then
              raise exception 'fee_head_rate_missing';
            end if;

            -- The head carries the VAT and commission that apply to this payment.
            v_expected_vat_mode := v_fee_vat_mode;
            v_expected_vat_bp := v_fee_vat_bp;
            v_expected_comm_bp := v_fee_comm_bp;
            v_expected_comm_mode := v_fee_comm_mode;
            v_expected_comm_poisha := v_fee_comm_poisha;

            -- An amount that differs from the schedule needs a reason.
            if v_gross <> v_fee_amount and v_override_reason is null then
              raise exception 'fee_amount_override_reason_required';
            end if;

            -- A tuition or half-monthly fee names its month; an admission does not.
            if v_head_kind = 'admission' and v_period_month is not null then
              raise exception 'period_month_not_allowed';
            elsif v_head_kind in ('tuition', 'half') and v_period_month is null then
              raise exception 'period_month_required';
            end if;
          elsif v_period_month is not null or v_override_reason is not null then
            raise exception 'invalid_fee_shape';
          end if;

          select mr.charge_bp, mr.charge_mode, mr.charge_poisha,
                 coalesce(mr.charges_borne_by, 'business')
          into v_expected_charge_bp, v_expected_charge_mode, v_expected_charge_poisha,
               v_expected_borne_by
          from method_rates mr
          where mr.center_id = p_center_id
            and mr.rate_profile_id = v_rate_profile_id and mr.method_id = v_method_id;

          if v_snapshot is null or v_expected_charge_bp is null then
            raise exception 'invalid_snapshot_rules';
          end if;

          -- Compare all snapshot fields against published DB records
          if coalesce((v_snapshot->>'version')::int, (v_snapshot->>'rateProfileVersion')::int, 0) != v_expected_version
             or coalesce(v_snapshot->>'vatMode', v_snapshot->'vat'->>'mode', '') != v_expected_vat_mode
             or coalesce((v_snapshot->>'vatBp')::int, (v_snapshot->'vat'->>'bp')::int, (v_snapshot->'vat'->>'rateBp')::int, 0) != v_expected_vat_bp
             or coalesce((v_snapshot->>'commissionBp')::int, (v_snapshot->'commission'->>'bp')::int, 0) != v_expected_comm_bp
             or coalesce(v_snapshot->>'commissionBase', v_snapshot->'commission'->>'base', '') != v_expected_comm_base
             or coalesce((v_snapshot->>'methodFeeBp')::int, (v_snapshot->>'chargeBp')::int, (v_snapshot->'charges'->>'feeBp')::int, -1) != v_expected_charge_bp
             or coalesce(v_snapshot->>'chargesBorneBy', v_snapshot->'charges'->>'borneBy', '') != v_expected_borne_by
             or coalesce(v_snapshot->>'commissionMode', v_snapshot->'commission'->>'mode', 'percent') != coalesce(v_expected_comm_mode, 'percent')
             or coalesce(v_snapshot->>'commissionFixedPoisha', v_snapshot->'commission'->>'fixedPoisha', '0') != (case when v_expected_comm_mode = 'fixed' then v_expected_comm_poisha::text else '0' end)
             or coalesce(v_snapshot->>'chargeMode', v_snapshot->'charges'->>'mode', 'percent') != coalesce(v_expected_charge_mode, 'percent')
             or coalesce(v_snapshot->>'chargeFixedPoisha', v_snapshot->'charges'->>'fixedPoisha', '0') != (case when v_expected_charge_mode = 'fixed' then v_expected_charge_poisha::text else '0' end) then
            raise exception 'invalid_snapshot_rules';
          end if;

          -- Fee partitioning backstop
          if (v_biz_charge + v_cust_charge) != v_charge then
            raise exception 'invalid_fee_partition';
          end if;

          if v_expected_borne_by = 'customer' and (v_biz_charge != 0 or v_cust_charge != v_charge) then
            raise exception 'invalid_fee_partition';
          elsif v_expected_borne_by = 'business' and (v_cust_charge != 0 or v_biz_charge != v_charge) then
            raise exception 'invalid_fee_partition';
          end if;

          -- SQL Arithmetic Backstop Verification (Rule 3, Finding C3)
          if v_expected_charge_mode = 'fixed' then
            if v_charge != v_expected_charge_poisha then
              raise exception 'calc_mismatch';
            end if;
          elsif mul_bp(v_gross, v_expected_charge_bp) != v_charge then
            raise exception 'calc_mismatch';
          end if;

          if (v_op->'payload'->>'vatOverridePoisha') is not null then
            if nullif(btrim(coalesce(v_op->'payload'->>'vatOverrideReason', '')), '') is null then
              raise exception 'calc_mismatch';
            end if;
            if (v_op->'payload'->>'vatOverridePoisha')::bigint <> v_vat then
              raise exception 'calc_mismatch';
            end if;
          else
            if v_expected_vat_mode = 'percent_of_gross' then
              if mul_bp(v_gross, v_expected_vat_bp) != v_vat then
                raise exception 'calc_mismatch';
              end if;
            elsif v_expected_vat_mode = 'percent_inclusive' then
              declare
                v_divisor bigint := 10000 + v_expected_vat_bp;
                v_base bigint := round_half_up(v_gross * 10000, v_divisor);
              begin
                if (v_gross - v_base) != v_vat then
                  raise exception 'calc_mismatch';
                end if;
              end;
            end if;

            -- Plan 024 §8.3 manual fee VAT is a fixed amount fixed by the head. Free-text
            -- entries (v_fee_head_id is null) keep the manual counter VAT behaviour.
            if v_fee_head_id is not null
               and v_expected_vat_mode = 'manual'
               and v_vat <> v_fee_vat_poisha then
              raise exception 'calc_mismatch';
            end if;
          end if;

          if (v_op->'payload'->>'commissionOverridePoisha') is null then
            declare
              v_comm_base bigint := case when v_expected_comm_base = 'gross_minus_vat' then (v_gross - v_vat) else v_gross end;
            begin
              if v_expected_comm_mode = 'fixed' then
                if v_comm != v_expected_comm_poisha then
                  raise exception 'calc_mismatch';
                end if;
              elsif mul_bp(v_comm_base, v_expected_comm_bp) != v_comm then
                raise exception 'calc_mismatch';
              end if;
            end;
          end if;

          -- Conservation Identity
          if (v_vat + v_comm + v_biz_charge + v_net) != v_gross then
            raise exception 'calc_mismatch';
          end if;

          -- Entry Idempotency Check (M9, R-M8)
          select server_seq, entry_number, created_by into v_existing_seq, v_existing_num, v_existing_creator
          from entries where id = v_entry_id and center_id = p_center_id;
          if v_existing_seq is not null then
            if v_existing_creator = p_caller_id then
              -- Verify payload hash to ensure same creator didn't send altered payload
              select payload_hash into v_orig_entry_hash
              from sync_ops
              where entry_id = v_entry_id and center_id = p_center_id and op_type = 'create_entry' and result = 'ok';
              if v_orig_entry_hash is not null and v_orig_entry_hash != v_server_hash then
                perform log_audit_event(p_center_id, p_caller_id, 'security.tamper_detected', 'entries', v_entry_id::text, null, jsonb_build_object('error', 'entry_id_payload_tampered'));
                v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'entry_id_conflict_tampered');
                continue;
              else
                v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'duplicate', 'server_seq', v_existing_seq, 'entry_number', v_existing_num);
                continue;
              end if;
            else
              perform log_audit_event(p_center_id, p_caller_id, 'security.tamper_detected', 'entries', v_entry_id::text, null, jsonb_build_object('error', 'entry_id_creator_mismatch'));
              v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'entry_id_conflict_tampered');
              continue;
            end if;
          end if;

          -- Check duplicate reference among active entries of this center
          select exists (
            select 1 from entries
            where center_id = p_center_id
              and method_id = v_method_id and txn_ref = v_txn_ref and status = 'active'
          ) into v_dup_txn;

          -- Insert new entry
          insert into entries (
            id, center_id, entry_date, customer_name, sub_qty, sub_description, txn_ref,
            method_id, gross_poisha, rate_profile_id, snapshot,
            student_id, fee_head_id, period_month, fee_amount_override_reason,
            vat_input_poisha, vat_override_poisha, vat_override_reason,
            commission_override_poisha, commission_override_reason,
            vat_poisha, commission_poisha, charge_poisha, business_charge_poisha,
            customer_charge_poisha, net_poisha, notes, created_by,
            device_id, client_created_at, dup_txn_flag, stale_rates, stale_review_status
          ) values (
            v_entry_id, p_center_id, v_entry_date,
            coalesce(v_student_name, v_op->'payload'->>'customerName'),
            coalesce((v_op->'payload'->>'subQty')::int, 1), v_op->'payload'->>'subDescription',
            v_txn_ref, v_method_id, v_gross,
            v_rate_profile_id, v_snapshot,
            v_student_id, v_fee_head_id, v_period_month, v_override_reason,
            (v_op->'payload'->>'vatInputPoisha')::bigint, (v_op->'payload'->>'vatOverridePoisha')::bigint,
            v_op->'payload'->>'vatOverrideReason', (v_op->'payload'->>'commissionOverridePoisha')::bigint,
            v_op->'payload'->>'commissionOverrideReason',
            v_vat, v_comm, v_charge, v_biz_charge, v_cust_charge, v_net,
            v_op->'payload'->>'notes', p_caller_id, p_device_id, v_client_created_at,
            v_dup_txn, v_stale_rates, v_stale_status
          );

          insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, entry_id, payload, payload_hash, client_created_at, supersedes_rejected_op_id, result, resolution_status)
          values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_entry_id, v_op->'payload', v_server_hash, v_client_created_at, (v_op->>'supersedesRejectedOpId')::uuid, 'ok', 'resolved');

          if (v_op->>'supersedesRejectedOpId') is not null then
            update sync_ops set resolution_status = 'resolved'
            where op_id = (v_op->>'supersedesRejectedOpId')::uuid and center_id = p_center_id;
          end if;

          perform log_audit_event(
            p_center_id, p_caller_id, 'entry.create', 'entries', v_entry_id::text,
            null,
            -- Design §6.7: record the actor's role at the write boundary instead of
            -- inventing a second audit action name for a platform write.
            jsonb_build_object('gross', v_gross, 'vat', v_vat, 'commission', v_comm, 'charge', v_charge, 'net', v_net, 'snapshot', v_snapshot, 'method_id', v_method_id, 'entry_date', v_entry_date, 'actor_role', p_caller_role)
          );

          v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'ok');
        end;

      elsif v_op_type = 'supersede_entry' then
        -- The platform seat may supersede through this chain too (plan 023 step 11). The
        -- gate is separate from rpc_supersede_entry's own, so omitting it here refuses
        -- the seat even though the RPC would have admitted it.
        if p_caller_role is null or p_caller_role not in ('admin', 'owner', 'super_admin') then
          raise exception '403 unauthorized';
        end if;
        perform rpc_supersede_entry(
          p_center_id,
          (v_op->'payload'->>'originalEntryId')::uuid,
          v_op->'payload'->'replacement',
          p_caller_id
        );
        insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, supersedes_rejected_op_id, result, resolution_status)
        values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, (v_op->>'supersedesRejectedOpId')::uuid, 'ok', 'resolved');

        if (v_op->>'supersedesRejectedOpId') is not null then
          update sync_ops set resolution_status = 'resolved'
          where op_id = (v_op->>'supersedesRejectedOpId')::uuid and center_id = p_center_id;
        end if;

        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'ok');

      elsif v_op_type = 'void_entry' then
        -- The platform seat may void through this chain (plan 023 step 11).
        if p_caller_role is null or p_caller_role not in ('admin', 'owner', 'super_admin') then
          raise exception '403 unauthorized';
        end if;

        select date_trunc('month', entry_date)::date into v_entry_month
        from entries where id = (v_op->'payload'->>'entryId')::uuid and center_id = p_center_id;

        if exists (select 1 from month_closes where center_id = p_center_id and month = v_entry_month and status = 'closed') then
          raise exception '422 month_closed';
        end if;

        update entries
        set status = 'voided', voided_by = p_caller_id, voided_at = now(),
            void_reason = coalesce(v_op->'payload'->>'reason', 'Voided by admin')
        where id = (v_op->'payload'->>'entryId')::uuid and center_id = p_center_id and status = 'active';

        if not found then
          raise exception '422 cannot_void_non_active';
        end if;

        insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, entry_id, payload, payload_hash, client_created_at, result, resolution_status)
        values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, (v_op->'payload'->>'entryId')::uuid, v_op->'payload', v_server_hash, v_client_created_at, 'ok', 'resolved');

        -- Design §6.7: the role travels with every amendment, not only creation, so the
        -- trail can tell a platform void from one an owner performed.
        perform log_audit_event(p_center_id, p_caller_id, 'entry.void', 'entries', v_op->'payload'->>'entryId', jsonb_build_object('status', 'active'), jsonb_build_object('status', 'voided', 'actor_role', p_caller_role));

        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'ok');

      elsif v_op_type = 'request_void' then
        select date_trunc('month', entry_date)::date into v_entry_month
        from entries where id = (v_op->'payload'->>'entryId')::uuid and center_id = p_center_id;

        if exists (select 1 from month_closes where center_id = p_center_id and month = v_entry_month and status = 'closed') then
          raise exception '422 month_closed';
        end if;

        update entries
        set void_requested_by = p_caller_id, void_requested_at = now(),
            void_request_reason = v_op->'payload'->>'reason'
        where id = (v_op->'payload'->>'entryId')::uuid and center_id = p_center_id and status = 'active'
          and (created_by = p_caller_id or p_caller_role in ('admin', 'owner'));

        if not found then
          raise exception '422 cannot_void_non_active';
        end if;

        insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, entry_id, payload, payload_hash, client_created_at, result, resolution_status)
        values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, (v_op->'payload'->>'entryId')::uuid, v_op->'payload', v_server_hash, v_client_created_at, 'ok', 'resolved');

        perform log_audit_event(p_center_id, p_caller_id, 'entry.void_request', 'entries', v_op->'payload'->>'entryId', null, jsonb_build_object('void_requested_by', p_caller_id, 'actor_role', p_caller_role));

        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'ok');

      elsif v_op_type = 'discard_rejected_entry' then
        declare
          v_target_op_id uuid := (v_op->'payload'->>'rejectedOpId')::uuid;
        begin
          if length(trim(coalesce(v_op->'payload'->>'reason', ''))) = 0 then
            raise exception '422 missing_discard_reason';
          end if;

          update sync_ops
          set resolution_status = 'discarded'
          where op_id = v_target_op_id and center_id = p_center_id and result = 'rejected'
            and (actor_id = p_caller_id or p_caller_role in ('admin', 'owner'));

          if not found then
            raise exception '403 unauthorized';
          end if;

          insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, result, resolution_status)
          values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, 'ok', 'resolved');

          perform log_audit_event(p_center_id, p_caller_id, 'entry.discard_rejected', 'sync_ops', v_target_op_id::text, jsonb_build_object('result', 'rejected'), jsonb_build_object('resolution_status', 'discarded'));

          v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'ok');
        end;

      else
        raise exception '400 unsupported_operation_type';
      end if;

    exception when others then
      -- Record failure inside subtransaction without aborting push batch
      declare
        v_err_reason text := SQLERRM;
      begin
        if v_err_reason like '%device_revoked%' then v_err_reason := 'device_revoked';
        elsif v_err_reason like '%invalid_snapshot_rules%' then v_err_reason := 'invalid_snapshot_rules';
        elsif v_err_reason like '%month_closed%' then v_err_reason := 'month_closed';
        elsif v_err_reason like '%rate_profile_date_mismatch%' then v_err_reason := 'rate_profile_date_mismatch';
        elsif v_err_reason like '%no_rate_profile_for_date%' then v_err_reason := 'no_rate_profile_for_date';
        elsif v_err_reason like '%future_timestamp_skew%' then v_err_reason := 'future_timestamp_skew';
        elsif v_err_reason like '%queue_expired_needs_review%' then v_err_reason := 'queue_expired_needs_review';
        elsif v_err_reason like '%missing_rate_watermark%' then v_err_reason := 'missing_rate_watermark';
        elsif v_err_reason like '%upgrade_required%' then v_err_reason := 'upgrade_required';
        elsif v_err_reason like '%missing_txn_ref%' then v_err_reason := 'missing_txn_ref';
        elsif v_err_reason like '%calc_mismatch%' then v_err_reason := 'calc_mismatch';
        elsif v_err_reason like '%cannot_void_non_active%' then v_err_reason := 'cannot_void_non_active';
        elsif v_err_reason like '%cannot_supersede_non_active%' then v_err_reason := 'cannot_supersede_non_active';
        elsif v_err_reason like '%missing_discard_reason%' then v_err_reason := 'missing_discard_reason';
        elsif v_err_reason like '%fee_head_rate_missing%' then v_err_reason := 'fee_head_rate_missing';
        elsif v_err_reason like '%fee_amount_override_reason_required%' then v_err_reason := 'fee_amount_override_reason_required';
        elsif v_err_reason like '%period_month_required%' then v_err_reason := 'period_month_required';
        elsif v_err_reason like '%period_month_not_allowed%' then v_err_reason := 'period_month_not_allowed';
        elsif v_err_reason like '%student_not_found_or_inactive%' then v_err_reason := 'student_not_found_or_inactive';
        elsif v_err_reason like '%invalid_fee_shape%' then v_err_reason := 'invalid_fee_shape';
        elsif v_err_reason like '%center_id_not_set%' then v_err_reason := 'center_id_not_set';
        elsif v_err_reason like '%roll_range_exhausted%' then v_err_reason := 'roll_range_exhausted';
        elsif v_err_reason like '%op_id_conflict_tampered%' then v_err_reason := 'op_id_conflict_tampered';
        elsif v_err_reason like '%403%' then v_err_reason := 'unauthorized';
        end if;

        -- Persistent audit logging inside exception handler
        if v_err_reason in ('calc_mismatch', 'invalid_snapshot_rules') then
          perform log_audit_event(p_center_id, p_caller_id, 'sync.calc_mismatch', 'sync_ops', v_op_id::text, null, jsonb_build_object('op_id', v_op_id, 'reason', v_err_reason));
        elsif v_err_reason like '%tamper%' then
          perform log_audit_event(p_center_id, p_caller_id, 'security.tamper_detected', 'sync_ops', v_op_id::text, null, jsonb_build_object('op_id', v_op_id, 'reason', v_err_reason));
        end if;

        insert into sync_ops (op_id, center_id, actor_id, device_id, op_type, payload, payload_hash, client_created_at, result, resolution_status, reason)
        values (v_op_id, p_center_id, p_caller_id, p_device_id, v_op_type, v_op->'payload', v_server_hash, v_client_created_at, 'rejected', 'pending', v_err_reason)
        on conflict (op_id) do update set reason = EXCLUDED.reason, result = 'rejected', resolution_status = 'pending';

        v_results := v_results || jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', v_err_reason);
      end;
    end;
  end loop;

  return jsonb_build_object('results', v_results);
end;
$$;

revoke all on function public.rpc_push_sync_op(uuid, text, uuid, user_role, jsonb) from public, anon, authenticated;
grant execute on function public.rpc_push_sync_op(uuid, text, uuid, user_role, jsonb) to service_role;

-- 7. rpc_supersede_entry (same dual-mode snapshot and arithmetic backstops) ---
create or replace function public.rpc_supersede_entry(
  p_center_id uuid,
  p_original_id uuid,
  p_new_entry jsonb,
  p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_number int;
  v_orig_date date;
  v_new_date date;
  v_orig_month date;
  v_new_month date;
  v_orig_status entry_status;
  v_orig_entry_date date;
  v_orig_student_id uuid;
  v_orig_fee_head_id uuid;
  v_orig_period_month date;
  v_orig_fee_override_reason text;
  v_reassign_reason text;
  v_new_id uuid;
  v_new_seq bigint;
  v_new_num bigint;
  v_txn_ref text;
  v_dup_txn boolean;
  v_method_id uuid;
  v_method_active boolean;
  v_requires_txn_ref boolean;
  v_rate_profile_id uuid;
  v_expected_rate_profile_id uuid;
  v_expected_version int;
  v_expected_vat_mode text;
  v_expected_vat_bp int;
  v_expected_comm_bp int;
  v_expected_comm_base text;
  v_expected_charge_bp int;
  v_expected_charge_mode text;
  v_expected_charge_poisha bigint;
  v_expected_borne_by text;
  v_expected_comm_mode text;
  v_expected_comm_poisha bigint;
  v_snapshot jsonb;
  v_gross bigint;
  v_vat bigint;
  v_comm bigint;
  v_charge bigint;
  v_biz_charge bigint;
  v_cust_charge bigint;
  v_net bigint;
  v_stale_rates boolean := false;
  v_stale_status text := 'none';
  v_latest_published_id uuid;
  v_student_id uuid;
  v_fee_head_id uuid;
  v_period_month date;
  v_fee_amount bigint;
  v_fee_vat_mode text;
  v_fee_vat_bp int;
  v_fee_vat_poisha bigint;
  v_fee_comm_bp int;
  v_fee_comm_mode text;
  v_fee_comm_poisha bigint;
  v_fee_override_reason text;
begin

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- Two caller classes (plan 023 step 11): an active admin/owner of this center, or an
  -- active platform super_admin (center_id NULL) acting on it from /admin/super/ledger.
  select role, active into v_caller_role, v_caller_active
  from profiles where id = p_actor_id;
  if v_caller_active is not true then
    raise exception '403 unauthorized';
  end if;
  if v_caller_role = 'super_admin' then
    if not exists (select 1 from profiles where id = p_actor_id and center_id is null) then
      raise exception '403 unauthorized';
    end if;
  elsif v_caller_role is null or v_caller_role not in ('admin', 'owner')
        or not exists (select 1 from profiles where id = p_actor_id and center_id = p_center_id) then
    raise exception '403 unauthorized';
  end if;

  select entry_date, status, student_id, fee_head_id, period_month, fee_amount_override_reason
  into v_orig_date, v_orig_status, v_orig_student_id, v_orig_fee_head_id,
       v_orig_period_month, v_orig_fee_override_reason
  from entries where id = p_original_id and center_id = p_center_id;
  if v_orig_status is null then
    raise exception '422 parent_entry_not_found';
  end if;
  if v_orig_status != 'active' then
    raise exception '422 cannot_supersede_non_active';
  end if;

  v_new_date := (p_new_entry->>'entryDate')::date;
  if v_new_date is null then
    raise exception '422 missing_entry_date';
  end if;

  v_orig_month := date_trunc('month', v_orig_date)::date;
  v_new_month := date_trunc('month', v_new_date)::date;

  -- A plain supersede is a correction, not a closed-month reassignment: chk_reassign
  -- demands a reason and a different date whenever original_entry_date is set, so
  -- only a reassignment (PRD §7.3 / Finding #8) carries the original date.
  v_reassign_reason := nullif(trim(coalesce(p_new_entry->>'reassignReason', '')), '');
  if v_reassign_reason is not null then
    v_orig_entry_date := coalesce((p_new_entry->>'originalEntryDate')::date, v_orig_date);
    if v_orig_entry_date = v_new_date then
      raise exception '422 invalid_reassign_date';
    end if;
  else
    v_orig_entry_date := null;
  end if;

  -- Step 1: Ascending Month Locks (PRD §7.2)
  if v_orig_month <= v_new_month then
    perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_orig_month)::int * 12 + extract(month from v_orig_month)::int);
    if v_orig_month != v_new_month then
      perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_new_month)::int * 12 + extract(month from v_new_month)::int);
    end if;
  else
    perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_new_month)::int * 12 + extract(month from v_new_month)::int);
    perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_orig_month)::int * 12 + extract(month from v_orig_month)::int);
  end if;

  -- Month Closed Check
  if exists (
    select 1 from month_closes
    where center_id = p_center_id and month in (v_orig_month, v_new_month) and status = 'closed'
  ) then
    raise exception '422 month_closed';
  end if;

  -- Step 2: Sequence Lock
  perform pg_advisory_xact_lock((1002 << 16) | (v_center_number & 65535), 1);

  -- Step 3: Row Lock original entry
  select status, student_id, fee_head_id, period_month, fee_amount_override_reason
  into v_orig_status, v_orig_student_id, v_orig_fee_head_id, v_orig_period_month,
       v_orig_fee_override_reason
  from entries where id = p_original_id and center_id = p_center_id for update;
  if v_orig_status != 'active' then
    raise exception '422 cannot_supersede_non_active';
  end if;

  v_new_id := coalesce((p_new_entry->>'id')::uuid, gen_random_uuid());
  v_method_id := (p_new_entry->>'methodId')::uuid;
  v_txn_ref := nullif(upper(trim(coalesce(p_new_entry->>'txnRef', ''))), '');

  -- Validate payment method is active and belongs to this center
  select active, requires_txn_ref into v_method_active, v_requires_txn_ref
  from payment_methods where id = v_method_id and center_id = p_center_id;
  if v_method_active is null or v_method_active is not true then
    raise exception '422 inactive_payment_method';
  end if;

  if v_requires_txn_ref and v_txn_ref is null then
    raise exception '422 missing_txn_ref';
  end if;

  -- Published rate profile covering replacement entry date, for this center
  select id, version, vat_mode, vat_bp, commission_bp, commission_base,
         commission_mode, commission_poisha
  into v_expected_rate_profile_id, v_expected_version, v_expected_vat_mode,
       v_expected_vat_bp, v_expected_comm_bp, v_expected_comm_base,
       v_expected_comm_mode, v_expected_comm_poisha
  from rate_profiles
  where center_id = p_center_id and status = 'published' and effective_from <= v_new_date
  order by effective_from desc, version desc
  limit 1;

  if v_expected_rate_profile_id is null then
    raise exception '422 no_rate_profile_for_date';
  end if;

  v_snapshot := p_new_entry->'snapshot';
  if v_snapshot is null then
    raise exception '422 invalid_snapshot_rules';
  end if;

  -- Engine version check
  if coalesce((v_snapshot->>'engineVersion')::int, 0) != 1 then
    raise exception '426 upgrade_required';
  end if;

  v_rate_profile_id := coalesce((p_new_entry->>'rateProfileId')::uuid, (v_snapshot->>'rateProfileId')::uuid);
  if v_rate_profile_id != v_expected_rate_profile_id then
    raise exception '422 rate_profile_date_mismatch';
  end if;

  select mr.charge_bp, mr.charge_mode, mr.charge_poisha,
         coalesce(mr.charges_borne_by, 'business')
  into v_expected_charge_bp, v_expected_charge_mode, v_expected_charge_poisha,
       v_expected_borne_by
  from method_rates mr
  where mr.center_id = p_center_id
    and mr.rate_profile_id = v_expected_rate_profile_id
    and mr.method_id = v_method_id;

  if v_expected_charge_bp is null then
    raise exception '422 method_not_covered_in_published_profile';
  end if;

  -- Plan 024 §14.7: a supersede keeps the original fee entry's student, head and
  -- period. Resolve the head's rates before the snapshot comparison.
  v_student_id := null;
  v_fee_head_id := null;
  v_period_month := null;
  v_fee_override_reason := null;
  if v_orig_student_id is not null then
    if nullif(btrim(coalesce(p_new_entry->>'studentId', '')), '') is not null
       and (p_new_entry->>'studentId')::uuid is distinct from v_orig_student_id then
      raise exception '422 invalid_fee_shape';
    end if;
    if nullif(btrim(coalesce(p_new_entry->>'feeHeadId', '')), '') is not null
       and (p_new_entry->>'feeHeadId')::uuid is distinct from v_orig_fee_head_id then
      raise exception '422 invalid_fee_shape';
    end if;
    if nullif(btrim(coalesce(p_new_entry->>'periodMonth', '')), '') is not null
       and (p_new_entry->>'periodMonth')::date is distinct from v_orig_period_month then
      raise exception '422 invalid_fee_shape';
    end if;

    v_student_id := v_orig_student_id;
    v_fee_head_id := v_orig_fee_head_id;
    v_period_month := v_orig_period_month;
    v_fee_override_reason := nullif(btrim(coalesce(p_new_entry->>'feeAmountOverrideReason', '')), '');
  end if;

  if v_fee_head_id is not null then
    select fr.amount_poisha, fr.vat_mode, fr.vat_bp, fr.vat_poisha, fr.commission_bp,
           fr.commission_mode, fr.commission_poisha
    into v_fee_amount, v_fee_vat_mode, v_fee_vat_bp, v_fee_vat_poisha,
         v_fee_comm_bp, v_fee_comm_mode, v_fee_comm_poisha
    from fee_head_rates fr
    where fr.center_id = p_center_id
      and fr.rate_profile_id = v_expected_rate_profile_id
      and fr.fee_head_id = v_fee_head_id;

    if v_fee_amount is null then
      raise exception '422 fee_head_rate_missing';
    end if;

    v_expected_vat_mode := v_fee_vat_mode;
    v_expected_vat_bp := v_fee_vat_bp;
    v_expected_comm_bp := v_fee_comm_bp;
    v_expected_comm_mode := v_fee_comm_mode;
    v_expected_comm_poisha := v_fee_comm_poisha;
  end if;

  -- Snapshot Integrity Verification against published profile / fee head
  if coalesce((v_snapshot->>'version')::int, (v_snapshot->>'rateProfileVersion')::int, 0) != v_expected_version
     or coalesce(v_snapshot->>'vatMode', v_snapshot->'vat'->>'mode', '') != v_expected_vat_mode
     or coalesce((v_snapshot->>'vatBp')::int, (v_snapshot->'vat'->>'bp')::int, (v_snapshot->'vat'->>'rateBp')::int, 0) != v_expected_vat_bp
     or coalesce((v_snapshot->>'commissionBp')::int, (v_snapshot->'commission'->>'bp')::int, 0) != v_expected_comm_bp
     or coalesce(v_snapshot->>'commissionBase', v_snapshot->'commission'->>'base', '') != v_expected_comm_base
     or coalesce((v_snapshot->>'methodFeeBp')::int, (v_snapshot->>'chargeBp')::int, (v_snapshot->'charges'->>'feeBp')::int, -1) != v_expected_charge_bp
     or coalesce(v_snapshot->>'chargesBorneBy', v_snapshot->'charges'->>'borneBy', '') != v_expected_borne_by
     or coalesce(v_snapshot->>'commissionMode', v_snapshot->'commission'->>'mode', 'percent') != coalesce(v_expected_comm_mode, 'percent')
     or coalesce(v_snapshot->>'commissionFixedPoisha', v_snapshot->'commission'->>'fixedPoisha', '0') != (case when v_expected_comm_mode = 'fixed' then v_expected_comm_poisha::text else '0' end)
     or coalesce(v_snapshot->>'chargeMode', v_snapshot->'charges'->>'mode', 'percent') != coalesce(v_expected_charge_mode, 'percent')
     or coalesce(v_snapshot->>'chargeFixedPoisha', v_snapshot->'charges'->>'fixedPoisha', '0') != (case when v_expected_charge_mode = 'fixed' then v_expected_charge_poisha::text else '0' end) then
    raise exception '422 invalid_snapshot_rules';
  end if;

  v_gross := (p_new_entry->>'grossPoisha')::bigint;
  v_vat := (p_new_entry->>'vatPoisha')::bigint;
  v_comm := (p_new_entry->>'commissionPoisha')::bigint;
  v_charge := (p_new_entry->>'chargePoisha')::bigint;
  v_biz_charge := coalesce((p_new_entry->>'businessChargePoisha')::bigint, 0);
  v_cust_charge := coalesce((p_new_entry->>'customerChargePoisha')::bigint, 0);
  v_net := coalesce((p_new_entry->>'netAfterDeductionsPoisha')::bigint, (p_new_entry->>'netPoisha')::bigint, 0);

  if v_fee_head_id is not null then
    if v_fee_override_reason is null then
      v_fee_override_reason := v_orig_fee_override_reason;
    end if;
    if v_gross <> v_fee_amount and v_fee_override_reason is null then
      raise exception '422 fee_amount_override_reason_required';
    end if;
  end if;

  -- Arithmetic and conservation backstops
  if v_expected_charge_mode = 'fixed' then
    if v_charge != v_expected_charge_poisha then
      raise exception '422 calc_mismatch';
    end if;
  elsif v_charge != mul_bp(v_gross, v_expected_charge_bp) then
    raise exception '422 calc_mismatch';
  end if;

  if (v_biz_charge + v_cust_charge) != v_charge then
    raise exception '422 charge_partition_violation';
  end if;

  if v_expected_borne_by = 'customer' and (v_biz_charge != 0 or v_cust_charge != v_charge) then
    raise exception '422 invalid_fee_partition';
  elsif v_expected_borne_by = 'business' and (v_cust_charge != 0 or v_biz_charge != v_charge) then
    raise exception '422 invalid_fee_partition';
  end if;

  -- VAT backstop (if not overridden)
  if (p_new_entry->>'vatOverridePoisha') is not null then
    if nullif(btrim(coalesce(p_new_entry->>'vatOverrideReason', '')), '') is null then
      raise exception '422 calc_mismatch';
    end if;
    if (p_new_entry->>'vatOverridePoisha')::bigint <> v_vat then
      raise exception '422 calc_mismatch';
    end if;
  else
    if v_expected_vat_mode = 'percent_of_gross' then
      if v_vat != mul_bp(v_gross, v_expected_vat_bp) then
        raise exception '422 calc_mismatch';
      end if;
    elsif v_expected_vat_mode = 'percent_inclusive' then
      declare
        v_div bigint := 10000 + v_expected_vat_bp;
        v_base bigint := round_half_up(v_gross * 10000, v_div);
      begin
        if (v_gross - v_base) != v_vat then
          raise exception '422 calc_mismatch';
        end if;
      end;
    end if;

    if v_fee_head_id is not null
       and v_expected_vat_mode = 'manual'
       and v_vat <> v_fee_vat_poisha then
      raise exception '422 calc_mismatch';
    end if;
  end if;

  -- Commission backstop (if not overridden)
  if (p_new_entry->>'commissionOverridePoisha') is null then
    declare
      v_comm_base bigint := case when v_expected_comm_base = 'gross_minus_vat' then (v_gross - v_vat) else v_gross end;
    begin
      if v_expected_comm_mode = 'fixed' then
        if v_comm != v_expected_comm_poisha then
          raise exception '422 calc_mismatch';
        end if;
      elsif v_comm != mul_bp(v_comm_base, v_expected_comm_bp) then
        raise exception '422 calc_mismatch';
      end if;
    end;
  end if;

  -- Gross conservation backstop (vat + commission + biz_charge + net = gross)
  if (v_vat + v_comm + v_biz_charge + v_net) != v_gross then
    raise exception '422 gross_conservation_violation';
  end if;

  -- Check duplicate txn reference within this center
  select exists (
    select 1 from entries
    where center_id = p_center_id
      and method_id = v_method_id and txn_ref = v_txn_ref and status = 'active' and id != p_original_id
  ) into v_dup_txn;

  -- Stale rate check (is v_rate_profile_id superseded?)
  select id into v_latest_published_id
  from rate_profiles
  where center_id = p_center_id and status = 'published' and effective_from <= (now() at time zone 'Asia/Dhaka')::date
  order by effective_from desc, version desc limit 1;

  if v_latest_published_id is not null and v_rate_profile_id != v_latest_published_id then
    v_stale_rates := true;
    if v_gross > 5000000 then -- > 50,000 BDT (STALE_RATE_FLAG_THRESHOLD_POISHA)
      v_stale_status := 'flagged';
    end if;
  end if;

  -- Mark Original Superseded
  update entries set status = 'superseded', superseded_at = now()
  where id = p_original_id and center_id = p_center_id;

  -- Insert Replacement Entry
  insert into entries (
    id, center_id, entry_date, customer_name, sub_qty, sub_description, txn_ref,
    method_id, gross_poisha, rate_profile_id, snapshot,
    student_id, fee_head_id, period_month, fee_amount_override_reason,
    vat_input_poisha, vat_override_poisha, vat_override_reason,
    commission_override_poisha, commission_override_reason,
    vat_poisha, commission_poisha, charge_poisha, business_charge_poisha,
    customer_charge_poisha, net_poisha, notes, created_by,
    device_id, client_created_at, dup_txn_flag, stale_rates, stale_review_status,
    supersedes_id, original_entry_date, reassign_reason
  ) values (
    v_new_id, p_center_id, v_new_date, p_new_entry->>'customerName',
    coalesce((p_new_entry->>'subQty')::int, 1), p_new_entry->>'subDescription',
    v_txn_ref, v_method_id, v_gross,
    v_rate_profile_id, v_snapshot,
    v_student_id, v_fee_head_id, v_period_month, v_fee_override_reason,
    (p_new_entry->>'vatInputPoisha')::bigint, (p_new_entry->>'vatOverridePoisha')::bigint,
    p_new_entry->>'vatOverrideReason', (p_new_entry->>'commissionOverridePoisha')::bigint,
    p_new_entry->>'commissionOverrideReason',
    v_vat, v_comm, v_charge, v_biz_charge, v_cust_charge, v_net,
    p_new_entry->>'notes', p_actor_id,
    p_new_entry->>'deviceId',
    coalesce((p_new_entry->>'clientCreatedAt')::timestamptz, now()),
    v_dup_txn, v_stale_rates, v_stale_status,
    p_original_id, v_orig_entry_date, v_reassign_reason
  ) returning server_seq, entry_number into v_new_seq, v_new_num;

  perform log_audit_event(
    p_center_id, p_actor_id, 'entry.supersede', 'entries', p_original_id::text,
    jsonb_build_object('id', p_original_id, 'status', 'active'),
    jsonb_build_object('id', p_original_id, 'status', 'superseded', 'replacement_entry_id', v_new_id, 'actor_role', v_caller_role)
  );

  return jsonb_build_object(
    'status', 'ok',
    'originalEntryId', p_original_id,
    'replacementEntryId', v_new_id,
    'server_seq', v_new_seq,
    'entry_number', v_new_num
  );
end;
$$;

revoke all on function public.rpc_supersede_entry(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.rpc_supersede_entry(uuid, uuid, jsonb, uuid) to service_role;

-- 8. Expense RPCs (fixed method charge from method_rates.charge_poisha) -------
create or replace function public.rpc_create_expense(
  p_center_id uuid,
  p_actor_id uuid,
  p_id uuid,
  p_expense_head_id uuid,
  p_entry_date date,
  p_amount_poisha bigint,
  p_vat_poisha bigint,
  p_method_id uuid,
  p_remark text,
  p_txn_ref text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_existing expense_entries%rowtype;
  v_row expense_entries%rowtype;
  v_remark text := nullif(btrim(coalesce(p_remark, '')), '');
  v_txn_ref text := nullif(upper(trim(coalesce(p_txn_ref, ''))), '');
  v_month date;
  v_head_active boolean;
  v_method_active boolean;
  v_requires_txn_ref boolean;
  v_rate_profile_id uuid;
  v_charge_bp int;
  v_charge_mode text;
  v_rate_charge_poisha bigint;
  v_charge_poisha bigint;
  v_total_outflow_poisha bigint;
  v_expense_number bigint;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id
    and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('owner', 'admin', 'staff', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  select status::text, center_number into v_center_status, v_center_number
  from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;
  if v_center_status <> 'active' then
    raise exception '403 %',
      case v_center_status
        when 'suspended' then 'center_suspended'
        when 'archived' then 'center_archived'
        else 'center_not_writable'
      end;
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  if p_id is null then
    raise exception '422 missing_expense_id';
  end if;

  -- Idempotent replay: return the existing row without touching counters or audit.
  select * into v_existing
  from expense_entries
  where center_id = p_center_id and id = p_id;
  if v_existing.id is not null then
    return jsonb_build_object('duplicate', true, 'expense', fn_expense_entry_json(v_existing));
  end if;

  if v_remark is null then
    raise exception '422 remark_required';
  end if;
  if p_amount_poisha is null or p_amount_poisha <= 0 then
    raise exception '422 invalid_amount';
  end if;
  if p_vat_poisha is null or p_vat_poisha < 0 or p_vat_poisha > p_amount_poisha then
    raise exception '422 invalid_vat';
  end if;
  if p_entry_date is null then
    raise exception '422 missing_entry_date';
  end if;

  v_month := date_trunc('month', p_entry_date)::date;

  -- Step 1: month lock (Class 1001) then closed-month refusal.
  perform pg_advisory_xact_lock(
    (1001 << 16) | (v_center_number & 65535),
    extract(year from v_month)::int * 12 + extract(month from v_month)::int
  );

  if exists (
    select 1 from month_closes
    where center_id = p_center_id and month = v_month and status = 'closed'
  ) then
    raise exception '409 month_closed';
  end if;

  -- Validate active expense head.
  select active into v_head_active
  from expense_heads
  where id = p_expense_head_id and center_id = p_center_id;
  if v_head_active is null or v_head_active is not true then
    raise exception '422 invalid_expense_head';
  end if;

  -- Validate active payment method and txn_ref requirement.
  select active, requires_txn_ref into v_method_active, v_requires_txn_ref
  from payment_methods
  where id = p_method_id and center_id = p_center_id;
  if v_method_active is null or v_method_active is not true then
    raise exception '422 invalid_payment_method';
  end if;
  if v_requires_txn_ref and v_txn_ref is null then
    raise exception '422 missing_txn_ref';
  end if;

  -- Latest published rate profile effective on or before the expense date.
  select id into v_rate_profile_id
  from rate_profiles
  where center_id = p_center_id
    and status = 'published'
    and effective_from <= p_entry_date
  order by effective_from desc, version desc
  limit 1;
  if v_rate_profile_id is null then
    raise exception '422 no_rate_profile_for_date';
  end if;

  v_charge_bp := 0;
  v_charge_mode := 'percent';
  v_rate_charge_poisha := 0;
  select mr.charge_bp, mr.charge_mode, mr.charge_poisha
  into v_charge_bp, v_charge_mode, v_rate_charge_poisha
  from method_rates mr
  where mr.center_id = p_center_id
    and mr.rate_profile_id = v_rate_profile_id
    and mr.method_id = p_method_id;
  v_charge_bp := coalesce(v_charge_bp, 0);
  v_charge_mode := coalesce(v_charge_mode, 'percent');
  v_rate_charge_poisha := coalesce(v_rate_charge_poisha, 0);

  if v_charge_mode = 'fixed' then
    v_charge_poisha := v_rate_charge_poisha;
  else
    v_charge_poisha := ((p_amount_poisha * v_charge_bp::bigint) + 5000) / 10000;
  end if;
  v_total_outflow_poisha := p_amount_poisha + v_charge_poisha;

  -- Step 2: expense sequence lock (Class 1007) then atomic counter bump.
  perform pg_advisory_xact_lock((1007 << 16) | (v_center_number & 65535), 1);

  insert into center_counters (center_id, next_expense_number)
  values (p_center_id, 2)
  on conflict (center_id) do update
  set next_expense_number = center_counters.next_expense_number + 1
  returning next_expense_number - 1 into v_expense_number;

  insert into expense_entries (
    id, center_id, expense_number, expense_head_id, entry_date,
    amount_poisha, vat_poisha, method_id, rate_profile_id,
    charge_bp, charge_poisha, total_outflow_poisha, remark, txn_ref,
    status, created_by
  ) values (
    p_id, p_center_id, v_expense_number, p_expense_head_id, p_entry_date,
    p_amount_poisha, p_vat_poisha, p_method_id, v_rate_profile_id,
    v_charge_bp, v_charge_poisha, v_total_outflow_poisha, v_remark, v_txn_ref,
    'active', p_actor_id
  )
  returning * into v_row;

  perform log_audit_event(
    p_center_id, p_actor_id, 'expense.create', 'expense_entries', v_row.id::text,
    null,
    jsonb_build_object(
      'expense_number', v_row.expense_number,
      'expense_head_id', v_row.expense_head_id,
      'entry_date', v_row.entry_date,
      'amount_poisha', v_row.amount_poisha,
      'vat_poisha', v_row.vat_poisha,
      'charge_bp', v_row.charge_bp,
      'charge_poisha', v_row.charge_poisha,
      'total_outflow_poisha', v_row.total_outflow_poisha,
      'method_id', v_row.method_id
    )
  );

  return jsonb_build_object('duplicate', false, 'expense', fn_expense_entry_json(v_row));
end;
$$;

revoke all on function public.rpc_create_expense(uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) from public, anon, authenticated;
grant execute on function public.rpc_create_expense(uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) to service_role;

-- 9. rpc_supersede_expense --------------------------------------------------
create or replace function public.rpc_supersede_expense(
  p_center_id uuid,
  p_actor_id uuid,
  p_original_expense_id uuid,
  p_new_id uuid,
  p_expense_head_id uuid,
  p_entry_date date,
  p_amount_poisha bigint,
  p_vat_poisha bigint,
  p_method_id uuid,
  p_remark text,
  p_txn_ref text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_remark text := nullif(btrim(coalesce(p_remark, '')), '');
  v_txn_ref text := nullif(upper(trim(coalesce(p_txn_ref, ''))), '');
  v_orig_entry_date date;
  v_orig_status entry_status;
  v_orig_month date;
  v_new_month date;
  v_original expense_entries%rowtype;
  v_replacement expense_entries%rowtype;
  v_head_active boolean;
  v_method_active boolean;
  v_requires_txn_ref boolean;
  v_rate_profile_id uuid;
  v_charge_bp int;
  v_charge_mode text;
  v_rate_charge_poisha bigint;
  v_charge_poisha bigint;
  v_total_outflow_poisha bigint;
  v_expense_number bigint;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id
    and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('owner', 'admin', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  select status::text, center_number into v_center_status, v_center_number
  from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;
  if v_center_status <> 'active' then
    raise exception '403 %',
      case v_center_status
        when 'suspended' then 'center_suspended'
        when 'archived' then 'center_archived'
        else 'center_not_writable'
      end;
  end if;

  if p_new_id is null then
    raise exception '422 missing_expense_id';
  end if;
  if v_remark is null then
    raise exception '422 remark_required';
  end if;
  if p_amount_poisha is null or p_amount_poisha <= 0 then
    raise exception '422 invalid_amount';
  end if;
  if p_vat_poisha is null or p_vat_poisha < 0 or p_vat_poisha > p_amount_poisha then
    raise exception '422 invalid_vat';
  end if;
  if p_entry_date is null then
    raise exception '422 missing_entry_date';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select entry_date, status into v_orig_entry_date, v_orig_status
  from expense_entries
  where id = p_original_expense_id and center_id = p_center_id;
  if v_orig_entry_date is null then
    raise exception '404 expense_not_found';
  end if;
  if v_orig_status <> 'active' then
    raise exception '409 expense_not_active';
  end if;

  v_orig_month := date_trunc('month', v_orig_entry_date)::date;
  v_new_month := date_trunc('month', p_entry_date)::date;

  -- Step 1: ascending month locks (Class 1001).
  if v_orig_month <= v_new_month then
    perform pg_advisory_xact_lock(
      (1001 << 16) | (v_center_number & 65535),
      extract(year from v_orig_month)::int * 12 + extract(month from v_orig_month)::int
    );
    if v_orig_month <> v_new_month then
      perform pg_advisory_xact_lock(
        (1001 << 16) | (v_center_number & 65535),
        extract(year from v_new_month)::int * 12 + extract(month from v_new_month)::int
      );
    end if;
  else
    perform pg_advisory_xact_lock(
      (1001 << 16) | (v_center_number & 65535),
      extract(year from v_new_month)::int * 12 + extract(month from v_new_month)::int
    );
    perform pg_advisory_xact_lock(
      (1001 << 16) | (v_center_number & 65535),
      extract(year from v_orig_month)::int * 12 + extract(month from v_orig_month)::int
    );
  end if;

  if exists (
    select 1 from month_closes
    where center_id = p_center_id
      and month in (v_orig_month, v_new_month)
      and status = 'closed'
  ) then
    raise exception '409 month_closed';
  end if;

  -- Step 2: expense sequence lock (Class 1007).
  perform pg_advisory_xact_lock((1007 << 16) | (v_center_number & 65535), 1);

  -- Step 3: row lock original expense.
  select * into v_original
  from expense_entries
  where id = p_original_expense_id and center_id = p_center_id
  for update;

  if v_original.status <> 'active' then
    raise exception '409 expense_not_active';
  end if;

  select active into v_head_active
  from expense_heads
  where id = p_expense_head_id and center_id = p_center_id;
  if v_head_active is null or v_head_active is not true then
    raise exception '422 invalid_expense_head';
  end if;

  select active, requires_txn_ref into v_method_active, v_requires_txn_ref
  from payment_methods
  where id = p_method_id and center_id = p_center_id;
  if v_method_active is null or v_method_active is not true then
    raise exception '422 invalid_payment_method';
  end if;
  if v_requires_txn_ref and v_txn_ref is null then
    raise exception '422 missing_txn_ref';
  end if;

  select id into v_rate_profile_id
  from rate_profiles
  where center_id = p_center_id
    and status = 'published'
    and effective_from <= p_entry_date
  order by effective_from desc, version desc
  limit 1;
  if v_rate_profile_id is null then
    raise exception '422 no_rate_profile_for_date';
  end if;

  v_charge_bp := 0;
  v_charge_mode := 'percent';
  v_rate_charge_poisha := 0;
  select mr.charge_bp, mr.charge_mode, mr.charge_poisha
  into v_charge_bp, v_charge_mode, v_rate_charge_poisha
  from method_rates mr
  where mr.center_id = p_center_id
    and mr.rate_profile_id = v_rate_profile_id
    and mr.method_id = p_method_id;
  v_charge_bp := coalesce(v_charge_bp, 0);
  v_charge_mode := coalesce(v_charge_mode, 'percent');
  v_rate_charge_poisha := coalesce(v_rate_charge_poisha, 0);

  if v_charge_mode = 'fixed' then
    v_charge_poisha := v_rate_charge_poisha;
  else
    v_charge_poisha := ((p_amount_poisha * v_charge_bp::bigint) + 5000) / 10000;
  end if;
  v_total_outflow_poisha := p_amount_poisha + v_charge_poisha;

  update expense_entries
  set status = 'superseded',
      superseded_at = now(),
      updated_at = now()
  where id = p_original_expense_id and center_id = p_center_id
  returning * into v_original;

  insert into center_counters (center_id, next_expense_number)
  values (p_center_id, 2)
  on conflict (center_id) do update
  set next_expense_number = center_counters.next_expense_number + 1
  returning next_expense_number - 1 into v_expense_number;

  insert into expense_entries (
    id, center_id, expense_number, expense_head_id, entry_date,
    amount_poisha, vat_poisha, method_id, rate_profile_id,
    charge_bp, charge_poisha, total_outflow_poisha, remark, txn_ref,
    status, supersedes_id, created_by
  ) values (
    p_new_id, p_center_id, v_expense_number, p_expense_head_id, p_entry_date,
    p_amount_poisha, p_vat_poisha, p_method_id, v_rate_profile_id,
    v_charge_bp, v_charge_poisha, v_total_outflow_poisha, v_remark, v_txn_ref,
    'active', p_original_expense_id, p_actor_id
  )
  returning * into v_replacement;

  perform log_audit_event(
    p_center_id, p_actor_id, 'expense.supersede', 'expense_entries', p_original_expense_id::text,
    jsonb_build_object('status', 'active'),
    jsonb_build_object(
      'status', 'superseded',
      'replacement_id', p_new_id,
      'replacement_expense_number', v_replacement.expense_number,
      'amount_poisha', v_replacement.amount_poisha,
      'charge_poisha', v_replacement.charge_poisha,
      'total_outflow_poisha', v_replacement.total_outflow_poisha
    )
  );

  return jsonb_build_object(
    'original', fn_expense_entry_json(v_original),
    'replacement', fn_expense_entry_json(v_replacement)
  );
end;
$$;

revoke all on function public.rpc_supersede_expense(uuid, uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) from public, anon, authenticated;
grant execute on function public.rpc_supersede_expense(uuid, uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) to service_role;
