-- Migration 20261217000022_expenses_commission_and_fiscal.sql
-- Plan 026 Step 1 (CLT-T-128): Student-fees Phase 3 schema — expense heads and
-- immutable expense entries, BRAC Kumon commission as a monthly payable kind,
-- fiscal_year_mode setting, and the per-center expense number counter.
--
-- Brings the public schema from 28 to 30 tables and the center-write-guarded
-- tenant tables from 18 to 20. Seeding runs BEFORE each center-write trigger is
-- attached so archived centers backfill cleanly without tripping 403 center_archived.

-- 1. Additive settings and counter extensions.
alter table app_settings
  add column fiscal_year_mode text not null default 'calendar'
    check (fiscal_year_mode in ('calendar', 'bd_fiscal'));

alter table center_counters
  add column next_expense_number bigint not null default 1
    check (next_expense_number > 0);

-- 2. Payables: allow kind = 'commission' (CLT-D-053 Q11).
alter table payables drop constraint if exists payables_kind_check;
alter table payables drop constraint if exists chk_payable_method_consistency;

alter table payables
  add constraint payables_kind_check check (kind in ('vat', 'method_charge', 'commission')),
  add constraint chk_payable_method_consistency check (
    (kind in ('vat', 'commission') and method_id is null)
    or (kind = 'method_charge' and method_id is not null)
  );

create unique index uq_active_commission_payable
  on payables (center_id, kind)
  where kind = 'commission' and active = true;

create or replace function fn_seed_commission_payable(p_center_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into payables (center_id, name, code, kind, method_id, due_day, remind_days_before, active)
  values (p_center_id, 'BRAC Kumon Commission', 'commission_payable', 'commission', null, 15, 3, true)
  on conflict (center_id, code) do nothing;
end;
$$;

revoke all on function fn_seed_commission_payable(uuid) from public, anon, authenticated;
grant execute on function fn_seed_commission_payable(uuid) to service_role;

-- Backfill every existing center. `payables` already carries the center-write
-- guard, so it is suspended for this backfill: archived centers must receive the
-- canonical commission payable without raising 403 center_archived.
alter table payables disable trigger trg_payables_center_writable;
do $$
declare
  v_center uuid;
begin
  for v_center in select id from centers loop
    perform fn_seed_commission_payable(v_center);
  end loop;
end $$;
alter table payables enable trigger trg_payables_center_writable;

create or replace function fn_centers_seed_commission_payable()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fn_seed_commission_payable(NEW.id);
  return NEW;
end;
$$;

revoke all on function fn_centers_seed_commission_payable() from public, anon, authenticated;
grant execute on function fn_centers_seed_commission_payable() to service_role;

drop trigger if exists trg_centers_seed_commission_payable on centers;
create trigger trg_centers_seed_commission_payable
after insert on centers
for each row execute function fn_centers_seed_commission_payable();

-- 3. Table 29: expense_heads.
create table expense_heads (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  code text not null check (length(btrim(code)) between 1 and 32),
  name text not null check (length(btrim(name)) between 1 and 120),
  sort_order int not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, code)
);

create unique index uq_expense_heads_center_lower_name
  on expense_heads (center_id, lower(btrim(name)));

