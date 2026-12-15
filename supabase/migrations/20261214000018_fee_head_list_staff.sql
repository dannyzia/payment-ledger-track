-- 20261214000018_fee_head_list_staff.sql
-- Plan 024 §8.4: `GET /api/v1/admin/fee-heads` is open to staff, because a staff member
-- needs the list to record a fee payment. Renaming and deactivating a head stay with the
-- admin and owner, so the write gate is unchanged.
--
-- This supersedes only the role split in `admin_manage_fee_head`; the behaviour of every
-- action is identical to `20261214000016_students_fee_head_rpcs.sql`.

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
  if v_role is null or v_active is not true or v_role not in ('staff', 'admin', 'owner') then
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

  -- Every other action changes the head, and only an admin or an owner may do that.
  if v_role not in ('admin', 'owner') then
    raise exception '403 unauthorized';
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

  perform set_config('clt.audit_actor', p_actor_id::text, true);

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
