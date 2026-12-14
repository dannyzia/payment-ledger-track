-- Migration 20261214000015_students_fee_heads.sql
-- Student-fees Phase 1 (plan 024, CLT-T-105): fee heads, students, roll counters,
-- per-head fee rates inside the rate profile, and the fee shape of an entry.
--
-- Nothing here changes the calculation formula, the money type or the entry
-- lifecycle. A fee payment stays an ordinary entry; these four tables and the
-- four new entry columns are what make it a school-fee entry.

-- 0. Center ID (franchise code): four letters and one digit, set once.
alter table centers add column franchise_code text;

create unique index uq_centers_franchise_code
  on centers (franchise_code) where franchise_code is not null;

alter table centers add constraint chk_centers_franchise_code
  check (franchise_code is null or franchise_code ~ '^[A-Z]{4}[0-9]$');

-- `code` and `center_number` were already immutable; the center ID joins them.
create or replace function fn_centers_prevent_code_mutation()
returns trigger language plpgsql as $$
begin
  if NEW.code <> OLD.code then
    raise exception '409 centers_code_immutable';
  end if;
  if NEW.center_number <> OLD.center_number then
    raise exception '409 centers_center_number_immutable';
  end if;
  -- A center ID may be filled in once. After that it never changes, because
  -- every student ID already printed carries it.
  if OLD.franchise_code is not null
     and coalesce(NEW.franchise_code, '') <> OLD.franchise_code then
    raise exception '409 centers_franchise_code_immutable';
  end if;
  return NEW;
end;
$$;

-- 1. Fee heads. Five per center, created with the center, name editable only.
create table fee_heads (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  code text not null,
  name text not null,
  kind text not null check (kind in ('admission', 'tuition', 'half')),
  subjects int check (subjects in (1, 2)),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, code)
);

-- 2. Students. The row is never deleted; a student is withdrawn instead.
create table students (
  id uuid primary key,
  center_id uuid not null references centers(id),
  roll_no text,
  name text not null,
  guardian_name text not null,
  guardian_phone_1 text not null,
  guardian_phone_2 text,
  guardian_whatsapp text,
  guardian_email text,
  guardian_address text,
  photo_path text,
  tuition_fee_head_id uuid,
  enrolled_on date not null,
  status text not null default 'active' check (status in ('active', 'inactive', 'withdrawn')),
  withdrawn_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, roll_no),
  constraint fk_students_head foreign key (center_id, tuition_fee_head_id)
    references fee_heads (center_id, id),
  constraint chk_students_withdrawn check (
    (status = 'withdrawn' and withdrawn_at is not null)
    or (status <> 'withdrawn' and withdrawn_at is null)
  )
);

create index idx_students_name on students (center_id, name);
create index idx_students_guardian_phone on students (center_id, guardian_phone_1);

-- 3. Roll counters. One row per center per day; the counter resets each day.
create table roll_counters (
  center_id uuid not null references centers(id),
  day date not null,
  next_seq int not null default 1 check (next_seq between 1 and 1000),
  primary key (center_id, day)
);

-- 4. Per-head rate inside a rate profile version.
create table fee_head_rates (
  center_id uuid not null references centers(id),
  rate_profile_id uuid not null,
  fee_head_id uuid not null,
  amount_poisha bigint not null check (amount_poisha >= 0),
  vat_mode text not null default 'manual'
    check (vat_mode in ('manual', 'percent_of_gross', 'percent_inclusive')),
  vat_bp int not null default 0 check (vat_bp between 0 and 10000),
  vat_poisha bigint not null default 0 check (vat_poisha >= 0),
  commission_bp int not null default 0 check (commission_bp between 0 and 10000),
  primary key (rate_profile_id, fee_head_id),
  constraint fk_fee_head_rates_profile foreign key (center_id, rate_profile_id)
    references rate_profiles (center_id, id) on delete cascade,
  constraint fk_fee_head_rates_head foreign key (center_id, fee_head_id)
    references fee_heads (center_id, id) on delete restrict,
  constraint chk_fee_head_rates_deductions check (vat_bp + commission_bp <= 10000)
);

-- 5. Entry fee shape. A fee entry names a student and a head; a free-text
-- entry names neither. Mixed rows are refused, so no existing row can break.
alter table entries
  add column student_id uuid,
  add column fee_head_id uuid,
  add column period_month date,
  add column fee_amount_override_reason text;

alter table entries
  add constraint fk_entries_student foreign key (center_id, student_id)
    references students (center_id, id),
  add constraint fk_entries_fee_head foreign key (center_id, fee_head_id)
    references fee_heads (center_id, id),
  add constraint chk_entries_period_month check (
    period_month is null or date_trunc('month', period_month)::date = period_month
  ),
  add constraint chk_entries_fee_shape check (
    (student_id is null and fee_head_id is null and period_month is null
      and fee_amount_override_reason is null)
    or (student_id is not null and fee_head_id is not null)
  );

create index idx_entries_student on entries (center_id, student_id)
  where student_id is not null;
create index idx_entries_fee_month on entries (center_id, fee_head_id, period_month)
  where fee_head_id is not null;