create or replace function fn_seed_expense_heads(p_center_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into expense_heads (center_id, code, name, sort_order)
  values
    (p_center_id, 'rent', 'Rent', 10),
    (p_center_id, 'electricity', 'Electricity Bill', 20),
    (p_center_id, 'wasa', 'WASA Bill', 30),
    (p_center_id, 'misc', 'Misc', 90)
  on conflict (center_id, code) do nothing;
end;
$$;

revoke all on function fn_seed_expense_heads(uuid) from public, anon, authenticated;
grant execute on function fn_seed_expense_heads(uuid) to service_role;

-- Backfill every existing center BEFORE the center-write trigger is attached.
do $$
declare
  v_center uuid;
begin
  for v_center in select id from centers loop
    perform fn_seed_expense_heads(v_center);
  end loop;
end $$;

create or replace function fn_centers_seed_expense_heads()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fn_seed_expense_heads(NEW.id);
  return NEW;
end;
$$;

revoke all on function fn_centers_seed_expense_heads() from public, anon, authenticated;
grant execute on function fn_centers_seed_expense_heads() to service_role;

drop trigger if exists trg_centers_seed_expense_heads on centers;
create trigger trg_centers_seed_expense_heads
after insert on centers
for each row execute function fn_centers_seed_expense_heads();

-- 4. Table 30: expense_entries (append-only operating expense ledger).
create table expense_entries (
  id uuid primary key,
  center_id uuid not null references centers(id),
  expense_number bigint not null check (expense_number > 0),
  expense_head_id uuid not null,
  entry_date date not null,
  amount_poisha bigint not null check (amount_poisha > 0),
  vat_poisha bigint not null default 0 check (vat_poisha >= 0 and vat_poisha <= amount_poisha),
  method_id uuid not null,
  rate_profile_id uuid not null,
  charge_bp int not null default 0 check (charge_bp between 0 and 10000),
  charge_poisha bigint not null check (charge_poisha >= 0),
  total_outflow_poisha bigint not null check (total_outflow_poisha = amount_poisha + charge_poisha),
  remark text not null check (length(btrim(remark)) > 0),
  txn_ref text,
  status entry_status not null default 'active',
  void_requested_by uuid references profiles(id),
  void_requested_at timestamptz,
  void_request_reason text,
  voided_by uuid references profiles(id),
  voided_at timestamptz,
  void_reason text,
  supersedes_id uuid,
  superseded_at timestamptz,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, expense_number),
  constraint fk_expense_entries_head foreign key (center_id, expense_head_id)
    references expense_heads (center_id, id),
  constraint fk_expense_entries_method foreign key (center_id, method_id)
    references payment_methods (center_id, id),
  constraint fk_expense_entries_rate_profile foreign key (center_id, rate_profile_id)
    references rate_profiles (center_id, id),
  -- Creator profile. Center-scoped creators must belong to this expense's
  -- center; the platform seat (center_id NULL) is the only creator without one
  -- (trg_expense_entries_creator_center), mirroring the entries rule.
  constraint fk_expense_entries_creator foreign key (created_by)
    references profiles (id),
  constraint fk_expense_entries_supersedes foreign key (center_id, supersedes_id)
    references expense_entries (center_id, id),
  constraint chk_expense_charge_math check (
    charge_poisha = ((amount_poisha * charge_bp::bigint) + 5000) / 10000
  ),
  constraint chk_expense_void_request_reason check (
    void_requested_by is null
    or (void_request_reason is not null and length(btrim(void_request_reason)) > 0)
  ),
  constraint chk_expense_void_fields check (
    status <> 'voided'
    or (voided_by is not null and voided_at is not null
      and void_reason is not null and length(btrim(void_reason)) > 0)
  ),
  constraint chk_expense_superseded_fields check (
    status <> 'superseded' or superseded_at is not null
  )
);

create unique index uq_active_superseding_expense
  on expense_entries (center_id, supersedes_id)
  where status = 'active';

create index idx_expense_entries_date on expense_entries (center_id, entry_date);
create index idx_expense_entries_head on expense_entries (center_id, expense_head_id);
create index idx_expense_entries_method on expense_entries (center_id, method_id);
create index idx_expense_entries_created_by_date
  on expense_entries (center_id, created_by, entry_date);

create or replace function fn_expense_entries_creator_center_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_creator_center uuid;
begin
  select center_id into v_creator_center from profiles where id = new.created_by;
  if not found then
    raise exception '422 expense_creator_not_found';
  end if;

  if v_creator_center is not null and v_creator_center <> new.center_id then
    raise exception '409 expense_creator_center_mismatch';
  end if;

  return new;
end;
$$;

revoke all on function fn_expense_entries_creator_center_guard() from public, anon, authenticated;

drop trigger if exists trg_expense_entries_creator_center on expense_entries;
create trigger trg_expense_entries_creator_center
  before insert or update of created_by, center_id on expense_entries
  for each row execute function fn_expense_entries_creator_center_guard();

