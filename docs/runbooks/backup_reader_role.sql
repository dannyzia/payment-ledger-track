-- Dedicated read-only role for the off-Supabase pg_dump.
--
-- Run once per Supabase project, by someone with the database password
-- (Supabase Dashboard -> Project Settings -> Database -> Connection string, or
-- `supabase db` locally). It is NOT part of supabase/migrations: it creates a
-- login role and a credential, which migrations must not own.
--
-- DO NOT paste a password into this file or into git. Pass it as a psql
-- variable, which keeps it out of the SQL text:
--
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -v backup_password='<generated-32+-char-secret>' \
--     -f docs/runbooks/backup_reader_role.sql
--
-- Then point the nightly workflow's DIRECT_DATABASE_URL secret at one of the
-- two port-5432 forms, and delete the variable from your shell history:
--
--   direct  postgresql://clt_backup_reader:<password>@db.<ref>.supabase.co:5432/postgres?sslmode=require
--   pooler  postgresql://clt_backup_reader.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
--
-- Use the Session pooler form when the direct host is IPv6-only: GitHub's runners
-- have no IPv6 route, and the export stops with `database_host_ipv6_only` and
-- names the pooler as the remedy. Two URL rules the export enforces:
--   * port 5432 only. The Transaction pooler (6543) multiplexes connections and
--     cannot carry pg_dump; it is refused by name.
--   * on a pooler host the username is the database user PLUS a dot and the
--     project ref: `clt_backup_reader.<ref>`, not `clt_backup_reader`. The export
--     refuses a pooler URL whose user has no dot.
--
-- Why this role: the dump currently runs as `postgres`, the database superuser.
-- That credential can drop tables, read every secret and alter the cluster. If it
-- leaks from CI, the whole project is gone. `pg_read_all_data` is exactly the
-- privilege a dump needs and nothing more.
--
-- Why BYPASSRLS is required, and why it does not make the role dangerous:
-- every tenant table has RLS enabled and FORCED, and its policies read
-- `auth.uid()`. `pg_read_all_data` grants SELECT but does not bypass RLS, so a
-- plain member sees ZERO rows, and `pg_dump` sets `row_security = off` before
-- copying data — which fails outright with
--   ERROR: query would be affected by row-level security policy for table "entries"
-- Verified against the production project on 2026-12-02. Without BYPASSRLS the
-- archive cannot be taken at all. WITH it the role still cannot write anything:
-- `default_transaction_read_only = on` refuses CREATE/INSERT/UPDATE/DELETE, and
-- the role has no CREATEDB/CREATEROLE/SUPERUSER/REPLICATION.

\set ON_ERROR_STOP on

do $$
begin
  if not exists (select from pg_roles where rolname = 'clt_backup_reader') then
    execute format('create role clt_backup_reader login password %L', :'backup_password');
  else
    execute format('alter role clt_backup_reader login password %L', :'backup_password');
  end if;
end
$$;

-- Everything a pg_dump of `public` and `auth` reads, and nothing it writes.
-- Introduced in PostgreSQL 14; Supabase runs 15+.
alter role clt_backup_reader set default_transaction_read_only = on;
grant pg_read_all_data to clt_backup_reader;

-- Connection only, no CREATEDB / CREATEROLE / SUPERUSER / REPLICATION.
alter role clt_backup_reader nosuperuser nocreatedb nocreaterole noreplication bypassrls;

-- Assert the result instead of trusting it.
do $$
declare
  bad text;
begin
  select string_agg(name, ', ') into bad
  from pg_roles
  where rolname = 'clt_backup_reader'
    and (rolsuper or rolcreatedb or rolcreaterole or rolreplication);
  if bad is not null then
    raise exception '403 role_not_read_only: % still has an elevated attribute', bad;
  end if;

  if not pg_has_role('clt_backup_reader', 'pg_read_all_data', 'member') then
    raise exception '403 role_not_read_only: clt_backup_reader is not a member of pg_read_all_data';
  end if;

  -- The inverse assertion: without BYPASSRLS this role reads zero rows from
  -- every tenant table, so the dump is impossible rather than merely restricted.
  if not (select rolbypassrls from pg_roles where rolname = 'clt_backup_reader') then
    raise exception
      '403 role_cannot_dump: clt_backup_reader lacks BYPASSRLS; tenant tables force RLS, so pg_dump fails with "query would be affected by row-level security policy"';
  end if;
end
$$;

-- Positive check, run separately after the role exists:
--   psql "$DIRECT_DATABASE_URL" -U clt_backup_reader -c 'select count(*) from public.entries;'
--   psql "$DIRECT_DATABASE_URL" -U clt_backup_reader -c 'select count(*) from auth.users;'
-- Through the Session pooler, `-U` takes the dotted form instead:
--   psql "$DIRECT_DATABASE_URL" -U clt_backup_reader.<ref> -c 'select count(*) from public.entries;'
-- Both must succeed. Then prove a write is refused:
--   psql "$DIRECT_DATABASE_URL" -U clt_backup_reader -c 'create table public.should_not_work(id int);'
-- Expected: ERROR: cannot execute CREATE TABLE in a read-only transaction.
