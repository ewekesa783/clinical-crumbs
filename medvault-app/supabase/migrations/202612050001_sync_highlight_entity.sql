-- Clinical Crumbs: let account sync carry highlights (and the other personal
-- data types planned next) and cap the size of one synced record.
-- Safe to run more than once. Run in the Supabase SQL editor.

begin;

alter table public.user_sync_records
  drop constraint if exists user_sync_records_entity_type_check;

alter table public.user_sync_records
  add constraint user_sync_records_entity_type_check
  check (entity_type in (
    'note', 'citation', 'bookmark', 'history', 'taxonomy', 'personal_note',
    'highlight', 'reading_history', 'qb_folder', 'qb_session', 'qb_progress',
    'osce_progress', 'osce_bookmark', 'reading_preference'
  ));

create or replace function public.write_sync_record(
  p_entity_type text,
  p_entity_uuid text,
  p_payload jsonb,
  p_device_uuid text,
  p_client_revision bigint,
  p_expected_server_version bigint default null,
  p_is_deleted boolean default false
)
returns setof public.user_sync_records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  v_user_id := auth.uid();

  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_entity_type is null or p_entity_type not in (
    'note', 'citation', 'bookmark', 'history', 'taxonomy', 'personal_note',
    'highlight', 'reading_history', 'qb_folder', 'qb_session', 'qb_progress',
    'osce_progress', 'osce_bookmark', 'reading_preference'
  ) then
    raise exception 'Unsupported entity type';
  end if;

  if p_entity_uuid is null or pg_catalog.btrim(p_entity_uuid) = '' then
    raise exception 'Entity UUID is required';
  end if;

  if p_device_uuid is null or pg_catalog.btrim(p_device_uuid) = '' then
    raise exception 'Device UUID is required';
  end if;

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object';
  end if;

  if pg_catalog.pg_column_size(p_payload) > 262144 then
    raise exception 'Payload is too large';
  end if;

  if p_client_revision is null or p_client_revision < 1 then
    raise exception 'Invalid client revision';
  end if;

  if p_expected_server_version is not null
      and p_expected_server_version < 1 then
    raise exception 'Invalid expected server version';
  end if;

  if p_is_deleted is null then
    raise exception 'Deletion state is required';
  end if;

  if not exists (
    select 1
    from public.user_devices d
    where d.user_id = v_user_id
      and d.device_uuid = p_device_uuid
      and d.revoked_at is null
  ) then
    raise exception 'Device is not registered or has been revoked';
  end if;

  if p_expected_server_version is null then
    return query
      insert into public.user_sync_records (
        user_id, entity_type, entity_uuid, payload,
        device_uuid, client_revision, is_deleted
      )
      values (
        v_user_id, p_entity_type, p_entity_uuid, p_payload,
        p_device_uuid, p_client_revision, p_is_deleted
      )
      returning *;
    return;
  end if;

  return query
    update public.user_sync_records r
    set
      payload = p_payload,
      device_uuid = p_device_uuid,
      client_revision = p_client_revision,
      is_deleted = p_is_deleted
    where r.user_id = v_user_id
      and r.entity_type = p_entity_type
      and r.entity_uuid = p_entity_uuid
      and r.server_version = p_expected_server_version
    returning r.*;
end;
$$;

revoke all
  on function public.write_sync_record(
    text, text, jsonb, text, bigint, bigint, boolean
  )
  from public, anon;

grant execute
  on function public.write_sync_record(
    text, text, jsonb, text, bigint, bigint, boolean
  )
  to authenticated;

commit;