-- Immutability: DELETE is always refused. UPDATE cannot change financial or
-- identity columns and is only legal on active rows (active -> voided|superseded
-- or void-request updates).
create or replace function fn_expense_entries_immutable()
returns trigger language plpgsql as $$
begin
  if TG_OP = 'DELETE' then
    raise exception '403 expense_entries_are_immutable';
  end if;

  if TG_OP = 'UPDATE' then
    if OLD.status in ('voided', 'superseded') and NEW.status = 'active' then
      raise exception '403 cannot_reactivate_voided_or_superseded_expense';
    end if;

    if OLD.id != NEW.id
       or OLD.center_id != NEW.center_id
       or OLD.expense_number != NEW.expense_number
       or OLD.expense_head_id != NEW.expense_head_id
       or OLD.entry_date != NEW.entry_date
       or OLD.amount_poisha != NEW.amount_poisha
       or OLD.vat_poisha != NEW.vat_poisha
       or OLD.method_id != NEW.method_id
       or OLD.rate_profile_id != NEW.rate_profile_id
       or OLD.charge_bp != NEW.charge_bp
       or OLD.charge_poisha != NEW.charge_poisha
       or OLD.total_outflow_poisha != NEW.total_outflow_poisha
       or OLD.remark != NEW.remark
       or coalesce(OLD.txn_ref, '') != coalesce(NEW.txn_ref, '')
       or OLD.created_by != NEW.created_by
       or OLD.created_at != NEW.created_at
       or coalesce(OLD.supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid)
          != coalesce(NEW.supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid) then
      raise exception '403 expense_entries_are_immutable';
    end if;

    if OLD.status <> 'active' then
      raise exception '403 expense_entries_are_immutable';
    end if;

    if NEW.status = 'active' and (
      NEW.voided_by is not null
      or NEW.voided_at is not null
      or NEW.void_reason is not null
      or NEW.superseded_at is not null
    ) then
      raise exception '403 expense_entries_are_immutable';
    end if;
  end if;

  return NEW;
end;
$$;

revoke all on function fn_expense_entries_immutable() from public, anon, authenticated;

drop trigger if exists trg_expense_entries_immutability on expense_entries;
create trigger trg_expense_entries_immutability
before update or delete on expense_entries
for each row execute function fn_expense_entries_immutable();

-- 5. Security parity (RLS, grants, center-write guards).
alter table expense_heads enable row level security;
alter table expense_entries enable row level security;
alter table expense_heads force row level security;
alter table expense_entries force row level security;

revoke all on expense_heads, expense_entries from public, anon, authenticated;
grant select on expense_heads, expense_entries to authenticated;
grant all on expense_heads, expense_entries to service_role;

create policy "expense_heads_select_policy" on expense_heads for select to authenticated
using (
  center_id = coalesce(
    nullif(current_setting('clt.current_center_id', true), '')::uuid,
    (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
  )
  or (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
);

create policy "expense_entries_select_policy" on expense_entries for select to authenticated
using (
  center_id = coalesce(
    nullif(current_setting('clt.current_center_id', true), '')::uuid,
    (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
  )
  or (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
);

create trigger trg_expense_heads_center_writable
before insert or update on expense_heads
for each row execute function fn_center_write_guard();

create trigger trg_expense_entries_center_writable
before insert or update on expense_entries
for each row execute function fn_center_write_guard();

comment on table expense_heads is
  'Admin-editable per-center expense categories with four starter heads (plan 026).';
comment on table expense_entries is
  'Append-only per-center operating expense ledger with method charges and void/supersede lifecycle (plan 026).';
comment on column app_settings.fiscal_year_mode is
  'Reporting year mode: calendar (Jan-Dec) or bd_fiscal (Jul-Jun) (plan 026, CLT-D-053 Q9).';
comment on column center_counters.next_expense_number is
  'Next sequential per-center expense number, allocated under advisory lock class 1007 (plan 026).';
