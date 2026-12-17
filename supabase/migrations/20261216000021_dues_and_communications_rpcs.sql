-- Migration 20261216000021_dues_and_communications_rpcs.sql
-- Plan 025 Step 1 (CLT-T-119): server RPCs for monthly dues, one-time half-month
-- dues, waivers, message templates, communication logging, and the extended
-- settings RPC. All routines are SECURITY DEFINER with a pinned search_path and
-- granted to service_role only.

-- 1. rpc_generate_monthly_dues
create or replace function rpc_generate_monthly_dues(
  p_center_id uuid,
  p_period_month date,
  p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_upcoming_day int := 20;
  v_last_day int := 10;
  v_due_date date;
  v_last_payment_date date;
  v_upcoming_from date;
  v_profile_id uuid;
  v_student record;
  v_entry_id uuid;
  v_amount_poisha bigint;
  v_created int := 0;
  v_skipped int := 0;
  v_status text;
  v_paid_at timestamptz;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('staff', 'admin', 'owner', 'super_admin') then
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

  if p_period_month is null
     or date_trunc('month', p_period_month)::date <> p_period_month then
    raise exception '422 invalid_period_month';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  -- Lock class 1006 for this centre and month.
  perform pg_advisory_xact_lock(
    (1006 << 16) | (v_center_number & 65535),
    extract(year from p_period_month)::int * 12 + extract(month from p_period_month)::int
  );

  select fee_upcoming_notice_day, fee_last_payment_day
  into v_upcoming_day, v_last_day
  from app_settings where center_id = p_center_id;
  v_upcoming_day := coalesce(v_upcoming_day, 20);
  v_last_day := coalesce(v_last_day, 10);

  v_due_date := p_period_month;
  v_last_payment_date := make_date(
    extract(year from p_period_month)::int,
    extract(month from p_period_month)::int,
    v_last_day
  );
  v_upcoming_from := make_date(
    extract(year from (p_period_month - interval '1 month'))::int,
    extract(month from (p_period_month - interval '1 month'))::int,
    v_upcoming_day
  );

  -- Latest published profile effective on the period month; fall back to the
  -- latest published profile if none is effective yet; zero if none published.
  select id into v_profile_id
  from rate_profiles
  where center_id = p_center_id and status = 'published' and effective_from <= p_period_month
  order by effective_from desc, version desc
  limit 1;

  if v_profile_id is null then
    select id into v_profile_id
    from rate_profiles
    where center_id = p_center_id and status = 'published'
    order by version desc
    limit 1;
  end if;

  for v_student in
    select s.id as student_id, s.tuition_fee_head_id
    from students s
    join fee_heads fh on fh.id = s.tuition_fee_head_id and fh.center_id = s.center_id
    where s.center_id = p_center_id
      and s.status = 'active'
      and s.tuition_fee_head_id is not null
      and fh.active = true
      and fh.kind = 'tuition'
  loop
    if exists (
      select 1 from fee_dues
      where center_id = p_center_id
        and student_id = v_student.student_id
        and period_month = p_period_month
    ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    select e.id into v_entry_id
    from entries e
    join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
    where e.center_id = p_center_id
      and e.student_id = v_student.student_id
      and e.status = 'active'
      and e.period_month is not null
      and date_trunc('month', e.period_month)::date = p_period_month
      and fh.kind in ('tuition', 'half')
    order by e.server_seq asc
    limit 1;

    v_amount_poisha := null;
    if v_profile_id is not null then
      select amount_poisha into v_amount_poisha
      from fee_head_rates
      where center_id = p_center_id
        and rate_profile_id = v_profile_id
        and fee_head_id = v_student.tuition_fee_head_id;
    end if;
    v_amount_poisha := coalesce(v_amount_poisha, 0);

    v_status := case when v_entry_id is not null then 'paid' else 'pending' end;
    v_paid_at := case when v_entry_id is not null then now() else null end;

    insert into fee_dues (
      center_id, student_id, fee_head_id, period_month, amount_poisha,
      due_date, last_payment_date, upcoming_from, is_one_time_half_month,
      status, paid_entry_id, paid_at, created_by
    ) values (
      p_center_id, v_student.student_id, v_student.tuition_fee_head_id, p_period_month,
      v_amount_poisha, v_due_date, v_last_payment_date, v_upcoming_from, false,
      v_status, v_entry_id, v_paid_at, p_actor_id
    )
    on conflict (center_id, student_id, period_month) do nothing;

    if found then
      v_created := v_created + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;

  perform log_audit_event(
    p_center_id, p_actor_id, 'fee_dues.generate', 'fee_dues', p_center_id::text,
    null,
    jsonb_build_object(
      'period_month', to_char(p_period_month, 'YYYY-MM'),
      'created_count', v_created,
      'skipped_count', v_skipped
    )
  );

  return jsonb_build_object(
    'createdCount', v_created,
    'skippedCount', v_skipped,
    'periodMonth', to_char(p_period_month, 'YYYY-MM')
  );
end;
$$;

revoke all on function rpc_generate_monthly_dues(uuid, date, uuid) from public, anon, authenticated;
grant execute on function rpc_generate_monthly_dues(uuid, date, uuid) to service_role;

-- 2. rpc_create_half_month_due
create or replace function rpc_create_half_month_due(
  p_center_id uuid,
  p_student_id uuid,
  p_fee_head_id uuid,
  p_period_month date,
  p_actor_id uuid
) returns fee_dues language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_student_status text;
  v_head_kind text;
  v_upcoming_day int := 20;
  v_last_day int := 10;
  v_due_date date;
  v_last_payment_date date;
  v_upcoming_from date;
  v_profile_id uuid;
  v_amount_poisha bigint;
  v_entry_id uuid;
  v_status text;
  v_paid_at timestamptz;
  v_due fee_dues%rowtype;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('staff', 'admin', 'owner', 'super_admin') then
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

  if p_period_month is null
     or date_trunc('month', p_period_month)::date <> p_period_month then
    raise exception '422 invalid_period_month';
  end if;

  select status into v_student_status
  from students where id = p_student_id and center_id = p_center_id;
  if v_student_status is distinct from 'active' then
    raise exception '422 student_not_active';
  end if;

  select kind into v_head_kind
  from fee_heads where id = p_fee_head_id and center_id = p_center_id;
  if v_head_kind is null or v_head_kind <> 'half' then
    raise exception '422 invalid_half_month_head';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  perform pg_advisory_xact_lock(
    (1006 << 16) | (v_center_number & 65535),
    extract(year from p_period_month)::int * 12 + extract(month from p_period_month)::int
  );

  if exists (
    select 1 from fee_dues
    where center_id = p_center_id and student_id = p_student_id and period_month = p_period_month
  ) then
    raise exception '409 fee_due_already_exists';
  end if;

  select fee_upcoming_notice_day, fee_last_payment_day
  into v_upcoming_day, v_last_day
  from app_settings where center_id = p_center_id;
  v_upcoming_day := coalesce(v_upcoming_day, 20);
  v_last_day := coalesce(v_last_day, 10);

  v_due_date := p_period_month;
  v_last_payment_date := make_date(
    extract(year from p_period_month)::int,
    extract(month from p_period_month)::int,
    v_last_day
  );
  v_upcoming_from := make_date(
    extract(year from (p_period_month - interval '1 month'))::int,
    extract(month from (p_period_month - interval '1 month'))::int,
    v_upcoming_day
  );

  select id into v_profile_id
  from rate_profiles
  where center_id = p_center_id and status = 'published' and effective_from <= p_period_month
  order by effective_from desc, version desc
  limit 1;
  if v_profile_id is null then
    select id into v_profile_id
    from rate_profiles
    where center_id = p_center_id and status = 'published'
    order by version desc
    limit 1;
  end if;

  v_amount_poisha := null;
  if v_profile_id is not null then
    select amount_poisha into v_amount_poisha
    from fee_head_rates
    where center_id = p_center_id
      and rate_profile_id = v_profile_id
      and fee_head_id = p_fee_head_id;
  end if;
  v_amount_poisha := coalesce(v_amount_poisha, 0);

  select e.id into v_entry_id
  from entries e
  join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
  where e.center_id = p_center_id
    and e.student_id = p_student_id
    and e.status = 'active'
    and e.period_month is not null
    and date_trunc('month', e.period_month)::date = p_period_month
    and fh.kind in ('tuition', 'half')
  order by e.server_seq asc
  limit 1;

  v_status := case when v_entry_id is not null then 'paid' else 'pending' end;
  v_paid_at := case when v_entry_id is not null then now() else null end;

  insert into fee_dues (
    center_id, student_id, fee_head_id, period_month, amount_poisha,
    due_date, last_payment_date, upcoming_from, is_one_time_half_month,
    status, paid_entry_id, paid_at, created_by
  ) values (
    p_center_id, p_student_id, p_fee_head_id, p_period_month,
    v_amount_poisha, v_due_date, v_last_payment_date, v_upcoming_from, true,
    v_status, v_entry_id, v_paid_at, p_actor_id
  ) returning * into v_due;

  perform log_audit_event(
    p_center_id, p_actor_id, 'fee_due.create_half_month', 'fee_dues', v_due.id::text,
    null,
    jsonb_build_object(
      'student_id', p_student_id,
      'fee_head_id', p_fee_head_id,
      'period_month', to_char(p_period_month, 'YYYY-MM'),
      'is_one_time_half_month', true
    )
  );

  return v_due;
end;
$$;

revoke all on function rpc_create_half_month_due(uuid, uuid, uuid, date, uuid) from public, anon, authenticated;
grant execute on function rpc_create_half_month_due(uuid, uuid, uuid, date, uuid) to service_role;

-- 3. rpc_waive_fee_due
create or replace function rpc_waive_fee_due(
  p_center_id uuid,
  p_due_id uuid,
  p_reason text,
  p_actor_id uuid
) returns fee_dues language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_due fee_dues%rowtype;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('admin', 'owner', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  if v_reason is null or length(v_reason) < 5 then
    raise exception '422 waive_reason_required';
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

  select * into v_due
  from fee_dues where id = p_due_id and center_id = p_center_id;
  if v_due.id is null then
    raise exception '404 due_not_found';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  perform pg_advisory_xact_lock(
    (1006 << 16) | (v_center_number & 65535),
    extract(year from v_due.period_month)::int * 12 + extract(month from v_due.period_month)::int
  );

  select * into v_due
  from fee_dues
  where id = p_due_id and center_id = p_center_id
  for update;

  if v_due.status = 'paid' then
    raise exception '422 cannot_waive_paid_due';
  end if;
  if v_due.status = 'waived' then
    raise exception '422 due_already_waived';
  end if;

  update fee_dues
  set status = 'waived',
      waived_by = p_actor_id,
      waive_reason = v_reason,
      waived_at = now(),
      updated_at = now()
  where id = p_due_id and center_id = p_center_id
  returning * into v_due;

  perform log_audit_event(
    p_center_id, p_actor_id, 'fee_due.waive', 'fee_dues', v_due.id::text,
    jsonb_build_object('status', 'pending'),
    jsonb_build_object('status', 'waived', 'reason', v_reason)
  );

  return v_due;
end;
$$;

revoke all on function rpc_waive_fee_due(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function rpc_waive_fee_due(uuid, uuid, text, uuid) to service_role;

-- 4. rpc_upsert_message_template
create or replace function rpc_upsert_message_template(
  p_center_id uuid,
  p_channel text,
  p_language text,
  p_subject text,
  p_body text,
  p_actor_id uuid
) returns message_templates language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_subject text := nullif(btrim(coalesce(p_subject, '')), '');
  v_body text := btrim(coalesce(p_body, ''));
  v_row message_templates%rowtype;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('admin', 'owner', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  if p_channel is null or p_channel not in ('sms', 'email', 'whatsapp') then
    raise exception '422 invalid_channel';
  end if;
  if p_language is null or p_language not in ('en', 'bn') then
    raise exception '422 invalid_language';
  end if;
  if length(v_body) < 1 then
    raise exception '422 template_body_required';
  end if;
  if p_channel = 'email' and (v_subject is null or length(v_subject) < 1) then
    raise exception '422 template_subject_required';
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

  insert into message_templates (center_id, channel, language, subject, body, updated_by)
  values (
    p_center_id, p_channel, p_language,
    case when p_channel = 'email' then v_subject else null end,
    v_body, p_actor_id
  )
  on conflict (center_id, channel, language) do update set
    subject = excluded.subject,
    body = excluded.body,
    updated_by = excluded.updated_by,
    updated_at = now()
  returning * into v_row;

  perform log_audit_event(
    p_center_id, p_actor_id, 'message_template.upsert', 'message_templates', v_row.id::text,
    null,
    jsonb_build_object('channel', p_channel, 'language', p_language)
  );

  return v_row;
end;
$$;

revoke all on function rpc_upsert_message_template(uuid, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function rpc_upsert_message_template(uuid, text, text, text, text, uuid) to service_role;

-- 5. rpc_log_communication
create or replace function rpc_log_communication(
  p_center_id uuid,
  p_student_id uuid,
  p_due_id uuid,
  p_channel text,
  p_language text,
  p_actor_id uuid
) returns communication_log language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_phone1 text;
  v_phone2 text;
  v_whatsapp text;
  v_email text;
  v_due_student uuid;
  v_recipient text;
  v_row communication_log%rowtype;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id and (center_id = p_center_id or center_id is null)
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_active is not true
     or v_caller_role not in ('staff', 'admin', 'owner', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  if p_channel is null or p_channel not in ('call', 'sms', 'email', 'whatsapp') then
    raise exception '422 invalid_channel';
  end if;
  if p_language is not null and p_language not in ('en', 'bn') then
    raise exception '422 invalid_language';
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

  select guardian_phone_1, guardian_phone_2, guardian_whatsapp, guardian_email
  into v_phone1, v_phone2, v_whatsapp, v_email
  from students where id = p_student_id and center_id = p_center_id;
  if not found then
    raise exception '404 student_not_found';
  end if;

  if p_due_id is not null then
    select student_id into v_due_student
    from fee_dues where id = p_due_id and center_id = p_center_id;
    if v_due_student is null or v_due_student <> p_student_id then
      raise exception '422 due_student_mismatch';
    end if;
  end if;

  if p_channel in ('call', 'sms') then
    v_recipient := nullif(btrim(coalesce(v_phone1, '')), '');
    if v_recipient is null then
      v_recipient := nullif(btrim(coalesce(v_phone2, '')), '');
    end if;
  elsif p_channel = 'whatsapp' then
    v_recipient := nullif(btrim(coalesce(v_whatsapp, '')), '');
  else
    v_recipient := nullif(btrim(coalesce(v_email, '')), '');
  end if;

  if v_recipient is null then
    raise exception '422 missing_recipient_contact';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  insert into communication_log (center_id, student_id, due_id, channel, language, recipient, sent_by)
  values (p_center_id, p_student_id, p_due_id, p_channel, p_language, v_recipient, p_actor_id)
  returning * into v_row;

  perform log_audit_event(
    p_center_id, p_actor_id, 'communication.log', 'communication_log', v_row.id::text,
    null,
    jsonb_build_object(
      'student_id', p_student_id,
      'due_id', p_due_id,
      'channel', p_channel,
      'language', p_language
    )
  );

  return v_row;
end;
$$;

revoke all on function rpc_log_communication(uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function rpc_log_communication(uuid, uuid, uuid, text, text, uuid) to service_role;

-- 6. Extended admin_update_settings: adds the due schedule keys while keeping
-- net_label and reconcile_tolerance_poisha backward compatible.
create or replace function admin_update_settings(
  p_center_id uuid,
  p_settings jsonb,
  p_actor_id uuid
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_old_net_label text;
  v_old_tol bigint;
  v_old_notice_day int;
  v_old_last_day int;
  v_key text;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_caller_role is null or v_caller_active is not true or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in (
      'net_label', 'reconcile_tolerance_poisha',
      'fee_upcoming_notice_day', 'fee_last_payment_day'
    ) then
      raise exception '400 unknown_settings_key';
    end if;
  end loop;

  if (p_settings ? 'reconcile_tolerance_poisha')
     and (p_settings->>'reconcile_tolerance_poisha')::bigint < 0 then
    raise exception '422 tolerance_must_be_non_negative';
  end if;

  if p_settings ? 'fee_upcoming_notice_day' then
    if coalesce(p_settings->>'fee_upcoming_notice_day', '') !~ '^[0-9]+$'
       or (p_settings->>'fee_upcoming_notice_day')::int not between 1 and 28 then
      raise exception '422 invalid_due_schedule_day';
    end if;
  end if;

  if p_settings ? 'fee_last_payment_day' then
    if coalesce(p_settings->>'fee_last_payment_day', '') !~ '^[0-9]+$'
       or (p_settings->>'fee_last_payment_day')::int not between 1 and 28 then
      raise exception '422 invalid_due_schedule_day';
    end if;
  end if;

  insert into app_settings (center_id) values (p_center_id)
  on conflict (center_id) do nothing;

  select net_label, reconcile_tolerance_poisha, fee_upcoming_notice_day, fee_last_payment_day
  into v_old_net_label, v_old_tol, v_old_notice_day, v_old_last_day
  from app_settings where center_id = p_center_id;

  update app_settings
  set net_label = coalesce(p_settings->>'net_label', net_label),
      reconcile_tolerance_poisha = coalesce((p_settings->>'reconcile_tolerance_poisha')::bigint, reconcile_tolerance_poisha),
      fee_upcoming_notice_day = coalesce((p_settings->>'fee_upcoming_notice_day')::int, fee_upcoming_notice_day),
      fee_last_payment_day = coalesce((p_settings->>'fee_last_payment_day')::int, fee_last_payment_day),
      updated_at = now()
  where center_id = p_center_id;

  perform log_audit_event(
    p_center_id, p_actor_id, 'app_settings.update', 'app_settings', p_center_id::text,
    jsonb_build_object(
      'net_label', v_old_net_label,
      'reconcile_tolerance_poisha', v_old_tol,
      'fee_upcoming_notice_day', v_old_notice_day,
      'fee_last_payment_day', v_old_last_day
    ),
    p_settings
  );
end;
$$;

revoke all on function admin_update_settings(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function admin_update_settings(uuid, jsonb, uuid) to service_role;
