-- Migration 000014: published app release (Phase 0 of the student-fees plan)
--
-- The Android APK is installed by hand, so a centre on an old build gets no update
-- unless the app tells it. One platform row publishes the newest APK and the oldest
-- build this app still supports (super-admin requirement SA-CFG-04).
--
-- Versions are text "MAJOR.MINOR.PATCH" and compare numerically per part, never as
-- strings ("1.0.10" is newer than "1.0.9"). The client compares its own build version
-- (apps/web/src/lib/app-version.ts) with this row; GET /api/v1/app/version publishes it.

create table app_releases (
  platform text primary key check (platform in ('android')),
  latest_version text not null check (latest_version ~ '^[0-9]{1,3}(\.[0-9]{1,3}){2}$'),
  minimum_version text not null check (minimum_version ~ '^[0-9]{1,3}(\.[0-9]{1,3}){2}$'),
  download_url text not null check (download_url ~ '^/[A-Za-z0-9._/-]*$'),
  notes text,
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles,
  -- Both sides have three parts, so integer-array comparison is the version order.
  constraint chk_app_releases_min_not_above_latest check (
    string_to_array(minimum_version, '.')::int[] <= string_to_array(latest_version, '.')::int[]
  )
);

-- Platform row, not tenant data: only the service role reads or writes it.
alter table app_releases enable row level security;
alter table app_releases force row level security;
revoke all on app_releases from anon, authenticated;

-- Seeded with the release that ships with this migration. Raise latest_version when a
-- newer APK is built and copied into apps/web/static/downloads/.
insert into app_releases (platform, latest_version, minimum_version, download_url, notes)
values (
  'android',
  '1.0.2',
  '1.0.0',
  '/downloads/dp-ledger-track.apk',
  'Seeded with the update notice. Update this row when a new APK ships.'
);

-- Publishing a release. Super admin only, platform-scoped, audited (Hard Rule 5).
create or replace function admin_set_app_release(
  p_platform text,
  p_latest_version text,
  p_minimum_version text,
  p_download_url text,
  p_notes text,
  p_actor_id uuid
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role user_role;
  v_center_id uuid;
  v_active boolean;
  v_before jsonb;
begin
  select role, center_id, active into v_role, v_center_id, v_active
  from profiles where id = p_actor_id;

  if v_role is null or v_active is not true or v_role <> 'super_admin' or v_center_id is not null then
    raise exception '403 unauthorized';
  end if;

  if p_platform <> 'android' then
    raise exception '400 unsupported_platform';
  end if;
  if p_latest_version !~ '^[0-9]{1,3}(\.[0-9]{1,3}){2}$'
     or p_minimum_version !~ '^[0-9]{1,3}(\.[0-9]{1,3}){2}$' then
    raise exception '422 invalid_version';
  end if;
  if p_download_url !~ '^/[A-Za-z0-9._/-]*$' then
    raise exception '422 invalid_download_url';
  end if;
  if string_to_array(p_minimum_version, '.')::int[] > string_to_array(p_latest_version, '.')::int[] then
    raise exception '422 minimum_above_latest';
  end if;

  select to_jsonb(r) into v_before from app_releases r where platform = p_platform;

  insert into app_releases (
    platform, latest_version, minimum_version, download_url, notes, updated_at, updated_by
  ) values (
    p_platform, p_latest_version, p_minimum_version, p_download_url, p_notes, now(), p_actor_id
  )
  on conflict (platform) do update set
    latest_version = excluded.latest_version,
    minimum_version = excluded.minimum_version,
    download_url = excluded.download_url,
    notes = excluded.notes,
    updated_at = now(),
    updated_by = excluded.updated_by;

  perform log_audit_event(
    null, p_actor_id, 'app_release.update', 'app_releases', p_platform,
    v_before,
    jsonb_build_object(
      'latest_version', p_latest_version,
      'minimum_version', p_minimum_version,
      'download_url', p_download_url,
      'notes', p_notes
    )
  );
end;
$$;

revoke all on function admin_set_app_release(text, text, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function admin_set_app_release(text, text, text, text, text, uuid)
  to service_role;

comment on function admin_set_app_release(text, text, text, text, text, uuid) is
  'Publishes the newest and oldest supported APK version (SA-CFG-04). Super admin only; audited as app_release.update.';