-- 6. Immutability: the fee identity of an entry is insert-only, like the rest.
create or replace function fn_entries_immutability()
returns trigger language plpgsql as $$
begin
  if TG_OP = 'DELETE' then
    raise exception '403 entries_are_immutable';
  end if;

  if TG_OP = 'UPDATE' then
    if OLD.status in ('voided', 'superseded') and NEW.status = 'active' then
      raise exception '403 cannot_reactivate_voided_or_superseded_entry';
    end if;

    if OLD.id != NEW.id
       or OLD.center_id != NEW.center_id
       or OLD.entry_date != NEW.entry_date
       or OLD.customer_name != NEW.customer_name
       or coalesce(OLD.txn_ref, '') != coalesce(NEW.txn_ref, '')
       or OLD.gross_poisha != NEW.gross_poisha
       or OLD.vat_poisha != NEW.vat_poisha
       or OLD.commission_poisha != NEW.commission_poisha
       or OLD.charge_poisha != NEW.charge_poisha
       or OLD.business_charge_poisha != NEW.business_charge_poisha
       or OLD.customer_charge_poisha != NEW.customer_charge_poisha
       or OLD.net_poisha != NEW.net_poisha
       or OLD.method_id != NEW.method_id
       or OLD.rate_profile_id != NEW.rate_profile_id
       or OLD.created_by != NEW.created_by
       or OLD.entry_number != NEW.entry_number
       or OLD.snapshot != NEW.snapshot
       or coalesce(OLD.vat_input_poisha, -1) != coalesce(NEW.vat_input_poisha, -1)
       or coalesce(OLD.vat_override_poisha, -1) != coalesce(NEW.vat_override_poisha, -1)
       or coalesce(OLD.vat_override_reason, '') != coalesce(NEW.vat_override_reason, '')
       or coalesce(OLD.commission_override_poisha, -1) != coalesce(NEW.commission_override_poisha, -1)
       or coalesce(OLD.commission_override_reason, '') != coalesce(NEW.commission_override_reason, '')
       or coalesce(OLD.sub_qty, 1) != coalesce(NEW.sub_qty, 1)
       or coalesce(OLD.sub_description, '') != coalesce(NEW.sub_description, '')
       or coalesce(OLD.supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid) != coalesce(NEW.supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid)
       or coalesce(OLD.original_entry_date, '1970-01-01'::date) != coalesce(NEW.original_entry_date, '1970-01-01'::date)
       or coalesce(OLD.device_id, '') != coalesce(NEW.device_id, '')
       or OLD.client_created_at != NEW.client_created_at
       -- Plan 024 §8.1: the fee identity is insert-only.
       or coalesce(OLD.student_id, '00000000-0000-0000-0000-000000000000'::uuid) != coalesce(NEW.student_id, '00000000-0000-0000-0000-000000000000'::uuid)
       or coalesce(OLD.fee_head_id, '00000000-0000-0000-0000-000000000000'::uuid) != coalesce(NEW.fee_head_id, '00000000-0000-0000-0000-000000000000'::uuid)
       or coalesce(OLD.period_month, '1970-01-01'::date) != coalesce(NEW.period_month, '1970-01-01'::date)
       or coalesce(OLD.fee_amount_override_reason, '') != coalesce(NEW.fee_amount_override_reason, '') then
      raise exception '403 financial_and_identity_fields_are_immutable';
    end if;
  end if;
  return NEW;
end;
$$;

-- 7. Audit rows for the two record tables. fee_head_rates follows its profile.
create or replace function fn_students_fee_heads_audit()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_action text;
  v_target text;
begin
  if TG_TABLE_NAME = 'students' then
    v_target := 'student';
  else
    v_target := 'fee_head';
  end if;

  if TG_OP = 'INSERT' then
    v_action := v_target || '.create';
  elsif TG_OP = 'UPDATE' and TG_TABLE_NAME = 'students'
          and to_jsonb(NEW)->>'status' = 'withdrawn'
          and coalesce(to_jsonb(OLD)->>'status', '') <> 'withdrawn' then
    v_action := 'student.withdraw';
  else
    v_action := v_target || '.update';
  end if;

  perform log_audit_event(
    NEW.center_id,
    coalesce(
      nullif(current_setting('clt.audit_actor', true), '')::uuid,
      -- fee_heads has no created_by column, so read the row as JSON.
      nullif(to_jsonb(NEW)->>'created_by', '')::uuid
    ),
    v_action,
    TG_TABLE_NAME,
    NEW.id::text,
    case when TG_OP = 'UPDATE' then to_jsonb(OLD) else null end,
    to_jsonb(NEW)
  );
  return NEW;
end;
$$;

create trigger trg_students_audit
after insert or update on students
for each row execute function fn_students_fee_heads_audit();

create trigger trg_fee_heads_audit
after insert or update on fee_heads
for each row execute function fn_students_fee_heads_audit();

-- 8. Row level security: the four tables are server-only, like center_counters.
alter table fee_heads enable row level security;
alter table students enable row level security;
alter table roll_counters enable row level security;
alter table fee_head_rates enable row level security;

alter table fee_heads force row level security;
alter table students force row level security;
alter table roll_counters force row level security;
alter table fee_head_rates force row level security;

revoke all on fee_heads, students, roll_counters, fee_head_rates from anon, authenticated;

comment on table students is
  'A student of one center. Never deleted: status = withdrawn instead (plan 024).';
comment on table roll_counters is
  'Per-center per-day roll counter. Resets each day, maximum 999 (plan 024 §8.2).';
comment on table fee_head_rates is
  'Per-head fee amount, VAT and commission inside a rate profile version (plan 024 §8.3).';
comment on column centers.franchise_code is
  'Center ID: four letters and one digit (BANS2). Set once by the super admin, never changed.';
