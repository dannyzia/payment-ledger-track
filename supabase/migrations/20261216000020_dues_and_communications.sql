-- Migration 20261216000020_dues_and_communications.sql
-- Plan 025 Step 1 (CLT-T-119): Student-fees Phase 2 schema — monthly dues,
-- message templates, append-only communication log, and per-centre due schedule
-- settings. Every paid state stays derived from entries via trigger.

-- 1. Per-centre due schedule settings (additive, defaults match CLT-D-051).
alter table app_settings
  add column fee_upcoming_notice_day int not null default 20
    check (fee_upcoming_notice_day between 1 and 28),
  add column fee_last_payment_day int not null default 10
    check (fee_last_payment_day between 1 and 28);

-- 2. Table 26: fee_dues.
create table fee_dues (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  student_id uuid not null,
  fee_head_id uuid not null,
  period_month date not null
    check (date_trunc('month', period_month)::date = period_month),
  amount_poisha bigint not null check (amount_poisha >= 0),
  due_date date not null,
  last_payment_date date not null,
  upcoming_from date not null,
  is_one_time_half_month boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'paid', 'waived')),
  paid_entry_id uuid,
  paid_at timestamptz,
  waived_by uuid references profiles(id),
  waive_reason text,
  waived_at timestamptz,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, student_id, period_month),
  -- Test-teardown only: app routes never delete students (withdrawn via status); direct DELETE is revoked/RLS-blocked
  -- and communication_log FKs still block deletion whenever communication rows exist.
  constraint fk_fee_dues_student foreign key (center_id, student_id)
    references students (center_id, id) on delete cascade,
  constraint fk_fee_dues_head foreign key (center_id, fee_head_id)
    references fee_heads (center_id, id),
  -- Purge/teardown of a single entry must not delete the due row or fail on the
  -- append-only communication_log reference. The BEFORE DELETE trigger reopens
  -- the due before this FK is checked; normal deletes stay blocked by immutability.
  constraint fk_fee_dues_entry foreign key (center_id, paid_entry_id)
    references entries (center_id, id),
  constraint chk_fee_dues_dates check (upcoming_from < due_date and due_date <= last_payment_date),
  constraint chk_fee_dues_paid_consistency check (
    (status = 'paid' and paid_entry_id is not null and paid_at is not null)
    or (status <> 'paid' and paid_entry_id is null)
  ),
  constraint chk_fee_dues_waive_consistency check (
    (status = 'waived' and waived_by is not null and waived_at is not null
      and waive_reason is not null and length(trim(waive_reason)) >= 5)
    or (status <> 'waived')
  )
);

create index idx_fee_dues_period_status on fee_dues (center_id, period_month, status);
create index idx_fee_dues_student_period on fee_dues (center_id, student_id, period_month);
create index idx_fee_dues_paid_entry on fee_dues (center_id, paid_entry_id)
  where paid_entry_id is not null;

-- 3. Table 27: message_templates.
create table message_templates (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  channel text not null check (channel in ('sms', 'email', 'whatsapp')),
  language text not null check (language in ('en', 'bn')),
  subject text,
  body text not null check (length(trim(body)) >= 1),
  updated_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, channel, language),
  check (
    (channel = 'email' and subject is not null and length(trim(subject)) >= 1)
    or (channel <> 'email')
  )
);

-- 4. Table 28: communication_log (append-only).
create table communication_log (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  student_id uuid not null,
  due_id uuid,
  channel text not null check (channel in ('call', 'sms', 'email', 'whatsapp')),
  language text check (language in ('en', 'bn')),
  recipient text not null,
  sent_by uuid not null references profiles(id),
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint fk_communication_log_student foreign key (center_id, student_id)
    references students (center_id, id),
  constraint fk_communication_log_due foreign key (center_id, due_id)
    references fee_dues (center_id, id)
);

create index idx_communication_log_student on communication_log (center_id, student_id, sent_at desc);
create index idx_communication_log_due on communication_log (center_id, due_id, sent_at desc);

