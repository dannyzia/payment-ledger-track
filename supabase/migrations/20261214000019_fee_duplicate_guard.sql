-- 20261214000019_fee_duplicate_guard.sql
-- Plan 024 §8.3, CLT-D-044: one admission fee per student, and one active charge per
-- student, fee head and period. The guard is a database trigger, so it holds for every
-- write path (sync push, supersede, the platform ledger routes) and for two devices that
-- push at the same moment.
--
-- Period representation (CLT-D-044): `period_month` holds the first day of the period.
-- A monthly fee is the 1st; a half-monthly fee is the 1st (days 1–15) or the 16th
-- (day 16 to the end of the month). An admission fee has no period.
--
-- Nothing here rewrites a historical row. The trigger reads the table and refuses a new
-- duplicate; it never edits an entry.

-- 1. Refuse to install the guard over data that already breaks it.
do $$
declare
  v_period int;
  v_admission int;
begin
  select count(*) into v_period
  from (
    select center_id, student_id, fee_head_id, period_month
    from entries
    where student_id is not null and period_month is not null and status = 'active'
    group by 1, 2, 3, 4
    having count(*) > 1
  ) d;

  select count(*) into v_admission
  from (
    select center_id, student_id
    from entries
    where student_id is not null and period_month is null and status in ('active', 'voided')
    group by 1, 2
    having count(*) > 1
  ) d;

  if v_period > 0 or v_admission > 0 then
    raise exception
      'duplicate_fee_entries_exist: % period groups and % admission groups. Resolve them before this migration.',
      v_period, v_admission;
  end if;
end;
$$;

-- 2. A period is the first day of its period: the 1st for a month or the first half,
--    the 16th for the second half (CLT-D-044). Every existing row is the 1st, so it
--    still satisfies the rule.
alter table entries drop constraint chk_entries_period_month;
alter table entries add constraint chk_entries_period_month check (
  period_month is null
  or date_trunc('month', period_month)::date = period_month
  or date_trunc('month', period_month)::date + 15 = period_month
);

-- 3. The guard.
create or replace function fn_entries_fee_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_center_number int;
  v_kind text;
  v_existing uuid;
  v_original entries%rowtype;
begin
  -- A supersede replacement is inserted by `rpc_supersede_entry`, which predates the fee
  -- columns and does not carry them. Copy them from the entry being replaced, so a
  -- corrected fee keeps its student, head and period instead of losing them.
  if new.supersedes_id is not null and new.student_id is null then
    select * into v_original
    from entries where id = new.supersedes_id and center_id = new.center_id;

    if v_original.id is not null and v_original.student_id is not null then
      new.student_id := v_original.student_id;
      new.fee_head_id := v_original.fee_head_id;
      new.period_month := v_original.period_month;
      new.fee_amount_override_reason := v_original.fee_amount_override_reason;
    end if;
  end if;

  -- A free-text entry is not a fee and has no duplicate rule.
  if new.student_id is null then
    return new;
  end if;

  -- A half-shaped row is `chk_entries_fee_shape`'s job, not this guard's.
  if new.fee_head_id is null then
    return new;
  end if;

  -- Only a transition into `active` can create a duplicate on update. Void and
  -- supersede move a row out of the active set, which is always allowed.
  if tg_op = 'UPDATE' and new.status <> 'active' then
    return new;
  end if;

  select center_number into v_center_number from centers where id = new.center_id;
  if v_center_number is null then
    raise exception 'center_not_found';
  end if;

  -- The same sequence lock every entry write takes (lock class 1002). The push RPC
  -- already holds it, so this is free there; on any other path it serialises the check
  -- with the insert, which is what stops two offline devices from both passing.
  perform pg_advisory_xact_lock((1002 << 16) | (v_center_number & 65535), 1);

  select kind into v_kind
  from fee_heads where id = new.fee_head_id and center_id = new.center_id;

  if v_kind is null then
    raise exception 'fee_head_not_found';
  end if;

  if v_kind = 'admission' then
    if new.period_month is not null then
      raise exception 'period_month_not_allowed';
    end if;

    -- One admission per student, for ever. A voided admission still counts: voiding must
    -- not silently open the door to a second charge. A superseded one does not, because
    -- its replacement is the live charge.
    select id into v_existing
    from entries
    where center_id = new.center_id
      and student_id = new.student_id
      and period_month is null
      and status in ('active', 'voided')
      and id <> new.id
      and (new.supersedes_id is null or id <> new.supersedes_id)
    limit 1;

    if v_existing is not null then
      raise exception 'admission_already_charged';
    end if;

    return new;
  end if;

  -- Tuition and half-monthly heads.
  if new.period_month is null then
    raise exception 'period_month_required';
  end if;

  if extract(day from new.period_month) not in (1, 16) then
    raise exception 'invalid_fee_period';
  end if;

  if v_kind = 'tuition' and extract(day from new.period_month) <> 1 then
    raise exception 'invalid_fee_period';
  end if;

  select id into v_existing
  from entries
  where center_id = new.center_id
    and student_id = new.student_id
    and fee_head_id = new.fee_head_id
    and period_month = new.period_month
    and status = 'active'
    and id <> new.id
    and (new.supersedes_id is null or id <> new.supersedes_id)
  limit 1;

  if v_existing is not null then
    raise exception 'duplicate_fee_entry';
  end if;

  return new;
