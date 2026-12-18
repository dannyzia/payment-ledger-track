-- Migration 20261217000023_expenses_and_commission_rpcs.sql
-- Plan 026 Step 1 (CLT-T-128): PL/pgSQL RPCs for expenses, expense heads, and the
-- BRAC Kumon commission monthly payable, plus re-issued settlement/reconciliation
-- and settings routines that include the commission stream.
--
-- Lock hierarchy extension: class 1007 is the per-center expense sequence lock.
-- Everything follows 1001 (month, ascending if two months) -> 1007 -> row lock.
-- All routines are SECURITY DEFINER with a pinned search_path and are granted to
-- service_role only.

-- ============================================================================
-- 1. Re-issued admin_manage_payable: allow kind = 'commission'.
-- ============================================================================
create or replace function admin_manage_payable(
  p_center_id uuid,
  p_action text,
  p_id uuid,
  p_kind text,
  p_method_id uuid,
  p_code text,
  p_name text,
  p_due_day int,
  p_remind_days_before int,
  p_active boolean,
  p_actor_id uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_id uuid;
  v_old record;
  v_method_exists uuid;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles where id = p_actor_id and center_id = p_center_id;
  if v_caller_role is null or v_caller_active is not true or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_due_day < 1 or p_due_day > 28 then
    raise exception '422 invalid_due_day';
  end if;

  if p_remind_days_before < 0 or p_remind_days_before > 14 then
    raise exception '422 invalid_remind_days_before';
  end if;

  if p_kind not in ('vat', 'method_charge', 'commission') then
    raise exception '422 invalid_payable_kind';
  end if;

  if p_kind = 'method_charge' then
    select id into v_method_exists from payment_methods where id = p_method_id and center_id = p_center_id;
    if v_method_exists is null then
      raise exception '422 invalid_payment_method_for_center';
    end if;
  elsif p_method_id is not null then
    raise exception '422 invalid_payable_method_for_kind';
  end if;

  if p_action = 'create' then
    v_id := coalesce(p_id, gen_random_uuid());
    insert into payables (id, center_id, code, name, kind, method_id, due_day, remind_days_before, active)
    values (v_id, p_center_id, p_code, p_name, p_kind, p_method_id, p_due_day, p_remind_days_before, p_active);

    perform log_audit_event(
      p_center_id, p_actor_id, 'payable.create', 'payables', v_id::text,
      null,
      jsonb_build_object('code', p_code, 'name', p_name, 'kind', p_kind, 'due_day', p_due_day, 'remind_days_before', p_remind_days_before, 'active', p_active)
    );
    return v_id;
  elsif p_action = 'update' then
    select code, name, kind, due_day, remind_days_before, active into v_old
    from payables where id = p_id and center_id = p_center_id;

    if v_old.code is null then
      raise exception '404 payable_not_found';
    end if;

    update payables
    set name = p_name,
        due_day = p_due_day,
        remind_days_before = p_remind_days_before,
        active = p_active,
        updated_at = now()
    where id = p_id and center_id = p_center_id;

    perform log_audit_event(
      p_center_id, p_actor_id, 'payable.update', 'payables', p_id::text,
      jsonb_build_object('name', v_old.name, 'due_day', v_old.due_day, 'remind_days_before', v_old.remind_days_before, 'active', v_old.active),
      jsonb_build_object('name', p_name, 'due_day', p_due_day, 'remind_days_before', p_remind_days_before, 'active', p_active)
    );
    return p_id;
  else
    raise exception '400 invalid_action';
  end if;
end;
$$;

revoke all on function admin_manage_payable(uuid, text, uuid, text, uuid, text, text, int, int, boolean, uuid) from public, anon, authenticated;
grant execute on function admin_manage_payable(uuid, text, uuid, text, uuid, text, text, int, int, boolean, uuid) to service_role;

-- ============================================================================
-- 2. Re-issued admin_update_settings: adds fiscal_year_mode.
-- The old three-argument overload is dropped so a three-argument call resolves
-- uniquely to the new trailing-default signature.
-- ============================================================================
drop function if exists admin_update_settings(uuid, jsonb, uuid);

create or replace function admin_update_settings(
  p_center_id uuid,
  p_settings jsonb,
  p_actor_id uuid,
  p_fiscal_year_mode text default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_old_net_label text;
  v_old_tol bigint;
  v_old_notice_day int;
  v_old_last_day int;
  v_old_fiscal_year_mode text;
  v_new_fiscal_year_mode text;
  v_key text;
  v_after jsonb;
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

  select status::text into v_center_status from centers where id = p_center_id;
  if v_center_status is null then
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

  for v_key in select jsonb_object_keys(coalesce(p_settings, '{}'::jsonb)) loop
    if v_key not in (
      'net_label', 'reconcile_tolerance_poisha',
      'fee_upcoming_notice_day', 'fee_last_payment_day',
      'fiscal_year_mode'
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

  if p_fiscal_year_mode is not null and p_fiscal_year_mode not in ('calendar', 'bd_fiscal') then
    raise exception '422 invalid_fiscal_year_mode';
  end if;

  if p_settings ? 'fiscal_year_mode'
     and (p_settings->>'fiscal_year_mode') is not null
     and (p_settings->>'fiscal_year_mode') not in ('calendar', 'bd_fiscal') then
    raise exception '422 invalid_fiscal_year_mode';
  end if;

  insert into app_settings (center_id) values (p_center_id)
  on conflict (center_id) do nothing;

  select net_label, reconcile_tolerance_poisha, fee_upcoming_notice_day, fee_last_payment_day, fiscal_year_mode
  into v_old_net_label, v_old_tol, v_old_notice_day, v_old_last_day, v_old_fiscal_year_mode
  from app_settings where center_id = p_center_id;

  v_new_fiscal_year_mode := coalesce(
    p_fiscal_year_mode,
    nullif(p_settings->>'fiscal_year_mode', ''),
    v_old_fiscal_year_mode,
    'calendar'
  );

  update app_settings
  set net_label = coalesce(p_settings->>'net_label', net_label),
      reconcile_tolerance_poisha = coalesce((p_settings->>'reconcile_tolerance_poisha')::bigint, reconcile_tolerance_poisha),
      fee_upcoming_notice_day = coalesce((p_settings->>'fee_upcoming_notice_day')::int, fee_upcoming_notice_day),
      fee_last_payment_day = coalesce((p_settings->>'fee_last_payment_day')::int, fee_last_payment_day),
      fiscal_year_mode = v_new_fiscal_year_mode,
      updated_at = now()
  where center_id = p_center_id;

  v_after := coalesce(p_settings, '{}'::jsonb)
    || case when p_fiscal_year_mode is not null
            then jsonb_build_object('fiscal_year_mode', p_fiscal_year_mode)
            else '{}'::jsonb end;

  perform log_audit_event(
    p_center_id, p_actor_id, 'app_settings.update', 'app_settings', p_center_id::text,
    jsonb_build_object(
      'net_label', v_old_net_label,
      'reconcile_tolerance_poisha', v_old_tol,
      'fee_upcoming_notice_day', v_old_notice_day,
      'fee_last_payment_day', v_old_last_day,
      'fiscal_year_mode', v_old_fiscal_year_mode
    ),
    v_after
  );
end;
$$;

revoke all on function admin_update_settings(uuid, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function admin_update_settings(uuid, jsonb, uuid, text) to service_role;

-- ============================================================================
-- 3. Re-issued generate_monthly_settlements: adds the commission stream.
-- ============================================================================
create or replace function generate_monthly_settlements(p_center_id uuid, p_month date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_payable_id uuid;
  v_expected bigint;
  v_rec record;
  v_center_number int;
begin
  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- 1. Month Advisory Lock (Class 1001, this center)
  perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  -- 2. Skip if month is closed
  if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
    return;
  end if;

  -- Stream 1: Government VAT
  select s.payable_id into v_payable_id
  from settlements s
  join payables p on p.id = s.payable_id and p.center_id = s.center_id
  where s.center_id = p_center_id and s.month = v_month and p.kind = 'vat'
  limit 1;

  if v_payable_id is null then
    select id into v_payable_id
    from payables
    where center_id = p_center_id and kind = 'vat'
    order by active desc, created_at desc
    limit 1;
  end if;

  if v_payable_id is not null then
    select coalesce(sum(vat_poisha), 0) into v_expected
    from entries
    where center_id = p_center_id
      and date_trunc('month', entry_date)::date = v_month and status = 'active';

    insert into settlements (center_id, payable_id, month, expected_poisha, paid_poisha, status)
    values (p_center_id, v_payable_id, v_month, v_expected, 0, calc_settlement_status(v_expected, 0))
    on conflict (center_id, payable_id, month) do update
    set expected_poisha = EXCLUDED.expected_poisha, updated_at = now()
    where not exists (
      select 1 from month_closes mc
      where mc.center_id = p_center_id and mc.month = v_month and mc.status = 'closed'
    );
  end if;

  -- Stream 2: Method Charges for distinct liability streams
  for v_rec in (
    select distinct id as method_id
    from payment_methods
    where center_id = p_center_id
      and (
        active = true
        or id in (
          select method_id from entries
          where center_id = p_center_id
            and date_trunc('month', entry_date)::date = v_month and status = 'active'
        )
        or id in (
          select p.method_id from settlements s
          join payables p on p.id = s.payable_id and p.center_id = s.center_id
          where s.center_id = p_center_id and s.month = v_month and p.kind = 'method_charge'
        )
      )
  ) loop
    v_payable_id := null;

    select s.payable_id into v_payable_id
    from settlements s
    join payables p on p.id = s.payable_id and p.center_id = s.center_id
    where s.center_id = p_center_id
      and s.month = v_month and p.kind = 'method_charge' and p.method_id = v_rec.method_id
    limit 1;

    if v_payable_id is null then
      select id into v_payable_id
      from payables
      where center_id = p_center_id and kind = 'method_charge' and method_id = v_rec.method_id
      order by active desc, created_at desc
      limit 1;
    end if;

    if v_payable_id is not null then
      select coalesce(sum(business_charge_poisha), 0) into v_expected
      from entries
      where center_id = p_center_id
        and date_trunc('month', entry_date)::date = v_month
        and method_id = v_rec.method_id and status = 'active';

      insert into settlements (center_id, payable_id, month, expected_poisha, paid_poisha, status)
      values (p_center_id, v_payable_id, v_month, v_expected, 0, calc_settlement_status(v_expected, 0))
      on conflict (center_id, payable_id, month) do update
      set expected_poisha = EXCLUDED.expected_poisha, updated_at = now()
      where not exists (
        select 1 from month_closes mc
        where mc.center_id = p_center_id and mc.month = v_month and mc.status = 'closed'
      );
    end if;
  end loop;

  -- Stream 3: BRAC Kumon Commission (CLT-D-053 Q11)
  v_payable_id := null;

  select s.payable_id into v_payable_id
  from settlements s
  join payables p on p.id = s.payable_id and p.center_id = s.center_id
  where s.center_id = p_center_id and s.month = v_month and p.kind = 'commission'
  limit 1;

  if v_payable_id is null then
    select id into v_payable_id
    from payables
    where center_id = p_center_id and kind = 'commission'
    order by active desc, created_at desc
    limit 1;
  end if;

  if v_payable_id is not null then
    select coalesce(sum(commission_poisha), 0) into v_expected
    from entries
    where center_id = p_center_id
      and date_trunc('month', entry_date)::date = v_month and status = 'active';

    insert into settlements (center_id, payable_id, month, expected_poisha, paid_poisha, status)
    values (p_center_id, v_payable_id, v_month, v_expected, 0, calc_settlement_status(v_expected, 0))
    on conflict (center_id, payable_id, month) do update
    set expected_poisha = EXCLUDED.expected_poisha, updated_at = now()
    where not exists (
      select 1 from month_closes mc
      where mc.center_id = p_center_id and mc.month = v_month and mc.status = 'closed'
    );
  end if;
end;
$$;

revoke all on function generate_monthly_settlements(uuid, date) from public, anon, authenticated;
grant execute on function generate_monthly_settlements(uuid, date) to service_role;

-- ============================================================================
-- 4. Re-issued fn_entries_recalc_settlements: commission in statement dirtying.
-- ============================================================================
create or replace function fn_entries_recalc_settlements()
returns trigger language plpgsql as $$
declare
  v_new_month date;
  v_old_month date;
  v_month_item date;
begin
  -- Filter evaluated inside function body (avoids invalid TG_OP/OLD in trigger WHEN clause)
  if not (NEW.status = 'active' or (TG_OP = 'UPDATE' and OLD.status = 'active')) then
    return NEW;
  end if;

  v_new_month := date_trunc('month', NEW.entry_date)::date;
  if TG_OP = 'UPDATE' then
    v_old_month := date_trunc('month', OLD.entry_date)::date;
  end if;

  -- Iterate through affected months in ascending order (preventing lock-inversion deadlocks)
  for v_month_item in select distinct m from unnest(array[v_new_month, v_old_month]) m where m is not null order by m asc loop
    -- Process only open months of this center
    if not exists (
      select 1 from month_closes
      where center_id = NEW.center_id and month = v_month_item and status = 'closed'
    ) then
      perform generate_monthly_settlements(NEW.center_id, v_month_item);

      -- Cascade statement expected poisha recalculation and invalidation back to 'open'
      -- Scoped strictly to statements of this center covering affected liability streams:
      -- VAT if (NEW.vat_poisha > 0 or OLD.vat_poisha > 0)
      -- Method Charge if method matches NEW.method_id or OLD.method_id
      -- Commission if (NEW.commission_poisha > 0 or OLD.commission_poisha > 0)
      update statements s
      set expected_poisha = (
        select coalesce(sum(
          case
            when p.kind = 'vat' then e.vat_poisha
            when p.kind = 'method_charge' and e.method_id = p.method_id then e.business_charge_poisha
            when p.kind = 'commission' then e.commission_poisha
            else 0
          end
        ), 0)
        from statement_payables sp
        join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
        join entries e on e.center_id = NEW.center_id
          and date_trunc('month', e.entry_date)::date = v_month_item and e.status = 'active'
        where sp.statement_id = s.id
      ),
      status = 'open',
      updated_at = now()
      where s.center_id = NEW.center_id
        and s.month = v_month_item
        and s.status in ('open', 'reconciled')
        and exists (
          select 1 from statement_payables sp
          join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
          where sp.statement_id = s.id
            and (
              (p.kind = 'vat' and (NEW.vat_poisha > 0 or (TG_OP = 'UPDATE' and OLD.vat_poisha > 0)))
              or
              (p.kind = 'method_charge' and (p.method_id = NEW.method_id or (TG_OP = 'UPDATE' and p.method_id = OLD.method_id)))
              or
              (p.kind = 'commission' and (NEW.commission_poisha > 0 or (TG_OP = 'UPDATE' and OLD.commission_poisha > 0)))
            )
        );

      update statement_payables sp
      set status = 'open'
      where sp.center_id = NEW.center_id
        and sp.month = v_month_item
        and sp.status = 'reconciled'
        and exists (
          select 1 from statements s
          where s.id = sp.statement_id and s.center_id = sp.center_id and s.status = 'open'
        );
    end if;
  end loop;

  return NEW;
end;
$$;

revoke all on function fn_entries_recalc_settlements() from public, anon, authenticated;

-- ============================================================================
-- 5. Re-issued create_statement: commission expected poisha.
-- ============================================================================
create or replace function create_statement(
  p_center_id uuid,
  p_kind text,
  p_month date,
  p_source text,
  p_file_storage_path text,
  p_file_sha256 text,
  p_statement_total_poisha bigint,
  p_payable_ids uuid[],
  p_lines jsonb,
  p_actor_id uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_center_number int;
  v_month date := date_trunc('month', p_month)::date;
  v_statement_id uuid;
  v_expected bigint := 0;
  v_payable_id uuid;
  v_line jsonb;
begin

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  select role into v_caller_role
  from profiles where id = p_actor_id and center_id = p_center_id and active = true;
  if v_caller_role is null or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_kind not in ('single_payable', 'combined_card') then
    raise exception '400 invalid_kind';
  end if;
  if p_source not in ('manual_total', 'file') then
    raise exception '400 invalid_source';
  end if;

  if p_statement_total_poisha < 0 then
    raise exception '422 statement_total_must_be_non_negative';
  end if;

  if p_payable_ids is null or coalesce(array_length(p_payable_ids, 1), 0) = 0 then
    raise exception '422 payable_ids_required';
  end if;

  if (select count(distinct pid) from unnest(p_payable_ids) pid) != array_length(p_payable_ids, 1) then
    raise exception '422 duplicate_payable_ids';
  end if;

  if (select count(*) from payables where center_id = p_center_id and id = any(p_payable_ids) and active = true) != array_length(p_payable_ids, 1) then
    raise exception '422 invalid_or_inactive_payable';
  end if;

  if p_kind = 'single_payable' and array_length(p_payable_ids, 1) != 1 then
    raise exception '422 single_payable_requires_exactly_one_payable';
  end if;

  if p_kind = 'combined_card' and array_length(p_payable_ids, 1) < 1 then
    raise exception '422 combined_card_requires_payables';
  end if;

  -- Line count and storage guards
  if p_source = 'file' then
    if p_lines is null or jsonb_array_length(p_lines) = 0 then
      raise exception '422 file_source_requires_lines';
    end if;
    if p_file_storage_path is null or p_file_sha256 is null or length(trim(p_file_sha256)) != 64 then
      raise exception '422 invalid_file_metadata';
    end if;
  else
    if p_lines is not null and jsonb_array_length(p_lines) > 0 then
      raise exception '422 manual_total_forbids_lines';
    end if;
  end if;

  -- 1. Advisory Month Lock First (Class 1001)
  perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
    raise exception '422 month_closed';
  end if;

  -- 2. Lock Hierarchy: payables FOR KEY SHARE
  perform id from payables where center_id = p_center_id and id = any(p_payable_ids) for key share;

  -- Overlap Check: Assert no payable is already covered by an active (open/reconciled) statement for this month
  if exists (
    select 1 from statement_payables sp
    join statements s on s.id = sp.statement_id and s.center_id = sp.center_id
    where sp.center_id = p_center_id
      and sp.payable_id = any(p_payable_ids)
      and sp.month = v_month
      and s.status in ('open', 'reconciled')
  ) then
    raise exception '422 payable_already_covered_by_active_statement';
  end if;

  -- Calculate expected poisha across covered payables
  select coalesce(sum(
    case
      when p.kind = 'vat' then e.vat_poisha
      when p.kind = 'method_charge' and e.method_id = p.method_id then e.business_charge_poisha
      when p.kind = 'commission' then e.commission_poisha
      else 0
    end
  ), 0) into v_expected
  from unnest(p_payable_ids) pid
  join payables p on p.id = pid and p.center_id = p_center_id
  join entries e on e.center_id = p_center_id
    and date_trunc('month', e.entry_date)::date = v_month and e.status = 'active';

  v_statement_id := gen_random_uuid();
  insert into statements (
    id, center_id, kind, month, source, file_storage_path, file_sha256,
    statement_total_poisha, expected_poisha, status, created_by
  ) values (
    v_statement_id, p_center_id, p_kind, v_month, p_source, p_file_storage_path, p_file_sha256,
    p_statement_total_poisha, v_expected, 'open', p_actor_id
  );

  foreach v_payable_id in array p_payable_ids loop
    insert into statement_payables (center_id, statement_id, payable_id, month, status)
    values (p_center_id, v_statement_id, v_payable_id, v_month, 'open');
  end loop;

  if p_source = 'file' and p_lines is not null and jsonb_array_length(p_lines) > 0 then
    for v_line in select * from jsonb_array_elements(p_lines) loop
      insert into statement_lines (
        center_id, statement_id, line_date, reference, gross_poisha, fee_poisha, raw, match_status, is_active_match
      ) values (
        p_center_id, v_statement_id, (v_line->>'lineDate')::date, nullif(upper(trim(v_line->>'reference')), ''),
        (v_line->>'grossPoisha')::bigint, (v_line->>'feePoisha')::bigint, v_line, 'unmatched', true
      );
    end loop;

    -- Execute automated 1-to-1 matching passes
    perform perform_statement_auto_match(p_center_id, v_statement_id, v_month);
  end if;

  perform log_audit_event(
    p_center_id, p_actor_id, 'statement.create', 'statements', v_statement_id::text, null,
    jsonb_build_object('kind', p_kind, 'month', v_month, 'source', p_source, 'total', p_statement_total_poisha)
  );

  return v_statement_id;
end;
$$;

revoke all on function create_statement(uuid, text, date, text, text, text, bigint, uuid[], jsonb, uuid) from public, anon, authenticated;
grant execute on function create_statement(uuid, text, date, text, text, text, bigint, uuid[], jsonb, uuid) to service_role;

-- ============================================================================
-- 6. Re-issued supersede_statement: commission expected poisha.
-- ============================================================================
create or replace function supersede_statement(
  p_center_id uuid,
  p_original_statement_id uuid,
  p_file_storage_path text,
  p_file_sha256 text,
  p_statement_total_poisha bigint,
  p_note text,
  p_lines jsonb,
  p_actor_id uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_center_number int;
  v_month date;
  v_orig record;
  v_new_id uuid;
  v_line jsonb;
  v_expected bigint;
begin

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  select role into v_caller_role
  from profiles where id = p_actor_id and center_id = p_center_id and active = true;
  if v_caller_role is null or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  if p_statement_total_poisha < 0 then
    raise exception '422 statement_total_must_be_non_negative';
  end if;

  -- 1. Read month without lock
  select month into v_month
  from statements where id = p_original_statement_id and center_id = p_center_id;
  if v_month is null then
    raise exception '422 statement_not_found';
  end if;

  v_month := date_trunc('month', v_month)::date;

  -- 2. Advisory Month Lock First
  perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
    raise exception '422 month_closed';
  end if;

  -- 2b. Row lock payables in trigger-aligned order FOR KEY SHARE
  perform p.id
  from statement_payables sp
  join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
  where sp.statement_id = p_original_statement_id and sp.center_id = p_center_id
  order by p.id asc
  for key share;

  -- 3. Row lock original statement AFTER month lock and payables lock
  select * into v_orig
  from statements where id = p_original_statement_id and center_id = p_center_id for update;
  if v_orig.status = 'superseded' then
    raise exception '422 cannot_supersede_already_superseded';
  end if;

  -- Line count and storage guards
  if v_orig.source = 'file' then
    if p_lines is null or jsonb_array_length(p_lines) = 0 then
      raise exception '422 file_source_requires_lines';
    end if;
    if p_file_storage_path is null or p_file_sha256 is null or length(trim(p_file_sha256)) != 64 then
      raise exception '422 invalid_file_metadata';
    end if;
  else
    if p_lines is not null and jsonb_array_length(p_lines) > 0 then
      raise exception '422 manual_total_forbids_lines';
    end if;
  end if;

  -- Compute live expected_poisha from active entries across covered payables
  select coalesce(sum(
    case
      when p.kind = 'vat' then e.vat_poisha
      when p.kind = 'method_charge' and e.method_id = p.method_id then e.business_charge_poisha
      when p.kind = 'commission' then e.commission_poisha
      else 0
    end
  ), 0) into v_expected
  from statement_payables sp
  join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
  join entries e on e.center_id = p_center_id
    and date_trunc('month', e.entry_date)::date = v_month and e.status = 'active'
  where sp.statement_id = p_original_statement_id and sp.center_id = p_center_id;

  v_new_id := gen_random_uuid();

  -- Insert replacement statement row first
  insert into statements (
    id, center_id, kind, month, source, file_storage_path, file_sha256,
    statement_total_poisha, expected_poisha, status, note, created_by
  ) values (
    v_new_id, p_center_id, v_orig.kind, v_month, v_orig.source, p_file_storage_path, p_file_sha256,
    p_statement_total_poisha, v_expected, 'open', p_note, p_actor_id
  );

  -- Mark original statement_payables superseded first to satisfy uq_active_statement_coverage
  update statement_payables set status = 'superseded'
  where statement_id = p_original_statement_id and center_id = p_center_id;

  -- Copy covered payables to replacement statement
  insert into statement_payables (center_id, statement_id, payable_id, month, status)
  select p_center_id, v_new_id, payable_id, month, 'open'
  from statement_payables
  where statement_id = p_original_statement_id and center_id = p_center_id;

  update statements
  set status = 'superseded', superseded_by = v_new_id, updated_at = now()
  where id = p_original_statement_id and center_id = p_center_id;

  update statement_lines set is_active_match = false
  where statement_id = p_original_statement_id and center_id = p_center_id;

  if v_orig.source = 'file' and p_lines is not null and jsonb_array_length(p_lines) > 0 then
    for v_line in select * from jsonb_array_elements(p_lines) loop
      insert into statement_lines (
        center_id, statement_id, line_date, reference, gross_poisha, fee_poisha, raw, match_status, is_active_match
      ) values (
        p_center_id, v_new_id, (v_line->>'lineDate')::date, nullif(upper(trim(v_line->>'reference')), ''),
        (v_line->>'grossPoisha')::bigint, (v_line->>'feePoisha')::bigint, v_line, 'unmatched', true
      );
    end loop;

    -- Execute automated 1-to-1 matching passes
    perform perform_statement_auto_match(p_center_id, v_new_id, v_month);
  end if;

  perform log_audit_event(
    p_center_id, p_actor_id, 'statement.supersede', 'statements', p_original_statement_id::text,
    jsonb_build_object('status', v_orig.status), jsonb_build_object('status', 'superseded', 'superseded_by', v_new_id)
  );

  return v_new_id;
end;
$$;

revoke all on function supersede_statement(uuid, uuid, text, text, bigint, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function supersede_statement(uuid, uuid, text, text, bigint, text, jsonb, uuid) to service_role;

-- ============================================================================
-- 7. Re-issued reconcile_statement: commission expected poisha and coverage.
-- ============================================================================
create or replace function reconcile_statement(
  p_center_id uuid,
  p_statement_id uuid,
  p_note text,
  p_actor_id uuid
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_center_number int;
  v_month date;
  v_stmt record;
  v_tol bigint;
  v_live_expected bigint;
  v_invalid_lines int;
  v_unmatched_count int;
  v_uncovered_entries int;
begin
  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  select role into v_caller_role
  from profiles where id = p_actor_id and center_id = p_center_id and active = true;
  if v_caller_role is null or v_caller_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
  end if;

  -- 1. Read month without row lock to respect global lock hierarchy
  select month into v_month
  from statements where id = p_statement_id and center_id = p_center_id;
  if v_month is null then
    raise exception '422 statement_not_found';
  end if;

  v_month := date_trunc('month', v_month)::date;

  -- 2. Advisory Month Lock First (Class 1001)
  perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
    raise exception '422 month_closed';
  end if;

  -- 3. Row Locks: payables (KEY SHARE) -> statements (FOR UPDATE)
  perform p.id
  from statement_payables sp
  join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
  where sp.statement_id = p_statement_id and sp.center_id = p_center_id
  order by p.id asc
  for key share;

  select * into v_stmt
  from statements where id = p_statement_id and center_id = p_center_id for update;

  if v_stmt.status != 'open' then
    raise exception '422 cannot_reconcile_non_open_statement';
  end if;

  v_tol := coalesce((select reconcile_tolerance_poisha from app_settings where center_id = p_center_id), 100);

  -- Compute live expected_poisha from active entries across covered payables
  select coalesce(sum(
    case
      when p.kind = 'vat' then e.vat_poisha
      when p.kind = 'method_charge' and e.method_id = p.method_id then e.business_charge_poisha
      when p.kind = 'commission' then e.commission_poisha
      else 0
    end
  ), 0) into v_live_expected
  from statement_payables sp
  join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
  join entries e on e.center_id = p_center_id
    and date_trunc('month', e.entry_date)::date = v_month
    and e.status = 'active'
  where sp.statement_id = p_statement_id
    and sp.center_id = p_center_id;

  if v_stmt.source = 'manual_total' then
    -- Mode A: Totals-only
    if (select count(*) from statement_lines where statement_id = p_statement_id and center_id = p_center_id) > 0 then
      raise exception '422 manual_total_has_lines';
    end if;

    if v_stmt.expected_poisha != v_live_expected then
      raise exception '422 expected_poisha_mismatch';
    end if;
  else
    -- Mode B: File-based line matching (PRD §7.3 lines 1069-1076)
    -- Assertion 1: Line Integrity: Every matched line references an active entry in v_month
    -- within p_center_id that satisfies covered payable applicability for this statement
    select count(*) into v_invalid_lines
    from statement_lines sl
    left join entries e on e.id = sl.matched_entry_id and e.center_id = sl.center_id
    where sl.statement_id = p_statement_id
      and sl.center_id = p_center_id
      and sl.match_status = 'matched'
      and (
        e.id is null
        or e.status != 'active'
        or date_trunc('month', e.entry_date)::date != v_month
        or not exists (
          select 1 from statement_payables sp
          join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
          where sp.statement_id = p_statement_id
            and sp.center_id = p_center_id
            and (
              (p.kind = 'vat' and e.vat_poisha > 0)
              or (p.kind = 'method_charge' and p.method_id = e.method_id and e.business_charge_poisha > 0)
              or (p.kind = 'commission' and e.commission_poisha > 0)
            )
        )
      );

    if v_invalid_lines > 0 then
      raise exception '422 invalid_matched_entry';
    end if;

    -- Assertion 2: Statement-side: Check no unmatched statement lines remain
    select count(*) into v_unmatched_count
    from statement_lines
    where statement_id = p_statement_id
      and center_id = p_center_id
      and match_status = 'unmatched';

    if v_unmatched_count > 0 then
      raise exception '422 unmatched_statement_lines_remain';
    end if;

    -- Assertion 3: Entry-side coverage assertion (PRD §7.3 lines 1069-1076)
    -- Every active entry in p_center_id and v_month generating liability for this statement's payables
    -- must be either matched to an active line in THIS statement OR have an approved row in entry_reconciliation_exceptions
    select count(*) into v_uncovered_entries
    from statement_payables sp
    join payables p on p.id = sp.payable_id and p.center_id = sp.center_id
    join entries e on e.center_id = p_center_id
      and date_trunc('month', e.entry_date)::date = v_month
      and e.status = 'active'
    where sp.statement_id = p_statement_id
      and sp.center_id = p_center_id
      and (
        (p.kind = 'vat' and e.vat_poisha > 0)
        or (p.kind = 'method_charge' and p.method_id = e.method_id and e.business_charge_poisha > 0)
        or (p.kind = 'commission' and e.commission_poisha > 0)
      )
      and not exists (
        select 1 from statement_lines sl
        where sl.center_id = p_center_id
          and sl.statement_id = p_statement_id
          and sl.matched_entry_id = e.id
          and sl.is_active_match = true
      )
      and not exists (
        select 1 from entry_reconciliation_exceptions ere
        where ere.center_id = p_center_id
          and ere.entry_id = e.id
          and ere.payable_id = p.id
          and ere.month = v_month
          and ere.status = 'approved'
      );

    if v_uncovered_entries > 0 then
      raise exception '422 unmatched_entries_without_approved_exceptions';
    end if;
  end if;

  -- Variance Clearance check applies to BOTH Mode A and Mode B
  if abs(v_stmt.statement_total_poisha - v_live_expected) > v_tol and length(trim(coalesce(p_note, ''))) = 0 then
    raise exception '422 variance_exceeds_tolerance';
  end if;

  update statements
  set status = 'reconciled',
      expected_poisha = v_live_expected,
      note = coalesce(nullif(p_note, ''), note),
      reconciled_by = p_actor_id,
      reconciled_at = now(),
      updated_at = now()
  where id = p_statement_id and center_id = p_center_id;

  update statement_payables
  set status = 'reconciled'
  where statement_id = p_statement_id and center_id = p_center_id;

  perform log_audit_event(
    p_center_id, p_actor_id, 'statement.reconcile', 'statements', p_statement_id::text,
    jsonb_build_object('status', v_stmt.status),
    jsonb_build_object('status', 'reconciled', 'note', p_note)
  );
end;
$$;

revoke all on function reconcile_statement(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function reconcile_statement(uuid, uuid, text, uuid) to service_role;

-- ============================================================================
-- 8. Re-issued review_entry_reconciliation_exception: commission applicable.
-- Preserves the platform-seat allowance (20261116000012).
-- ============================================================================
create or replace function review_entry_reconciliation_exception(
  p_center_id uuid,
  p_entry_id uuid,
  p_payable_id uuid,
  p_action text,
  p_reason text,
  p_actor_id uuid
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_center_number int;
  v_month date;
  v_entry_status entry_status;
  v_entry_method_id uuid;
  v_payable_kind text;
  v_payable_method_id uuid;
  v_exception_id uuid;
begin
  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select center_number into v_center_number from centers where id = p_center_id;
  if v_center_number is null then
    raise exception '422 center_not_found';
  end if;

  -- Plan 023 step 13: the platform seat holds no centre profile, so its role is read
  -- from the platform row. A centre profile still wins when both exist.
  select role into v_caller_role
  from profiles
  where id = p_actor_id
    and (center_id = p_center_id or center_id is null)
    and active = true
  order by center_id nulls last
  limit 1;
  if v_caller_role is null or v_caller_role not in ('admin', 'owner', 'super_admin') then
    raise exception '403 unauthorized';
  end if;

  if p_action not in ('approved', 'rejected') then
    raise exception '422 invalid_action';
  end if;

  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception '422 reason_required';
  end if;

  select date_trunc('month', entry_date)::date into v_month
  from entries where id = p_entry_id and center_id = p_center_id;
  if v_month is null then
    raise exception '422 entry_not_found';
  end if;

  -- 1. Advisory Month Lock First (Class 1001)
  perform pg_advisory_xact_lock((1001 << 16) | (v_center_number & 65535), extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  if exists (select 1 from month_closes where center_id = p_center_id and month = v_month and status = 'closed') then
    raise exception '422 month_closed';
  end if;

  -- 2. Sequence Advisory Lock (Class 1002) before row locks
  perform pg_advisory_xact_lock((1002 << 16) | (v_center_number & 65535), 1);

  -- 3. Row Locks in Order: payables (KEY SHARE) -> entries (FOR UPDATE) -> entry_reconciliation_exceptions
  select kind, method_id into v_payable_kind, v_payable_method_id
  from payables where id = p_payable_id and center_id = p_center_id for key share;
  if v_payable_kind is null then
    raise exception '422 payable_not_found';
  end if;

  select status, method_id into v_entry_status, v_entry_method_id
  from entries where id = p_entry_id and center_id = p_center_id for update;
  if v_entry_status != 'active' then
    raise exception '422 cannot_except_non_active_entry';
  end if;

  -- Assert payable applicability
  if not (
    (v_payable_kind = 'vat')
    or (v_payable_kind = 'commission')
    or (v_payable_kind = 'method_charge' and v_payable_method_id = v_entry_method_id)
  ) then
    raise exception '422 payable_not_applicable_to_entry';
  end if;

  insert into entry_reconciliation_exceptions (
    center_id, entry_id, payable_id, month, status, reason, reviewed_by, reviewed_at, updated_at
  ) values (
    p_center_id, p_entry_id, p_payable_id, v_month, p_action, p_reason, p_actor_id, now(), now()
  )
  on conflict (center_id, entry_id, payable_id, month) do update
  set status = p_action,
      reason = p_reason,
      reviewed_by = p_actor_id,
      reviewed_at = now(),
      updated_at = now()
  returning id into v_exception_id;

  perform log_audit_event(
    p_center_id, p_actor_id, 'entry.reconciliation_exception', 'entry_reconciliation_exceptions',
    v_exception_id::text,
    null,
    jsonb_build_object(
      'action', p_action, 'reason', p_reason,
      'entry_id', p_entry_id, 'payable_id', p_payable_id, 'month', v_month
    )
  );
end;
$$;

revoke all on function review_entry_reconciliation_exception(uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function review_entry_reconciliation_exception(uuid, uuid, uuid, text, text, uuid) to service_role;

-- ============================================================================
-- 9. Expense entry JSON projection (bigint poisha serialized as text).
-- ============================================================================
create or replace function fn_expense_entry_json(p_row expense_entries)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', p_row.id,
    'center_id', p_row.center_id,
    'expense_number', p_row.expense_number::text,
    'expense_head_id', p_row.expense_head_id,
    'entry_date', p_row.entry_date,
    'amount_poisha', p_row.amount_poisha::text,
    'vat_poisha', p_row.vat_poisha::text,
    'method_id', p_row.method_id,
    'rate_profile_id', p_row.rate_profile_id,
    'charge_bp', p_row.charge_bp,
    'charge_poisha', p_row.charge_poisha::text,
    'total_outflow_poisha', p_row.total_outflow_poisha::text,
    'remark', p_row.remark,
    'txn_ref', p_row.txn_ref,
    'status', p_row.status,
    'void_requested_by', p_row.void_requested_by,
    'void_requested_at', p_row.void_requested_at,
    'void_request_reason', p_row.void_request_reason,
    'voided_by', p_row.voided_by,
    'voided_at', p_row.voided_at,
    'void_reason', p_row.void_reason,
    'supersedes_id', p_row.supersedes_id,
    'superseded_at', p_row.superseded_at,
    'created_by', p_row.created_by,
    'created_at', p_row.created_at,
    'updated_at', p_row.updated_at
  );
$$;

revoke all on function fn_expense_entry_json(expense_entries) from public, anon, authenticated;
grant execute on function fn_expense_entry_json(expense_entries) to service_role;

-- ============================================================================
-- 10. admin_manage_expense_head
-- ============================================================================
create or replace function fn_expense_head_json(p_row expense_heads)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', p_row.id,
    'center_id', p_row.center_id,
    'code', p_row.code,
    'name', p_row.name,
    'sort_order', p_row.sort_order,
    'active', p_row.active,
    'created_at', p_row.created_at,
    'updated_at', p_row.updated_at
  );
$$;

revoke all on function fn_expense_head_json(expense_heads) from public, anon, authenticated;
grant execute on function fn_expense_head_json(expense_heads) to service_role;

create or replace function admin_manage_expense_head(
  p_actor_id uuid,
  p_center_id uuid,
  p_action text,
  p_head_id uuid default null,
  p_code text default null,
  p_name text default null,
  p_sort_order int default null,
  p_active boolean default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_head expense_heads%rowtype;
  v_before expense_heads%rowtype;
  v_code text := nullif(btrim(coalesce(p_code, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_id uuid;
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

  select status::text into v_center_status from centers where id = p_center_id;
  if v_center_status is null then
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

  if p_action = 'create' then
    if v_code is null or length(v_code) > 32 then
      raise exception '422 invalid_expense_head_code';
    end if;
    if v_name is null or length(v_name) > 120 then
      raise exception '422 invalid_expense_head_name';
    end if;

    if exists (
      select 1 from expense_heads
      where center_id = p_center_id
        and (code = v_code or lower(btrim(name)) = lower(v_name))
    ) then
      raise exception '409 expense_head_exists';
    end if;

    insert into expense_heads (center_id, code, name, sort_order, active)
    values (p_center_id, v_code, v_name, coalesce(p_sort_order, 100), coalesce(p_active, true))
    returning * into v_head;

    perform log_audit_event(
      p_center_id, p_actor_id, 'expense_head.create', 'expense_heads', v_head.id::text,
      null,
      jsonb_build_object('code', v_head.code, 'name', v_head.name, 'sort_order', v_head.sort_order, 'active', v_head.active)
    );
    return fn_expense_head_json(v_head);

  elsif p_action = 'update' then
    select * into v_before from expense_heads where id = p_head_id and center_id = p_center_id;
    if v_before.id is null then
      raise exception '404 expense_head_not_found';
    end if;

    v_name := coalesce(v_name, v_before.name);
    if length(v_name) > 120 then
      raise exception '422 invalid_expense_head_name';
    end if;

    if exists (
      select 1 from expense_heads
      where center_id = p_center_id
        and id <> p_head_id
        and lower(btrim(name)) = lower(v_name)
    ) then
      raise exception '409 expense_head_exists';
    end if;

    update expense_heads
    set name = v_name,
        sort_order = coalesce(p_sort_order, sort_order),
        active = coalesce(p_active, active),
        updated_at = now()
    where id = p_head_id and center_id = p_center_id
    returning * into v_head;

    perform log_audit_event(
      p_center_id, p_actor_id, 'expense_head.update', 'expense_heads', v_head.id::text,
      jsonb_build_object('name', v_before.name, 'sort_order', v_before.sort_order, 'active', v_before.active),
      jsonb_build_object('name', v_head.name, 'sort_order', v_head.sort_order, 'active', v_head.active)
    );
    return fn_expense_head_json(v_head);

  elsif p_action = 'toggle' then
    select * into v_before from expense_heads where id = p_head_id and center_id = p_center_id;
    if v_before.id is null then
      raise exception '404 expense_head_not_found';
    end if;

    update expense_heads
    set active = coalesce(p_active, not active),
        updated_at = now()
    where id = p_head_id and center_id = p_center_id
    returning * into v_head;

    perform log_audit_event(
      p_center_id, p_actor_id, 'expense_head.toggle', 'expense_heads', v_head.id::text,
      jsonb_build_object('active', v_before.active),
      jsonb_build_object('active', v_head.active)
    );
    return fn_expense_head_json(v_head);

  else
    raise exception '400 invalid_action';
  end if;
end;
$$;

revoke all on function admin_manage_expense_head(uuid, uuid, text, uuid, text, text, int, boolean) from public, anon, authenticated;
grant execute on function admin_manage_expense_head(uuid, uuid, text, uuid, text, text, int, boolean) to service_role;

-- ============================================================================
-- 11. rpc_create_expense
-- ============================================================================
create or replace function rpc_create_expense(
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

  select coalesce((
    select charge_bp from method_rates
    where center_id = p_center_id
      and rate_profile_id = v_rate_profile_id
      and method_id = p_method_id
  ), 0) into v_charge_bp;

  v_charge_poisha := ((p_amount_poisha * v_charge_bp::bigint) + 5000) / 10000;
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

revoke all on function rpc_create_expense(uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) from public, anon, authenticated;
grant execute on function rpc_create_expense(uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) to service_role;

-- ============================================================================
-- 12. rpc_request_void_expense
-- ============================================================================
create or replace function rpc_request_void_expense(
  p_center_id uuid,
  p_actor_id uuid,
  p_expense_id uuid,
  p_reason text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_entry_date date;
  v_created_by uuid;
  v_month date;
  v_row expense_entries%rowtype;
begin
  select role, active into v_caller_role, v_caller_active
  from profiles
  where id = p_actor_id
    and (center_id = p_center_id or center_id is null)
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

  if v_reason is null then
    raise exception '422 reason_required';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select entry_date, created_by into v_entry_date, v_created_by
  from expense_entries where id = p_expense_id and center_id = p_center_id;
  if v_entry_date is null then
    raise exception '404 expense_not_found';
  end if;

  -- Staff may request void only on their own expense.
  if v_caller_role = 'staff' and v_created_by <> p_actor_id then
    raise exception '403 unauthorized';
  end if;

  v_month := date_trunc('month', v_entry_date)::date;

  -- Step 1: month lock (Class 1001), then closed-month refusal.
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

  -- Step 2: row lock.
  select * into v_row
  from expense_entries
  where id = p_expense_id and center_id = p_center_id
  for update;

  if v_row.status <> 'active' then
    raise exception '409 expense_not_active';
  end if;

  update expense_entries
  set void_requested_by = p_actor_id,
      void_requested_at = now(),
      void_request_reason = v_reason,
      updated_at = now()
  where id = p_expense_id and center_id = p_center_id
  returning * into v_row;

  perform log_audit_event(
    p_center_id, p_actor_id, 'expense.request_void', 'expense_entries', v_row.id::text,
    jsonb_build_object('status', 'active'),
    jsonb_build_object('status', 'active', 'void_requested_by', p_actor_id, 'void_request_reason', v_reason)
  );

  return jsonb_build_object('expense', fn_expense_entry_json(v_row));
end;
$$;

revoke all on function rpc_request_void_expense(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function rpc_request_void_expense(uuid, uuid, uuid, text) to service_role;

-- ============================================================================
-- 13. rpc_void_expense
-- ============================================================================
create or replace function rpc_void_expense(
  p_center_id uuid,
  p_actor_id uuid,
  p_expense_id uuid,
  p_reason text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller_role user_role;
  v_caller_active boolean;
  v_center_status text;
  v_center_number int;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_entry_date date;
  v_month date;
  v_row expense_entries%rowtype;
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

  if v_reason is null then
    raise exception '422 reason_required';
  end if;

  perform set_config('clt.audit_actor', coalesce(p_actor_id::text, '')::text, true);
  perform set_config('clt.current_center_id', p_center_id::text, true);

  select entry_date into v_entry_date
  from expense_entries where id = p_expense_id and center_id = p_center_id;
  if v_entry_date is null then
    raise exception '404 expense_not_found';
  end if;

  v_month := date_trunc('month', v_entry_date)::date;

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

  select * into v_row
  from expense_entries
  where id = p_expense_id and center_id = p_center_id
  for update;

  if v_row.status <> 'active' then
    raise exception '409 expense_not_active';
  end if;

  update expense_entries
  set status = 'voided',
      voided_by = p_actor_id,
      voided_at = now(),
      void_reason = v_reason,
      updated_at = now()
  where id = p_expense_id and center_id = p_center_id
  returning * into v_row;

  perform log_audit_event(
    p_center_id, p_actor_id, 'expense.void', 'expense_entries', v_row.id::text,
    jsonb_build_object('status', 'active'),
    jsonb_build_object('status', 'voided', 'void_reason', v_reason)
  );

  return jsonb_build_object('expense', fn_expense_entry_json(v_row));
end;
$$;

revoke all on function rpc_void_expense(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function rpc_void_expense(uuid, uuid, uuid, text) to service_role;

-- ============================================================================
-- 14. rpc_supersede_expense
-- ============================================================================
create or replace function rpc_supersede_expense(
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

  select coalesce((
    select charge_bp from method_rates
    where center_id = p_center_id
      and rate_profile_id = v_rate_profile_id
      and method_id = p_method_id
  ), 0) into v_charge_bp;

  v_charge_poisha := ((p_amount_poisha * v_charge_bp::bigint) + 5000) / 10000;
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

revoke all on function rpc_supersede_expense(uuid, uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) from public, anon, authenticated;
grant execute on function rpc_supersede_expense(uuid, uuid, uuid, uuid, uuid, date, bigint, bigint, uuid, text, text) to service_role;