-- 5. Default EN/BN templates. Seeded for every existing centre BEFORE the
-- centre-writable trigger is attached, so archived/suspended centres backfill
-- cleanly (Plan 025 §4.2). New centres get the same defaults via AFTER INSERT.
create or replace function fn_seed_message_templates(p_center_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into message_templates (center_id, channel, language, subject, body)
  values
    (p_center_id, 'sms', 'en', null,
     'Dear {guardian}, {student} ({roll_no}) fee for {month} is {amount} BDT. Due {due_date}, last date {last_date}. - {center}'),
    (p_center_id, 'sms', 'bn', null,
     'প্রিয় {guardian}, {student} ({roll_no}) এর {month} মাসের ফি {amount} টাকা। শেষ তারিখ {last_date}। - {center}'),
    (p_center_id, 'email', 'en', 'Fee notice for {student} - {month}',
     'Dear {guardian}, the fee for {student} (roll {roll_no}) for {month} is {amount} BDT. Due date {due_date}, last date {last_date}. - {center}'),
    (p_center_id, 'email', 'bn', '{student} এর ফি নোটিশ - {month}',
     'প্রিয় {guardian}, {student} ({roll_no}) এর {month} মাসের ফি {amount} টাকা। শেষ তারিখ {last_date}। - {center}'),
    (p_center_id, 'whatsapp', 'en', null,
     'Dear {guardian}, {student} ({roll_no}) fee for {month} is {amount} BDT. Due {due_date}, last date {last_date}. - {center}'),
    (p_center_id, 'whatsapp', 'bn', null,
     'প্রিয় {guardian}, {student} ({roll_no}) এর {month} মাসের ফি {amount} টাকা। শেষ তারিখ {last_date}। - {center}')
  on conflict (center_id, channel, language) do nothing;
end;
$$;

revoke all on function fn_seed_message_templates(uuid) from public, anon, authenticated;
grant execute on function fn_seed_message_templates(uuid) to service_role;

do $$
declare
  v_center uuid;
begin
  for v_center in select id from centers loop
    perform fn_seed_message_templates(v_center);
  end loop;
end $$;

create or replace function fn_centers_seed_message_templates()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fn_seed_message_templates(NEW.id);
  return NEW;
end;
$$;

revoke all on function fn_centers_seed_message_templates() from public, anon, authenticated;
grant execute on function fn_centers_seed_message_templates() to service_role;

create trigger trg_centers_seed_message_templates
after insert on centers
for each row execute function fn_centers_seed_message_templates();

-- 6. communication_log immutability.
create or replace function fn_communication_log_immutable()
returns trigger language plpgsql as $$
begin
  raise exception '403 communication_log_immutable';
end;
$$;

revoke all on function fn_communication_log_immutable() from public, anon, authenticated;

create trigger trg_communication_log_immutable
before update or delete on communication_log
for each row execute function fn_communication_log_immutable();

-- 7. Entries <-> fee_dues synchronization (Plan 025 §4.3).
-- Only active tuition/half entries with a period month touch fee_dues.
-- Free-text and admission entries are ignored.
create or replace function fn_entries_sync_fee_due()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_period date;
  v_kind text;
  v_center_number int;
  v_due fee_dues%rowtype;
  v_replacement uuid;
  v_other_active boolean;
  v_upcoming_day int := 20;
  v_last_day int := 10;
  v_id uuid;
begin
  if NEW.student_id is null or NEW.fee_head_id is null or NEW.period_month is null then
    return NEW;
  end if;

  select kind into v_kind
  from fee_heads
  where id = NEW.fee_head_id and center_id = NEW.center_id;

  if v_kind is null or v_kind not in ('tuition', 'half') then
    return NEW;
  end if;

  v_period := date_trunc('month', NEW.period_month)::date;

  -- Share the class 1006 lock with rpc_generate_monthly_dues so a payment and a
  -- generation run for the same centre and month serialize instead of colliding.
  select center_number into v_center_number from centers where id = NEW.center_id;
  perform pg_advisory_xact_lock(
    (1006 << 16) | (coalesce(v_center_number, 0) & 65535),
    extract(year from v_period)::int * 12 + extract(month from v_period)::int
  );

  if TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and NEW.status = 'active') then
    if NEW.status <> 'active' then
      return NEW;
    end if;

    select * into v_due
    from fee_dues
    where center_id = NEW.center_id and student_id = NEW.student_id and period_month = v_period
    for update;

    if v_due.id is not null then
      if v_due.status <> 'waived' then
        update fee_dues
        set status = 'paid', paid_entry_id = NEW.id, paid_at = now(), updated_at = now()
        where id = v_due.id;
      end if;
    else
      select fee_upcoming_notice_day, fee_last_payment_day
      into v_upcoming_day, v_last_day
      from app_settings where center_id = NEW.center_id;
      v_upcoming_day := coalesce(v_upcoming_day, 20);
      v_last_day := coalesce(v_last_day, 10);

      insert into fee_dues (
        center_id, student_id, fee_head_id, period_month, amount_poisha,
        due_date, last_payment_date, upcoming_from, is_one_time_half_month,
        status, paid_entry_id, paid_at, created_by
      ) values (
        NEW.center_id, NEW.student_id, NEW.fee_head_id, v_period, NEW.gross_poisha,
        v_period,
        make_date(extract(year from v_period)::int, extract(month from v_period)::int, v_last_day),
        make_date(
          extract(year from (v_period - interval '1 month'))::int,
          extract(month from (v_period - interval '1 month'))::int,
          v_upcoming_day
        ),
        (v_kind = 'half'),
        'paid', NEW.id, now(), NEW.created_by
      )
      on conflict (center_id, student_id, period_month) do update set
        status = case when fee_dues.status = 'waived' then fee_dues.status else 'paid' end,
        paid_entry_id = case when fee_dues.status = 'waived' then fee_dues.paid_entry_id else excluded.paid_entry_id end,
        paid_at = case when fee_dues.status = 'waived' then fee_dues.paid_at else excluded.paid_at end,
        updated_at = now();
    end if;
    return NEW;
  end if;

  -- UPDATE transitions from active to voided / superseded.
  if TG_OP = 'UPDATE' and OLD.status = 'active' and NEW.status = 'voided' then
    select exists (
      select 1
      from entries e
      join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
      where e.center_id = NEW.center_id
        and e.student_id = NEW.student_id
        and e.id <> NEW.id
        and e.status = 'active'
        and e.period_month is not null
        and date_trunc('month', e.period_month)::date = v_period
        and fh.kind in ('tuition', 'half')
    ) into v_other_active;

    if not v_other_active then
      update fee_dues
      set status = 'pending', paid_entry_id = null, paid_at = null, updated_at = now()
      where center_id = NEW.center_id
        and student_id = NEW.student_id
        and period_month = v_period
        and paid_entry_id = OLD.id
        and status = 'paid';
    end if;
    return NEW;
  end if;

  if TG_OP = 'UPDATE' and OLD.status = 'active' and NEW.status = 'superseded' then
    select id into v_replacement
    from entries
    where center_id = NEW.center_id
      and supersedes_id = OLD.id
      and status = 'active'
    order by server_seq desc
    limit 1;

    if v_replacement is not null then
      update fee_dues
      set paid_entry_id = v_replacement, paid_at = now(), updated_at = now()
      where center_id = NEW.center_id
        and student_id = NEW.student_id
        and period_month = v_period
        and paid_entry_id = OLD.id;
    else
      select exists (
        select 1
        from entries e
        join fee_heads fh on fh.id = e.fee_head_id and fh.center_id = e.center_id
        where e.center_id = NEW.center_id
          and e.student_id = NEW.student_id
          and e.id <> NEW.id
          and e.status = 'active'
          and e.period_month is not null
          and date_trunc('month', e.period_month)::date = v_period
          and fh.kind in ('tuition', 'half')
      ) into v_other_active;
      if not v_other_active then
        update fee_dues
        set status = 'pending', paid_entry_id = null, paid_at = null, updated_at = now()
        where center_id = NEW.center_id
          and student_id = NEW.student_id
          and period_month = v_period
          and paid_entry_id = OLD.id
          and status = 'paid';
      end if;
    end if;
    return NEW;
  end if;

  return NEW;
