-- Migration 20261218000025_franchisor_rpcs.sql
-- Plan 027 Step 1 (CLT-T-136): seat-only franchisor account/grant management,
-- the active-grant check, access-log writer, and the masked read RPCs.
--
-- Every routine is SECURITY DEFINER with a pinned search_path, EXECUTE is revoked
-- from public/anon/authenticated and granted to service_role only. The actor and
-- role are resolved from the JWT (auth.uid()) as Plan 027 §3 requires.
-- Read RPCs take no advisory locks beyond row reads. Account and grant changes
-- write an audit_log row in the same transaction (Hard Rule 5).

-- ============================================================================
-- 1. Access-log writer used by the read RPCs.
-- ============================================================================
create or replace function fn_franchisor_log_access(
  p_franchisor_profile_id uuid,
  p_center_id uuid,
  p_report text,
  p_filters jsonb default '{}'::jsonb
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into franchisor_access_log (franchisor_profile_id, center_id, report, filters)
  values (p_franchisor_profile_id, p_center_id, p_report, coalesce(p_filters, '{}'::jsonb));
end;
$$;

revoke all on function fn_franchisor_log_access(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function fn_franchisor_log_access(uuid, uuid, text, jsonb) to service_role;

-- ============================================================================
-- 2. fn_franchisor_grant_check — active grant on an active center only.
-- ============================================================================
create or replace function fn_franchisor_grant_check(
  p_profile_id uuid,
  p_center_id uuid
) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from franchisor_grants g
    join centers c on c.id = g.center_id
    join profiles p on p.id = g.franchisor_profile_id
    where g.franchisor_profile_id = p_profile_id
      and g.center_id = p_center_id
      and g.revoked_at is null
      and c.status = 'active'
      and p.role = 'franchisor'
      and p.active = true
  );
$$;

revoke all on function fn_franchisor_grant_check(uuid, uuid) from public, anon, authenticated;
grant execute on function fn_franchisor_grant_check(uuid, uuid) to service_role;

-- ============================================================================
-- 3. admin_manage_franchisor — seat-only account create / deactivate.
-- ============================================================================
create or replace function admin_manage_franchisor(
  p_action text,
  p_email text,
  p_name text,
  p_profile_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_caller_role user_role;
  v_caller_active boolean;
  v_caller_center uuid;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_target_id uuid;
  v_target profiles%rowtype;
begin
  select role, active, center_id into v_caller_role, v_caller_active, v_caller_center
  from profiles where id = v_actor;
  if v_actor is null
     or v_caller_active is not true
     or v_caller_role is distinct from 'super_admin'::user_role
     or v_caller_center is not null then
    raise exception '403 unauthorized';
  end if;

  if p_action = 'create' then
    if v_email = ''
       or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      raise exception '422 invalid_email';
    end if;
    if v_name is null then
      raise exception '422 name_required';
    end if;

    select id into v_target_id from auth.users where lower(email) = v_email;
    if v_target_id is not null then
      select * into v_target from profiles where id = v_target_id;
      if v_target.id is not null and v_target.active is true then
        raise exception '409 franchisor_account_exists';
      end if;

      update auth.users
      set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
        || jsonb_build_object('role', 'franchisor', 'full_name', v_name)
      where id = v_target_id;
      insert into profiles (id, center_id, full_name, role, active)
      values (v_target_id, null, v_name, 'franchisor', true)
      on conflict (id) do update
      set center_id = null, full_name = v_name, role = 'franchisor', active = true, updated_at = now();

      perform log_audit_event(
        null, v_actor, 'franchisor.account.create', 'profiles', v_target_id::text,
        jsonb_build_object('active', false, 'role', v_target.role),
        jsonb_build_object('email', v_email, 'name', v_name, 'role', 'franchisor', 'active', true, 'reactivated', true)
      );
      return jsonb_build_object('profile_id', v_target_id, 'email', v_email, 'name', v_name, 'active', true);
    end if;

    v_target_id := gen_random_uuid();
    insert into auth.users (id, email, raw_app_meta_data)
    values (v_target_id, v_email, jsonb_build_object('role', 'franchisor', 'full_name', v_name));
    insert into profiles (id, center_id, full_name, role, active)
    values (v_target_id, null, v_name, 'franchisor', true)
    on conflict (id) do update
    set center_id = null, full_name = v_name, role = 'franchisor', active = true, updated_at = now();

    perform log_audit_event(
      null, v_actor, 'franchisor.account.create', 'profiles', v_target_id::text,
      null, jsonb_build_object('email', v_email, 'name', v_name, 'role', 'franchisor', 'active', true)
    );
    return jsonb_build_object('profile_id', v_target_id, 'email', v_email, 'name', v_name, 'active', true);

  elsif p_action = 'deactivate' then
    if p_profile_id is null then
      raise exception '422 profile_id_required';
    end if;
    if p_profile_id = v_actor then
      raise exception '403 cannot_target_self';
    end if;

    select * into v_target from profiles where id = p_profile_id;
    if v_target.id is null
       or v_target.role is distinct from 'franchisor'::user_role
       or v_target.center_id is not null then
      raise exception '404 franchisor_not_found';
    end if;

    if v_target.active is not true then
      return jsonb_build_object('profile_id', v_target.id, 'active', false);
    end if;

    update profiles set active = false, updated_at = now() where id = p_profile_id;

    perform log_audit_event(
      null, v_actor, 'franchisor.account.deactivate', 'profiles', p_profile_id::text,
      jsonb_build_object('active', true), jsonb_build_object('active', false)
    );
    return jsonb_build_object('profile_id', p_profile_id, 'active', false);

  else
    raise exception '400 invalid_action';
  end if;
end;
$$;

revoke all on function admin_manage_franchisor(text, text, text, uuid) from public, anon, authenticated;
grant execute on function admin_manage_franchisor(text, text, text, uuid) to service_role;

-- ============================================================================
-- 4. admin_manage_franchisor_grant — seat-only grant / revoke.
-- ============================================================================
create or replace function admin_manage_franchisor_grant(
  p_franchisor_profile_id uuid,
  p_center_id uuid,
  p_action text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_caller_role user_role;
  v_caller_active boolean;
  v_caller_center uuid;
  v_target profiles%rowtype;
  v_grant franchisor_grants%rowtype;
begin
  select role, active, center_id into v_caller_role, v_caller_active, v_caller_center
  from profiles where id = v_actor;
  if v_actor is null
     or v_caller_active is not true
     or v_caller_role is distinct from 'super_admin'::user_role
     or v_caller_center is not null then
    raise exception '403 unauthorized';
  end if;

  if p_franchisor_profile_id is null or p_center_id is null then
    raise exception '422 franchisor_profile_id_and_center_required';
  end if;

  select * into v_target from profiles where id = p_franchisor_profile_id;
  if v_target.id is null
     or v_target.role is distinct from 'franchisor'::user_role
     or v_target.center_id is not null then
    raise exception '404 franchisor_not_found';
  end if;

  if not exists (select 1 from centers where id = p_center_id) then
    raise exception '404 center_not_found';
  end if;

  if p_action = 'grant' then
    select * into v_grant
    from franchisor_grants
    where franchisor_profile_id = p_franchisor_profile_id
      and center_id = p_center_id
      and revoked_at is null;

    if v_grant.id is not null then
      return jsonb_build_object(
        'id', v_grant.id,
        'franchisor_profile_id', v_grant.franchisor_profile_id,
        'center_id', v_grant.center_id,
        'granted_by', v_grant.granted_by,
        'granted_at', v_grant.granted_at,
        'revoked_at', v_grant.revoked_at
      );
    end if;

    insert into franchisor_grants (franchisor_profile_id, center_id, granted_by)
    values (p_franchisor_profile_id, p_center_id, v_actor)
    returning * into v_grant;

    perform log_audit_event(
      p_center_id, v_actor, 'franchisor.grant.grant', 'franchisor_grants', v_grant.id::text,
      null,
      jsonb_build_object(
        'franchisor_profile_id', p_franchisor_profile_id,
        'center_id', p_center_id
      )
    );

    return jsonb_build_object(
      'id', v_grant.id,
      'franchisor_profile_id', v_grant.franchisor_profile_id,
      'center_id', v_grant.center_id,
      'granted_by', v_grant.granted_by,
      'granted_at', v_grant.granted_at,
      'revoked_at', v_grant.revoked_at
    );

  elsif p_action = 'revoke' then
    select * into v_grant
    from franchisor_grants
    where franchisor_profile_id = p_franchisor_profile_id
      and center_id = p_center_id
      and revoked_at is null;

    if v_grant.id is null then
      raise exception '404 franchisor_grant_not_found';
    end if;

    update franchisor_grants set revoked_at = now() where id = v_grant.id
    returning * into v_grant;

    perform log_audit_event(
      p_center_id, v_actor, 'franchisor.grant.revoke', 'franchisor_grants', v_grant.id::text,
      jsonb_build_object('revoked_at', null),
      jsonb_build_object(
        'revoked_at', v_grant.revoked_at,
        'franchisor_profile_id', p_franchisor_profile_id,
        'center_id', p_center_id
      )
    );

    return jsonb_build_object(
      'id', v_grant.id,
      'franchisor_profile_id', v_grant.franchisor_profile_id,
      'center_id', v_grant.center_id,
      'granted_by', v_grant.granted_by,
      'granted_at', v_grant.granted_at,
      'revoked_at', v_grant.revoked_at
    );

  else
    raise exception '400 invalid_action';
  end if;
end;
$$;

revoke all on function admin_manage_franchisor_grant(uuid, uuid, text) from public, anon, authenticated;
grant execute on function admin_manage_franchisor_grant(uuid, uuid, text) to service_role;

-- ============================================================================
-- 5. franchisor_revenue_by_center — aggregates per granted active center.
-- ============================================================================
create or replace function franchisor_revenue_by_center(
  p_from_month text,
  p_to_month text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role;
  v_active boolean;
  v_from date;
  v_to date;
  v_filters jsonb;
  v_result jsonb;
  v_center record;
begin
  select role, active into v_role, v_active from profiles where id = v_actor;
  if v_actor is null or v_role is distinct from 'franchisor'::user_role or v_active is not true then
    raise exception '403 unauthorized';
  end if;

  if coalesce(p_from_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or coalesce(p_to_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception '422 invalid_month_range';
  end if;
  v_from := to_date(p_from_month || '-01', 'YYYY-MM-DD');
  v_to := to_date(p_to_month || '-01', 'YYYY-MM-DD');
  if v_from > v_to then
    raise exception '422 invalid_month_range';
  end if;

  v_filters := jsonb_build_object('from_month', p_from_month, 'to_month', p_to_month);

  for v_center in
    select c.id
    from franchisor_grants g
    join centers c on c.id = g.center_id
    where g.franchisor_profile_id = v_actor and g.revoked_at is null
    order by c.id
  loop
    if fn_franchisor_grant_check(v_actor, v_center.id) then
      perform fn_franchisor_log_access(v_actor, v_center.id, 'revenue_by_center', v_filters);
    end if;
  end loop;

  select coalesce(
    jsonb_agg(row_json || jsonb_build_object('rank', rn) order by rn),
    '[]'::jsonb
  )
  into v_result
  from (
    select t.row_json, t.center_id,
           row_number() over (
             order by (t.row_json->>'gross_poisha')::bigint desc, t.center_id
           ) as rn
    from (
      select gr.center_id,
             jsonb_build_object(
               'center_id', gr.center_id,
               'center_code', gr.center_code,
               'center_name', gr.center_name,
               'gross_poisha', coalesce(sum(e.gross_poisha), 0)::text,
               'vat_poisha', coalesce(sum(e.vat_poisha), 0)::text,
               'commission_poisha', coalesce(sum(e.commission_poisha), 0)::text,
               'net_poisha', coalesce(sum(e.net_poisha), 0)::text,
               'entry_count', count(e.id)::int
             ) as row_json
      from (
        select c.id as center_id, c.code as center_code, c.name as center_name
        from franchisor_grants g
        join centers c on c.id = g.center_id
        where g.franchisor_profile_id = v_actor
          and g.revoked_at is null
          and c.status = 'active'
      ) gr
      left join entries e
        on e.center_id = gr.center_id
        and e.status = 'active'
        and date_trunc('month', e.entry_date)::date between v_from and v_to
      group by gr.center_id, gr.center_code, gr.center_name
    ) t
  ) ranked;

  return v_result;
end;
$$;

revoke all on function franchisor_revenue_by_center(text, text) from public, anon, authenticated;
grant execute on function franchisor_revenue_by_center(text, text) to service_role;

-- ============================================================================
-- 6. franchisor_center_detail — aggregates by fee head and month, one center.
-- ============================================================================
create or replace function franchisor_center_detail(
  p_center_id uuid,
  p_from_month text,
  p_to_month text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role;
  v_active boolean;
  v_from date;
  v_to date;
  v_filters jsonb;
  v_by_head jsonb;
  v_by_month jsonb;
begin
  select role, active into v_role, v_active from profiles where id = v_actor;
  if v_actor is null or v_role is distinct from 'franchisor'::user_role or v_active is not true then
    raise exception '403 unauthorized';
  end if;

  if coalesce(p_from_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or coalesce(p_to_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception '422 invalid_month_range';
  end if;
  v_from := to_date(p_from_month || '-01', 'YYYY-MM-DD');
  v_to := to_date(p_to_month || '-01', 'YYYY-MM-DD');
  if v_from > v_to then
    raise exception '422 invalid_month_range';
  end if;

  if p_center_id is null or not fn_franchisor_grant_check(v_actor, p_center_id) then
    raise exception '422 franchisor_center_not_granted';
  end if;

  v_filters := jsonb_build_object(
    'center_id', p_center_id,
    'from_month', p_from_month,
    'to_month', p_to_month
  );
  perform fn_franchisor_log_access(v_actor, p_center_id, 'center_detail', v_filters);

  select coalesce(jsonb_agg(jsonb_build_object(
    'fee_head_id', t.fee_head_id,
    'fee_head_name', t.fee_head_name,
    'gross_poisha', t.gross_poisha::text,
    'vat_poisha', t.vat_poisha::text,
    'commission_poisha', t.commission_poisha::text,
    'net_poisha', t.net_poisha::text,
    'entry_count', t.entry_count
  ) order by t.fee_head_name), '[]'::jsonb)
  into v_by_head
  from (
    select fh.id as fee_head_id, fh.name as fee_head_name,
           coalesce(sum(e.gross_poisha), 0) as gross_poisha,
           coalesce(sum(e.vat_poisha), 0) as vat_poisha,
           coalesce(sum(e.commission_poisha), 0) as commission_poisha,
           coalesce(sum(e.net_poisha), 0) as net_poisha,
           count(e.id)::int as entry_count
    from entries e
    join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
    where e.center_id = p_center_id
      and e.status = 'active'
      and date_trunc('month', e.entry_date)::date between v_from and v_to
    group by fh.id, fh.name
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object(
    'month', to_char(t.month, 'YYYY-MM'),
    'gross_poisha', t.gross_poisha::text,
    'vat_poisha', t.vat_poisha::text,
    'commission_poisha', t.commission_poisha::text,
    'net_poisha', t.net_poisha::text,
    'entry_count', t.entry_count
  ) order by t.month), '[]'::jsonb)
  into v_by_month
  from (
    select date_trunc('month', e.entry_date)::date as month,
           coalesce(sum(e.gross_poisha), 0) as gross_poisha,
           coalesce(sum(e.vat_poisha), 0) as vat_poisha,
           coalesce(sum(e.commission_poisha), 0) as commission_poisha,
           coalesce(sum(e.net_poisha), 0) as net_poisha,
           count(e.id)::int as entry_count
    from entries e
    where e.center_id = p_center_id
      and e.status = 'active'
      and date_trunc('month', e.entry_date)::date between v_from and v_to
    group by date_trunc('month', e.entry_date)::date
  ) t;

  return jsonb_build_object(
    'center_id', p_center_id,
    'by_fee_head', v_by_head,
    'by_month', v_by_month
  );
end;
$$;

revoke all on function franchisor_center_detail(uuid, text, text) from public, anon, authenticated;
grant execute on function franchisor_center_detail(uuid, text, text) to service_role;

-- ============================================================================
-- 7. franchisor_student_history — least-data row shape, one center.
-- Returns only roll_no, student_name, fee_head_name, period_month,
-- amount_poisha, entry_date and entry_number.
-- ============================================================================
create or replace function franchisor_student_history(
  p_center_id uuid,
  p_from_month text,
  p_to_month text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role;
  v_active boolean;
  v_from date;
  v_to date;
  v_filters jsonb;
  v_result jsonb;
begin
  select role, active into v_role, v_active from profiles where id = v_actor;
  if v_actor is null or v_role is distinct from 'franchisor'::user_role or v_active is not true then
    raise exception '403 unauthorized';
  end if;

  if coalesce(p_from_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or coalesce(p_to_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception '422 invalid_month_range';
  end if;
  v_from := to_date(p_from_month || '-01', 'YYYY-MM-DD');
  v_to := to_date(p_to_month || '-01', 'YYYY-MM-DD');
  if v_from > v_to then
    raise exception '422 invalid_month_range';
  end if;

  if p_center_id is null or not fn_franchisor_grant_check(v_actor, p_center_id) then
    raise exception '422 franchisor_center_not_granted';
  end if;

  v_filters := jsonb_build_object(
    'center_id', p_center_id,
    'from_month', p_from_month,
    'to_month', p_to_month
  );
  perform fn_franchisor_log_access(v_actor, p_center_id, 'student_history', v_filters);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roll_no', t.roll_no,
    'student_name', t.student_name,
    'fee_head_name', t.fee_head_name,
    'period_month', t.period_month,
    'amount_poisha', t.amount_poisha::text,
    'entry_date', t.entry_date,
    'entry_number', t.entry_number::text
  ) order by t.roll_no nulls last, t.entry_date, t.entry_number), '[]'::jsonb)
  into v_result
  from (
    select s.roll_no,
           s.name as student_name,
           fh.name as fee_head_name,
           to_char(date_trunc('month', coalesce(e.period_month, e.entry_date)), 'YYYY-MM') as period_month,
           e.gross_poisha as amount_poisha,
           e.entry_date,
           e.entry_number
    from entries e
    join students s on s.id = e.student_id and s.center_id = e.center_id
    join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
    where e.center_id = p_center_id
      and e.status = 'active'
      and date_trunc('month', coalesce(e.period_month, e.entry_date))::date between v_from and v_to
  ) t;

  return v_result;
end;
$$;

revoke all on function franchisor_student_history(uuid, text, text) from public, anon, authenticated;
grant execute on function franchisor_student_history(uuid, text, text) to service_role;

-- ============================================================================
-- 8. franchisor_commission — commission due vs paid per center and month.
-- ============================================================================
create or replace function franchisor_commission(
  p_from_month text,
  p_to_month text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role;
  v_active boolean;
  v_from date;
  v_to date;
  v_filters jsonb;
  v_result jsonb;
  v_center record;
begin
  select role, active into v_role, v_active from profiles where id = v_actor;
  if v_actor is null or v_role is distinct from 'franchisor'::user_role or v_active is not true then
    raise exception '403 unauthorized';
  end if;

  if coalesce(p_from_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or coalesce(p_to_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception '422 invalid_month_range';
  end if;
  v_from := to_date(p_from_month || '-01', 'YYYY-MM-DD');
  v_to := to_date(p_to_month || '-01', 'YYYY-MM-DD');
  if v_from > v_to then
    raise exception '422 invalid_month_range';
  end if;

  v_filters := jsonb_build_object('from_month', p_from_month, 'to_month', p_to_month);

  for v_center in
    select c.id
    from franchisor_grants g
    join centers c on c.id = g.center_id
    where g.franchisor_profile_id = v_actor and g.revoked_at is null
    order by c.id
  loop
    if fn_franchisor_grant_check(v_actor, v_center.id) then
      perform fn_franchisor_log_access(v_actor, v_center.id, 'commission', v_filters);
    end if;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'center_id', t.center_id,
    'center_name', t.center_name,
    'month', to_char(t.month, 'YYYY-MM'),
    'commission_due_poisha', t.commission_due_poisha::text,
    'commission_paid_poisha', t.commission_paid_poisha::text
  ) order by t.center_name, t.month), '[]'::jsonb)
  into v_result
  from (
    select c.id as center_id,
           c.name as center_name,
           s.month,
           coalesce(sum(s.expected_poisha), 0) as commission_due_poisha,
           coalesce(sum(s.paid_poisha), 0) as commission_paid_poisha
    from franchisor_grants g
    join centers c on c.id = g.center_id
    join settlements s on s.center_id = c.id
    join payables p on p.id = s.payable_id and p.center_id = s.center_id and p.kind = 'commission'
    where g.franchisor_profile_id = v_actor
      and g.revoked_at is null
      and c.status = 'active'
      and s.month between v_from and v_to
    group by c.id, c.name, s.month
  ) t;

  return v_result;
end;
$$;

revoke all on function franchisor_commission(text, text) from public, anon, authenticated;
grant execute on function franchisor_commission(text, text) to service_role;
