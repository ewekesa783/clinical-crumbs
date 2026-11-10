-- Clinical Crumbs: initial account sync schema
-- Isar remains the offline-first source of truth.
-- Personal records are synchronized through authenticated RPC functions.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- Registered installations
-- ------------------------------------------------------------

create table public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_uuid text not null,
  device_name text,
  platform text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint user_devices_account_device_unique
    unique (user_id, device_uuid)
);

create index user_devices_user_id_idx
  on public.user_devices(user_id);

alter table public.user_devices enable row level security;

create policy "Users can view their own devices"
  on public.user_devices
  for select to authenticated
  using (auth.uid() = user_id);

revoke insert, update, delete
  on public.user_devices from public, anon, authenticated;

grant select on public.user_devices to authenticated;

-- Device registration is controlled by the authenticated account.
create or replace function public.register_user_device(
  p_device_uuid text,
  p_device_name text default null,
  p_platform text default null
)
returns setof public.user_devices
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

  if p_device_uuid is null or pg_catalog.btrim(p_device_uuid) = '' then
    raise exception 'Device UUID is required';
  end if;

  return query
    insert into public.user_devices as existing (
      user_id, device_uuid, device_name, platform
    )
    values (
      v_user_id, p_device_uuid, p_device_name, p_platform
    )
    on conflict (user_id, device_uuid)
    do update set
      device_name = excluded.device_name,
      platform = excluded.platform,
      last_seen_at = pg_catalog.now()
    where existing.revoked_at is null
    returning *;

  if not found then
    raise exception 'Device has been revoked and cannot be re-registered';
  end if;
end;
$$;

revoke all on function public.register_user_device(text, text, text)
  from public, anon;

grant execute on function public.register_user_device(text, text, text)
  to authenticated;

-- ------------------------------------------------------------
-- Account-owned personal records
-- ------------------------------------------------------------

create table public.user_sync_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  entity_type text not null,
  entity_uuid text not null,
  payload jsonb not null default '{}'::jsonb,
  device_uuid text not null,
  client_revision bigint not null default 1,
  server_version bigint not null default 1,
  is_deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint user_sync_records_entity_type_check
    check (entity_type in (
      'note', 'citation', 'bookmark', 'history', 'taxonomy'
    )),
  constraint user_sync_records_revision_check
    check (client_revision > 0 and server_version > 0),
  constraint user_sync_records_account_entity_unique
    unique (user_id, entity_type, entity_uuid),
  constraint user_sync_records_payload_object_check
    check (jsonb_typeof(payload) = 'object')
);

create index user_sync_records_user_updated_idx
  on public.user_sync_records(user_id, updated_at);

create index user_sync_records_user_type_idx
  on public.user_sync_records(user_id, entity_type);

alter table public.user_sync_records enable row level security;

create policy "Users can read their own sync records"
  on public.user_sync_records
  for select to authenticated
  using (auth.uid() = user_id);

revoke insert, update, delete
  on public.user_sync_records from public, anon, authenticated;

grant select on public.user_sync_records to authenticated;

-- Server controls update timestamps and versions.
create or replace function public.handle_sync_record_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  new.server_version = old.server_version + 1;
  return new;
end;
$$;

create trigger user_sync_records_update_trigger
before update on public.user_sync_records
for each row
execute function public.handle_sync_record_update();

-- All personal-record writes go through this function.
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
    'note', 'citation', 'bookmark', 'history', 'taxonomy'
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

  -- New record.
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

  -- Update only when the expected server version still matches.
  -- An empty result means the record is missing or has changed remotely.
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