end;
$$;

revoke all on function fn_entries_sync_fee_due() from public, anon, authenticated;
grant execute on function fn_entries_sync_fee_due() to service_role;

drop trigger if exists trg_entries_sync_fee_due on entries;
create trigger trg_entries_sync_fee_due
after insert or update of status on entries
for each row execute function fn_entries_sync_fee_due();

-- 7a. Reopen a paid due before a sanctioned entry purge deletes its entry.
-- `trg_entries_immutability` sorts before this trigger and still blocks normal
-- DELETE statements; `maintenance_purge_entries` disables only that trigger, so
-- this BEFORE DELETE trigger clears fee_dues.paid_entry_id before the FK check.
create or replace function fn_entries_reopen_fee_due_on_delete()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_center_number int;
  v_period date;
begin
  select center_number into v_center_number from centers where id = OLD.center_id;
  v_period := date_trunc('month', coalesce(OLD.period_month, OLD.entry_date))::date;
  perform pg_advisory_xact_lock(
    (1006 << 16) | (coalesce(v_center_number, 0) & 65535),
    extract(year from v_period)::int * 12 + extract(month from v_period)::int
  );

  update fee_dues
  set status = case when status = 'waived' then 'waived' else 'pending' end,
      paid_entry_id = null,
      paid_at = null,
      updated_at = now()
  where center_id = OLD.center_id
    and paid_entry_id = OLD.id;

  return OLD;