end;
$$;

revoke all on function fn_entries_fee_guard() from public, anon, authenticated;

drop trigger if exists trg_entries_fee_guard on entries;
create trigger trg_entries_fee_guard
  before insert or update of status on entries
  for each row execute function fn_entries_fee_guard();

-- 4. A hard backstop under the trigger, for any path that could bypass it. The trigger
--    already serialises the check, so these indexes should never fire in normal use.
create unique index uq_entries_fee_period_active
  on entries (center_id, student_id, fee_head_id, period_month)
  where status = 'active' and student_id is not null and period_month is not null;

create unique index uq_entries_admission_once
  on entries (center_id, student_id)
  where student_id is not null and period_month is null and status in ('active', 'voided');

-- 5. Old clients (1.0.2) post a draft without `p_fee_head_rates`. Copy the latest
--    published schedule forward, so their publish keeps the amounts the centre already
--    had instead of failing the completeness gate. Nothing is invented or changed: the
--    rows are the published ones. A new client that sends head rates still overwrites
--    them explicitly, because the copy only runs when the parameter is absent.
create or replace function create_or_update_draft_rate_profile(
  p_center_id uuid,
  p_profile_id uuid,
  p_effective_from date,
  p_vat_mode text,
  p_vat_bp integer,
  p_commission_base text,
  p_commission_bp integer,
  p_method_rates jsonb,
  p_actor_id uuid,
  p_fee_head_rates jsonb default null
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
begin
  select role, active into v_caller_role, v_caller_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_caller_role is null or v_caller_active is not true or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_effective_from < (now() at time zone 'Asia/Dhaka')::date then
    raise exception '422 effective_date_in_past';
  end if;

  if p_profile_id is null then
    v_id := gen_random_uuid();
    select coalesce(max(version), 0) + 1 into v_version from rate_profiles where center_id = p_center_id;

    insert into rate_profiles (
      id, center_id, version, status, effective_from, vat_mode, vat_bp, commission_base, commission_bp, created_by
    ) values (
      v_id, p_center_id, v_version, 'draft', p_effective_from, p_vat_mode, p_vat_bp, p_commission_base, p_commission_bp, p_actor_id
    );

    for v_mr in select * from jsonb_to_recordset(p_method_rates) as x(method_id uuid, charge_bp int) loop
      select id into v_foreign_method from payment_methods where id = v_mr.method_id and center_id = p_center_id;
      if v_foreign_method is null then
        raise exception '422 invalid_payment_method_for_center';
      end if;
      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values (p_center_id, v_id, v_mr.method_id, v_mr.charge_bp);
    end loop;

    perform log_audit_event(
      p_center_id, p_actor_id, 'rate_profile.create', 'rate_profiles', v_id::text,
      null,
      jsonb_build_object('version', v_version, 'status', 'draft', 'effective_from', p_effective_from, 'vat_mode', p_vat_mode, 'vat_bp', p_vat_bp, 'commission_bp', p_commission_bp)
    );
  else
    v_id := p_profile_id;
    select status, effective_from, vat_mode, vat_bp, commission_base, commission_bp into v_old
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
        commission_base = p_commission_base,
        commission_bp = p_commission_bp
    where id = v_id and center_id = p_center_id and status = 'draft';

    delete from method_rates where rate_profile_id = v_id and center_id = p_center_id;
    delete from fee_head_rates where rate_profile_id = v_id and center_id = p_center_id;

    for v_mr in select * from jsonb_to_recordset(p_method_rates) as x(method_id uuid, charge_bp int) loop
      select id into v_foreign_method from payment_methods where id = v_mr.method_id and center_id = p_center_id;
      if v_foreign_method is null then
        raise exception '422 invalid_payment_method_for_center';
      end if;
      insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
      values (p_center_id, v_id, v_mr.method_id, v_mr.charge_bp);
    end loop;

    perform log_audit_event(
      p_center_id, p_actor_id, 'rate_profile.update', 'rate_profiles', v_id::text,
      jsonb_build_object('effective_from', v_old.effective_from, 'vat_mode', v_old.vat_mode, 'vat_bp', v_old.vat_bp, 'commission_bp', v_old.commission_bp),
      jsonb_build_object('effective_from', p_effective_from, 'vat_mode', p_vat_mode, 'vat_bp', p_vat_bp, 'commission_bp', p_commission_bp)
    );
  end if;

  -- Per-head rows. Each head must belong to the center and be active.
  if p_fee_head_rates is not null and jsonb_typeof(p_fee_head_rates) = 'array' then
    for v_fr in
      select * from jsonb_to_recordset(p_fee_head_rates) as x(
        fee_head_id uuid, amount_poisha bigint, vat_mode text, vat_bp int,
        vat_poisha bigint, commission_bp int
      )
    loop
      select true into v_head_ok
      from fee_heads
      where id = v_fr.fee_head_id and center_id = p_center_id and active = true;

      if v_head_ok is not true then
        raise exception '422 invalid_fee_head_for_center';
      end if;

      insert into fee_head_rates (
        center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp
      ) values (
        p_center_id, v_id, v_fr.fee_head_id, coalesce(v_fr.amount_poisha, 0),
        coalesce(v_fr.vat_mode, 'manual'), coalesce(v_fr.vat_bp, 0),
        coalesce(v_fr.vat_poisha, 0), coalesce(v_fr.commission_bp, 0)
      )
      on conflict (rate_profile_id, fee_head_id) do update set
        amount_poisha = excluded.amount_poisha,
        vat_mode = excluded.vat_mode,
        vat_bp = excluded.vat_bp,
        vat_poisha = excluded.vat_poisha,
        commission_bp = excluded.commission_bp;
    end loop;
  else
    -- Copy-forward for an old client. The published rows are copied unchanged; the
    -- completeness gate in `publish_rate_profile` still decides whether they cover
    -- every active head.
    insert into fee_head_rates (
      center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp
    )
    select p_center_id, v_id, fr.fee_head_id, fr.amount_poisha, fr.vat_mode, fr.vat_bp,
           fr.vat_poisha, fr.commission_bp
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

revoke all on function create_or_update_draft_rate_profile(uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb) from public;
revoke all on function create_or_update_draft_rate_profile(uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb) from anon;
revoke all on function create_or_update_draft_rate_profile(uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb) from authenticated;
grant execute on function create_or_update_draft_rate_profile(uuid, uuid, date, text, integer, text, integer, jsonb, uuid, jsonb) to service_role;

-- 6. The student list carries the whole record, so the register and the sync pull write
--    the same fields (plan 024 §8.4). A device that has never pulled still gets phone 2,
--    email and address from this call.
create or replace function admin_list_students(
  p_actor_id uuid,
  p_center_id uuid,
  p_query text default null,
  p_limit int default 50
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role user_role;
  v_active boolean;
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text := regexp_replace(coalesce(p_query, ''), '[^0-9]', '', 'g');
begin
  select role, active into v_role, v_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_role is null or v_active is not true or v_role not in ('staff', 'admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id,
      'rollNo', s.roll_no,
      'name', s.name,
      'guardianName', s.guardian_name,
      'guardianPhone1', s.guardian_phone_1,
      'guardianPhone2', s.guardian_phone_2,
      'guardianWhatsapp', s.guardian_whatsapp,
      'guardianEmail', s.guardian_email,
      'guardianAddress', s.guardian_address,
      'photoPath', s.photo_path,
      'status', s.status,
      'enrolledOn', s.enrolled_on,
      'tuitionFeeHeadId', s.tuition_fee_head_id,
      'createdAt', s.created_at
    ) order by s.created_at desc), '[]'::jsonb)
    from (
      select *
      from students
      where center_id = p_center_id
        and (
          v_q is null
          or name ilike '%' || v_q || '%'
          or roll_no ilike '%' || v_q || '%'
          or (v_digits <> '' and regexp_replace(guardian_phone_1, '[^0-9]', '', 'g') like '%' || v_digits || '%')
        )
      order by created_at desc
      limit greatest(1, least(coalesce(p_limit, 50), 200))
    ) s
  );
end;
$$;

revoke all on function admin_list_students(uuid, uuid, text, int) from public, anon, authenticated;
grant execute on function admin_list_students(uuid, uuid, text, int) to service_role;
