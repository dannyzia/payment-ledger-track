-- Migration 20261218000024_franchisor_role_and_grants.sql
-- Plan 027 Step 1 (CLT-T-136): franchisor enum role, per-center grants and the
-- append-only franchisor access log. This migration is standalone because
-- PostgreSQL forbids using a new enum value in the transaction that adds it;
-- the RPCs that reference the role live in migration 25.
--
-- Brings the public schema from 30 to 32 tables. Both tables are platform
-- governance tables, so they are deliberately NOT added to the center-write
-- guard trigger list.

alter type user_role add value 'franchisor';

-- Table 31: franchisor_grants (one active opt-in grant per account and center).
create table franchisor_grants (
  id uuid primary key default gen_random_uuid(),
  franchisor_profile_id uuid not null references profiles(id),
  center_id uuid not null references centers(id),
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz null
);

create unique index uq_active_franchisor_grant
  on franchisor_grants (franchisor_profile_id, center_id)
  where revoked_at is null;

create index idx_franchisor_grants_center on franchisor_grants (center_id);

-- Table 32: franchisor_access_log (append-only, one row per center touched per call).
create table franchisor_access_log (
  id uuid primary key default gen_random_uuid(),
  franchisor_profile_id uuid not null,
  center_id uuid not null references centers(id),
  report text not null,
  filters jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

create index idx_franchisor_access_log_center_at
  on franchisor_access_log (center_id, at desc);
create index idx_franchisor_access_log_profile_at
  on franchisor_access_log (franchisor_profile_id, at desc);

-- Append-only trigger: UPDATE and DELETE are refused like expense_entries.
create or replace function fn_franchisor_access_log_append_only()
returns trigger language plpgsql as $$
begin
  raise exception '403 franchisor_access_log_is_append_only';
end;
$$;

revoke all on function fn_franchisor_access_log_append_only() from public, anon, authenticated;

drop trigger if exists trg_franchisor_access_log_append_only on franchisor_access_log;
create trigger trg_franchisor_access_log_append_only
before update or delete on franchisor_access_log
for each row execute function fn_franchisor_access_log_append_only();

-- Security parity: RLS enabled and forced, SELECT-only visibility matrix.
alter table franchisor_grants enable row level security;
alter table franchisor_access_log enable row level security;
alter table franchisor_grants force row level security;
alter table franchisor_access_log force row level security;

revoke all on franchisor_grants, franchisor_access_log from public, anon, authenticated;
grant select on franchisor_grants, franchisor_access_log to authenticated;
grant all on franchisor_grants, franchisor_access_log to service_role;

create policy "franchisor_grants_select_policy" on franchisor_grants for select to authenticated
using (
  (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
  or (
    center_id = coalesce(
      nullif(current_setting('clt.current_center_id', true), '')::uuid,
      (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
    )
    and (auth.jwt() -> 'app_metadata' ->> 'role') in ('owner', 'admin')
  )
  or (
    franchisor_profile_id = auth.uid()
    and (auth.jwt() -> 'app_metadata' ->> 'role') = 'franchisor'
  )
);

create policy "franchisor_access_log_select_policy" on franchisor_access_log for select to authenticated
using (
  (auth.jwt() -> 'app_metadata' ->> 'role') = 'super_admin'
  or (
    center_id = coalesce(
      nullif(current_setting('clt.current_center_id', true), '')::uuid,
      (auth.jwt() -> 'app_metadata' ->> 'center_id')::uuid
    )
    and (auth.jwt() -> 'app_metadata' ->> 'role') in ('owner', 'admin')
  )
  or (
    franchisor_profile_id = auth.uid()
    and (auth.jwt() -> 'app_metadata' ->> 'role') = 'franchisor'
  )
);

comment on table franchisor_grants is
  'Per-center opt-in franchisor grants. One active grant per account and center; writes only through RPCs (plan 027).';
comment on table franchisor_access_log is
  'Append-only log of franchisor view/export access, one row per center touched per call (plan 027).';
