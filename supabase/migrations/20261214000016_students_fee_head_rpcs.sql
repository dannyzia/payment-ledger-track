-- Migration 20261214000016_students_fee_head_rpcs.sql
-- Student-fees Phase 1 (plan 024, CLT-T-105): the five fee heads of every center,
-- roll-number allocation, and the student / fee-head administration RPCs.
-- All routines are SECURITY DEFINER with a pinned search_path and are granted to
-- service_role only, like every other financial write path.

-- 1. The five heads of a center, in the order the owner gave them (CLT-D-041).
create or replace function fn_seed_fee_heads(p_center_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into fee_heads (center_id, code, name, kind, subjects, sort_order)
  values
    (p_center_id, 'ADMISSION',  'Admission Fee',                     'admission', null, 10),
    (p_center_id, 'TUITION_1',  'Monthly Tuition Fee for 1 Sub',     'tuition',   1,    20),
    (p_center_id, 'TUITION_2',  'Monthly Tuition Fee for 2 Sub',     'tuition',   2,    30),
    (p_center_id, 'HALF_1',     'Half Monthly Tuition Fee for 1 Sub', 'half',      1,    40),
    (p_center_id, 'HALF_2',     'Half Monthly Tuition Fee for 2 Sub', 'half',      2,    50)
  on conflict (center_id, code) do nothing;
end;
$$;

-- Every center that exists today gets the five heads.
do $$
declare
  v_center uuid;
begin
  for v_center in select id from centers loop
    perform fn_seed_fee_heads(v_center);
  end loop;
end $$;

-- 2. Center provisioning now also writes the center ID and the five heads.
drop function if exists rpc_create_center(uuid, varchar, text, text, varchar, varchar, text, varchar, text, text);

create or replace function rpc_create_center(
  p_actor_id uuid,
  p_code varchar(8),
  p_name text,
  p_legal_entity_name text,
  p_bin_number varchar(16),
  p_trade_license varchar(32),
  p_address text,
  p_phone varchar(20),
  p_owner_email text,
  p_owner_name text,
  p_franchise_code text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_role user_role;
  v_center_id uuid;
  v_center_code varchar(8);
  v_franchise_code text;
  v_cash_id uuid;
  v_bkash_id uuid;
  v_visa_id uuid;
  v_master_id uuid;
  v_bank_transfer_id uuid;
  v_rate_profile_id uuid;
begin
  -- 1. Only a platform super_admin (center_id IS NULL) may provision a center.
  select role into v_actor_role
  from profiles
  where id = p_actor_id and center_id is null and active = true;

  if v_actor_role is distinct from 'super_admin' then
    raise exception '403 unauthorized';
  end if;

  if p_code is null or upper(btrim(p_code)) !~ '^[A-Z0-9]{2,8}$' then
    raise exception '422 invalid_center_code';
  end if;

  if p_name is null or length(btrim(p_name)) = 0
     or p_legal_entity_name is null or length(btrim(p_legal_entity_name)) = 0
     or p_address is null or length(btrim(p_address)) = 0
     or p_phone is null or length(btrim(p_phone)) = 0 then
    raise exception '422 missing_center_profile_fields';
  end if;

  if exists (select 1 from centers where code = upper(btrim(p_code))) then
    raise exception '409 center_code_taken';
  end if;

  -- Plan 024 §8.1: the center ID is optional at provisioning time (a center can
  -- be created before the owner gives it one) but must match 4 letters + 1 digit.
  v_franchise_code := nullif(upper(btrim(coalesce(p_franchise_code, ''))), '');
  if v_franchise_code is not null then
    if v_franchise_code !~ '^[A-Z]{4}[0-9]$' then
      raise exception '422 invalid_franchise_code';
    end if;
    if exists (select 1 from centers where franchise_code = v_franchise_code) then
      raise exception '409 franchise_code_taken';
    end if;
  end if;

  v_center_code := upper(btrim(p_code));

  -- 2. Center record.
  insert into centers (code, name, legal_entity_name, bin_number, trade_license_number, address, phone, franchise_code)
  values (v_center_code, btrim(p_name), btrim(p_legal_entity_name), p_bin_number, p_trade_license, btrim(p_address), btrim(p_phone), v_franchise_code)
  returning id into v_center_id;

  -- 2b. The five fee heads (plan 024 §3).
  perform fn_seed_fee_heads(v_center_id);

  -- 3. Default payment methods. They start inactive: the active-rate trigger
  -- requires a published profile covering the method, and the profile does not
  -- exist yet. They are activated after step 5.
  insert into payment_methods (center_id, code, name, requires_txn_ref, sort_order, active)
  values (v_center_id, 'cash', 'Cash', false, 10, false)
  returning id into v_cash_id;

  insert into payment_methods (center_id, code, name, requires_txn_ref, sort_order, active)
  values (v_center_id, 'bkash', 'bKash', true, 20, false)
  returning id into v_bkash_id;

  insert into payment_methods (center_id, code, name, requires_txn_ref, sort_order, active)
  values (v_center_id, 'visa', 'Visa', true, 30, false)
  returning id into v_visa_id;

  insert into payment_methods (center_id, code, name, requires_txn_ref, sort_order, active)
  values (v_center_id, 'mastercard', 'Mastercard', true, 40, false)
  returning id into v_master_id;

  insert into payment_methods (center_id, code, name, requires_txn_ref, sort_order, active)
  values (v_center_id, 'bank_transfer', 'Bank Transfer', false, 50, false)
  returning id into v_bank_transfer_id;

  -- 4. Canonical payables with fixed monthly due days (PRD §7.4).
  insert into payables (center_id, name, code, kind, method_id, due_day)
  values (v_center_id, 'Government VAT', 'vat_payable', 'vat', null, 15);

  insert into payables (center_id, name, code, kind, method_id, due_day)
  values (v_center_id, 'bKash Merchant Charges', 'bkash_charge_payable', 'method_charge', v_bkash_id, 10);

  insert into payables (center_id, name, code, kind, method_id, due_day)
  values (v_center_id, 'Visa Card Processing Charges', 'visa_charge_payable', 'method_charge', v_visa_id, 15);

  insert into payables (center_id, name, code, kind, method_id, due_day)
  values (v_center_id, 'Mastercard Card Processing Charges', 'mastercard_charge_payable', 'method_charge', v_master_id, 15);

  -- 5. Baseline rate profile v1: manual VAT, 42% commission on gross.
  insert into rate_profiles (
    center_id, version, status, effective_from, vat_mode, vat_bp,
    commission_bp, commission_base, charges_borne_by, note, created_by
  ) values (
    v_center_id, 1, 'draft', date '2026-01-01', 'manual', 0,
    4200, 'gross', 'business', 'Day-zero baseline profile (CLT-T-071)', p_actor_id
  )
  returning id into v_rate_profile_id;

  insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
  values
    (v_center_id, v_rate_profile_id, v_cash_id, 0),
    (v_center_id, v_rate_profile_id, v_bkash_id, 115),
    (v_center_id, v_rate_profile_id, v_visa_id, 150),
    (v_center_id, v_rate_profile_id, v_master_id, 150),
    (v_center_id, v_rate_profile_id, v_bank_transfer_id, 0);

  -- Every active head of the new center gets a day-zero row so the baseline
  -- profile is publishable (plan 024 §8.3). The amounts start at zero and are
  -- set by the owner on the rates screen.
  insert into fee_head_rates (center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, commission_bp)
  select v_center_id, v_rate_profile_id, fh.id, 0, 'manual', 0, 4200
  from fee_heads fh
  where fh.center_id = v_center_id and fh.active = true
  on conflict (rate_profile_id, fee_head_id) do update set
    amount_poisha = excluded.amount_poisha,
    vat_mode = excluded.vat_mode,
    vat_bp = excluded.vat_bp,
    commission_bp = excluded.commission_bp;

  update rate_profiles
  set status = 'published', published_at = now()
  where id = v_rate_profile_id and center_id = v_center_id;

  update payment_methods set active = true where center_id = v_center_id;

  -- 6. Center settings.
  insert into app_settings (center_id, reconcile_tolerance_poisha, net_label)
  values (v_center_id, 100, 'Net after deductions');

  -- 7. Entry counter.
  insert into center_counters (center_id, next_entry_number)
  values (v_center_id, 1);

  perform log_audit_event(
    v_center_id, p_actor_id, 'center.create', 'centers', v_center_id::text, null,
    jsonb_build_object(
      'code', v_center_code,
      'name', btrim(p_name),
      'franchise_code', v_franchise_code,
      'owner_email', p_owner_email,
      'owner_name', p_owner_name,
      'rate_profile_id', v_rate_profile_id
    )
  );

  return jsonb_build_object(
    'center_id', v_center_id,
    'code', v_center_code,
    'franchise_code', v_franchise_code,
    'center_number', (select center_number from centers where id = v_center_id),
    'rate_profile_id', v_rate_profile_id,
    'owner_email', p_owner_email
  );
end;
$$;

revoke all on function rpc_create_center(uuid, varchar, text, text, varchar, varchar, text, varchar, text, text, text) from public;
revoke all on function rpc_create_center(uuid, varchar, text, text, varchar, varchar, text, varchar, text, text, text) from anon;
revoke all on function rpc_create_center(uuid, varchar, text, text, varchar, varchar, text, varchar, text, text, text) from authenticated;
grant execute on function rpc_create_center(uuid, varchar, text, text, varchar, varchar, text, varchar, text, text, text) to service_role;

-- 3. Roll allocation (plan 024 §8.2). Class 1005, keyed by the center number,
-- so two centers never wait for each other and the existing 1001/1002/1003
-- order is never inverted.
create or replace function next_student_roll(p_center_id uuid, p_day date)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_center_number int;
  v_franchise_code text;
  v_seq int;
begin
  select center_number, franchise_code into v_center_number, v_franchise_code
  from centers where id = p_center_id;

  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  if v_franchise_code is null then
    raise exception '409 center_id_not_set';
  end if;

  perform pg_advisory_xact_lock((1005 << 16) | (v_center_number & 65535), 1);

  insert into roll_counters (center_id, day, next_seq)
  values (p_center_id, p_day, 1)
  on conflict (center_id, day) do nothing;

  select next_seq into v_seq
  from roll_counters where center_id = p_center_id and day = p_day
  for update;

  if v_seq > 999 then
    raise exception '409 roll_range_exhausted';
  end if;

  update roll_counters set next_seq = next_seq + 1
  where center_id = p_center_id and day = p_day;

  return v_franchise_code || to_char(p_day, 'YYMMDD') || lpad(v_seq::text, 3, '0');
end;
$$;

revoke all on function next_student_roll(uuid, date) from public;
revoke all on function next_student_roll(uuid, date) from anon;
revoke all on function next_student_roll(uuid, date) from authenticated;
grant execute on function next_student_roll(uuid, date) to service_role;

-- 4. Student administration.
create or replace function admin_manage_student(
  p_actor_id uuid,
  p_center_id uuid,
  p_action text,
  p_student_id uuid,
  p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role user_role;
  v_active boolean;
  v_head_id uuid;
  v_head_active boolean;
  v_head_kind text;
  v_before students%rowtype;
  v_after students%rowtype;
  v_roll text;
  v_day date;
  v_phone text;
  v_name text;
  v_dup_count int;
  v_photo_path text;
begin
  select role, active into v_role, v_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_role is null or v_active is not true or v_role not in ('staff', 'admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  perform set_config('clt.audit_actor', p_actor_id::text, true);

  if p_action = 'create' then
    if p_student_id is null then
      raise exception '422 missing_student_id';
    end if;

    v_name := nullif(btrim(coalesce(p_payload->>'name', '')), '');
    v_phone := nullif(btrim(coalesce(p_payload->>'guardianPhone1', '')), '');
    if v_name is null then raise exception '422 missing_student_name'; end if;
    if v_phone is null then raise exception '422 missing_guardian_phone'; end if;
    if nullif(btrim(coalesce(p_payload->>'guardianName', '')), '') is null then
      raise exception '422 missing_guardian_name';
    end if;

    v_day := coalesce(nullif(p_payload->>'enrolledOn', '')::date, (now() at time zone 'Asia/Dhaka')::date);

    v_head_id := nullif(p_payload->>'tuitionFeeHeadId', '')::uuid;
    if v_head_id is not null then
      select active, kind into v_head_active, v_head_kind
      from fee_heads where id = v_head_id and center_id = p_center_id;
      if v_head_kind is null or not v_head_active or v_head_kind not in ('tuition', 'half') then
        raise exception '422 invalid_fee_head';
      end if;
    end if;

    -- The center must carry an assigned center ID before a student ID can exist.
    if (select franchise_code from centers where id = p_center_id) is null then
      raise exception '409 center_id_not_set';
    end if;

    v_roll := next_student_roll(p_center_id, v_day);

    insert into students (
      id, center_id, roll_no, name, guardian_name, guardian_phone_1, guardian_phone_2,
      guardian_whatsapp, guardian_email, guardian_address, photo_path, tuition_fee_head_id,
      enrolled_on, created_by
    ) values (
      p_student_id, p_center_id, v_roll, v_name,
      btrim(p_payload->>'guardianName'), v_phone,
      nullif(btrim(coalesce(p_payload->>'guardianPhone2', '')), ''),
      nullif(btrim(coalesce(p_payload->>'guardianWhatsapp', '')), ''),
      nullif(btrim(coalesce(p_payload->>'guardianEmail', '')), ''),
      nullif(btrim(coalesce(p_payload->>'guardianAddress', '')), ''),
      -- Photos attach only through 'set_photo' after the upload succeeds.
      null,
      v_head_id, v_day, p_actor_id
    ) returning * into v_after;

    return jsonb_build_object(
      'student_id', v_after.id,
      'roll_no', v_after.roll_no,
      'status', v_after.status
    );

  elsif p_action = 'set_photo' then
    select * into v_before from students where id = p_student_id and center_id = p_center_id;
    if v_before.id is null then raise exception '404 student_not_found'; end if;
    if v_before.status = 'withdrawn' then raise exception '422 student_withdrawn'; end if;

    v_photo_path := btrim(coalesce(p_payload->>'photoPath', ''));
    if v_photo_path !~* ('^' || p_center_id::text || '/' || p_student_id::text || '\.(jpg|png|webp)$') then
      raise exception '422 invalid_photo_path';
    end if;

    update students
    set photo_path = v_photo_path, updated_at = now()
    where id = p_student_id and center_id = p_center_id
    returning * into v_after;

    return jsonb_build_object(
      'student_id', v_after.id,
      'roll_no', v_after.roll_no,
      'status', v_after.status,
      'photo_path', v_after.photo_path
    );

  elsif p_action = 'update' then
    select * into v_before from students where id = p_student_id and center_id = p_center_id;
    if v_before.id is null then raise exception '404 student_not_found'; end if;
    if v_before.status = 'withdrawn' then raise exception '422 student_withdrawn'; end if;

    -- Plan 024 §8.4: staff may change only the plan head. Any other non-null
    -- field (PII, status, photo) is an admin/owner change.
    if v_role = 'staff' and exists (
      select 1
      from jsonb_each(coalesce(p_payload, '{}'::jsonb)) as kv(key, value)
      where kv.key not in ('tuitionFeeHeadId', 'action')
        and kv.value <> 'null'::jsonb
    ) then
      raise exception '403 unauthorized';
    end if;

    v_head_id := nullif(p_payload->>'tuitionFeeHeadId', '')::uuid;
    if v_head_id is not null then
      select active, kind into v_head_active, v_head_kind
      from fee_heads where id = v_head_id and center_id = p_center_id;
      if v_head_kind is null or not v_head_active or v_head_kind not in ('tuition', 'half') then
        raise exception '422 invalid_fee_head';
      end if;
    end if;

    if v_role = 'staff' then
      update students set
        tuition_fee_head_id = coalesce(v_head_id, tuition_fee_head_id),
        updated_at = now()
      where id = p_student_id and center_id = p_center_id
      returning * into v_after;
    else
      update students set
        name = coalesce(nullif(btrim(coalesce(p_payload->>'name', '')), ''), name),
        guardian_name = coalesce(nullif(btrim(coalesce(p_payload->>'guardianName', '')), ''), guardian_name),
        guardian_phone_1 = coalesce(nullif(btrim(coalesce(p_payload->>'guardianPhone1', '')), ''), guardian_phone_1),
        guardian_phone_2 = coalesce(nullif(btrim(coalesce(p_payload->>'guardianPhone2', '')), ''), guardian_phone_2),
        guardian_whatsapp = coalesce(nullif(btrim(coalesce(p_payload->>'guardianWhatsapp', '')), ''), guardian_whatsapp),
        guardian_email = coalesce(nullif(btrim(coalesce(p_payload->>'guardianEmail', '')), ''), guardian_email),
        guardian_address = coalesce(nullif(btrim(coalesce(p_payload->>'guardianAddress', '')), ''), guardian_address),
        tuition_fee_head_id = coalesce(v_head_id, tuition_fee_head_id),
        status = coalesce(nullif(p_payload->>'status', ''), status),
        updated_at = now()
      where id = p_student_id and center_id = p_center_id
      returning * into v_after;
    end if;

    -- The roll number, the center and the photo never change here.
    return jsonb_build_object('student_id', v_after.id, 'roll_no', v_after.roll_no, 'status', v_after.status);

  elsif p_action = 'withdraw' then
    if v_role not in ('admin', 'owner') then
      raise exception '403 unauthorized';
    end if;
    update students
    set status = 'withdrawn', withdrawn_at = now(), updated_at = now()
    where id = p_student_id and center_id = p_center_id and status <> 'withdrawn'
    returning * into v_after;
    if v_after.id is null then raise exception '404 student_not_found'; end if;
    return jsonb_build_object('student_id', v_after.id, 'roll_no', v_after.roll_no, 'status', v_after.status);

  elsif p_action = 'duplicate_check' then
    -- Plan 024 item 5: warn when the same name and guardian phone already exist.
    select count(*) into v_dup_count
    from students
    where center_id = p_center_id
      and lower(btrim(name)) = lower(btrim(coalesce(p_payload->>'name', '')))
      and regexp_replace(guardian_phone_1, '[^0-9]', '', 'g')
          = regexp_replace(coalesce(p_payload->>'guardianPhone1', ''), '[^0-9]', '', 'g')
      and status <> 'withdrawn';

    return jsonb_build_object('duplicate_count', v_dup_count, 'duplicate', v_dup_count > 0);
  else
    raise exception '400 invalid_action';
  end if;
end;
$$;

revoke all on function admin_manage_student(uuid, uuid, text, uuid, jsonb) from public;
revoke all on function admin_manage_student(uuid, uuid, text, uuid, jsonb) from anon;
revoke all on function admin_manage_student(uuid, uuid, text, uuid, jsonb) from authenticated;
grant execute on function admin_manage_student(uuid, uuid, text, uuid, jsonb) to service_role;

-- 5. Fee-head administration: name and active are editable; code, kind and
-- subjects are not, because a printed receipt and a published rate depend on them.
create or replace function admin_manage_fee_head(
  p_actor_id uuid,
  p_center_id uuid,
  p_action text,
  p_head_id uuid,
  p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role user_role;
  v_active boolean;
  v_head fee_heads%rowtype;
  v_used int;
begin
  select role, active into v_role, v_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_role is null or v_active is not true or v_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_action = 'list' then
    return (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', fh.id, 'code', fh.code, 'name', fh.name, 'kind', fh.kind,
        'subjects', fh.subjects, 'active', fh.active, 'sort_order', fh.sort_order
      ) order by fh.sort_order), '[]'::jsonb)
      from fee_heads fh where fh.center_id = p_center_id
    );
  end if;

  select * into v_head from fee_heads where id = p_head_id and center_id = p_center_id;
  if v_head.id is null then
    raise exception '404 fee_head_not_found';
  end if;

  if nullif(p_payload->>'active', '') = 'false' and v_head.active then
    select count(*) into v_used from entries where center_id = p_center_id and fee_head_id = p_head_id;
    if v_used > 0 then
      raise exception '422 fee_head_has_entries';
    end if;
  end if;

  update fee_heads set
    name = coalesce(nullif(btrim(coalesce(p_payload->>'name', '')), ''), name),
    active = coalesce((p_payload->>'active')::boolean, active),
    updated_at = now()
  where id = p_head_id and center_id = p_center_id
  returning * into v_head;

  return jsonb_build_object(
    'id', v_head.id, 'code', v_head.code, 'name', v_head.name,
    'kind', v_head.kind, 'subjects', v_head.subjects, 'active', v_head.active
  );
end;
$$;

revoke all on function admin_manage_fee_head(uuid, uuid, text, uuid, jsonb) from public;
revoke all on function admin_manage_fee_head(uuid, uuid, text, uuid, jsonb) from anon;
revoke all on function admin_manage_fee_head(uuid, uuid, text, uuid, jsonb) from authenticated;
grant execute on function admin_manage_fee_head(uuid, uuid, text, uuid, jsonb) to service_role;

-- 6. Student search for the student screen and the fee-entry picker.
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
      'status', s.status,
      'enrolledOn', s.enrolled_on,
      'tuitionFeeHeadId', s.tuition_fee_head_id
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