end;
$$;

revoke all on function fn_entries_reopen_fee_due_on_delete() from public, anon, authenticated;
grant execute on function fn_entries_reopen_fee_due_on_delete() to service_role;

drop trigger if exists trg_entries_reopen_fee_due_on_delete on entries;
create trigger trg_entries_reopen_fee_due_on_delete
before delete on entries
for each row execute function fn_entries_reopen_fee_due_on_delete();

-- 8. Security parity on all three new tables (Plan 025 §4.1):
-- RLS enabled + forced, write grants revoked, centre-scoped SELECT for
-- authenticated, centre write guard attached last (after template backfill).
alter table fee_dues enable row level security;
alter table message_templates enable row level security;
alter table communication_log enable row level security;

alter table fee_dues force row level security;
alter table message_templates force row level security;
alter table communication_log force row level security;

revoke insert, update, delete on fee_dues, message_templates, communication_log from anon, authenticated;
revoke all on fee_dues, message_templates, communication_log from anon;
grant select on fee_dues, message_templates, communication_log to authenticated;

create policy "fee_dues_select_policy" on fee_dues for select to authenticated
using (
  center_id = coalesce(
    nullif(current_setting('clt.current_center_id', true), '')::uuid,
    (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
  )
  or (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
);

create policy "message_templates_select_policy" on message_templates for select to authenticated
using (
  center_id = coalesce(
    nullif(current_setting('clt.current_center_id', true), '')::uuid,
    (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
  )
  or (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
);

create policy "communication_log_select_policy" on communication_log for select to authenticated
using (
  center_id = coalesce(
    nullif(current_setting('clt.current_center_id', true), '')::uuid,
    (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
  )
  or (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
);

create trigger trg_fee_dues_center_writable
before insert or update on fee_dues
for each row execute function fn_center_write_guard();

create trigger trg_message_templates_center_writable
before insert or update on message_templates
for each row execute function fn_center_write_guard();

create trigger trg_communication_log_center_writable
before insert or update on communication_log
for each row execute function fn_center_write_guard();

comment on table fee_dues is
  'Monthly and one-time half-month student fee dues; paid state derived from entries (plan 025).';
comment on table message_templates is
  'Per-centre editable EN/BN parent message templates for sms, email and whatsapp (plan 025).';
comment on table communication_log is
  'Append-only log of parent communication attempts (plan 025).';
