import { supabase } from '../supabase'

export const SUPPORTED_ENTITY_TYPES = [
  'note',
  'citation',
  'bookmark',
  'history',
  'taxonomy',
  'personal_note',
  'highlight',
  'reading_history',
  'qb_progress',
  'osce_progress',
  'osce_bookmark',
  'osce_experience',
] as const

export type SyncEntityType = (typeof SUPPORTED_ENTITY_TYPES)[number]

export interface RemoteSyncRecord {
  id: string
  userId: string
  entityType: SyncEntityType
  entityUuid: string
  payload: Record<string, unknown>
  deviceUuid: string
  clientRevision: number
  serverVersion: number
  isDeleted: boolean
  createdAt: string
  updatedAt: string
}

export interface RemoteSyncWrite {
  entityType: SyncEntityType
  entityUuid: string
  payload: Record<string, unknown>
  deviceUuid: string
  clientRevision: number
  expectedServerVersion: number | null
  isDeleted: boolean
}

function getClient() {
  if (!supabase) {
    throw new Error('Online account services are not configured.')
  }

  return supabase
}

function parseRecord(value: unknown): RemoteSyncRecord {
  if (!value || typeof value !== 'object') {
    throw new Error('Supabase returned an invalid sync record.')
  }

  const row = value as Record<string, unknown>

  if (
    typeof row.id !== 'string' ||
    typeof row.user_id !== 'string' ||
    typeof row.entity_type !== 'string' ||
    !SUPPORTED_ENTITY_TYPES.includes(row.entity_type as SyncEntityType) ||
    typeof row.entity_uuid !== 'string' ||
    !row.payload ||
    typeof row.payload !== 'object' ||
    Array.isArray(row.payload) ||
    typeof row.device_uuid !== 'string' ||
    typeof row.client_revision !== 'number' ||
    typeof row.server_version !== 'number' ||
    typeof row.is_deleted !== 'boolean' ||
    typeof row.created_at !== 'string' ||
    typeof row.updated_at !== 'string'
  ) {
    throw new Error('Supabase returned a malformed sync record.')
  }

  return {
    id: row.id,
    userId: row.user_id,
    entityType: row.entity_type as SyncEntityType,
    entityUuid: row.entity_uuid,
    payload: row.payload as Record<string, unknown>,
    deviceUuid: row.device_uuid,
    clientRevision: row.client_revision,
    serverVersion: row.server_version,
    isDeleted: row.is_deleted,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SupabaseSyncRemoteDataSource {
  async fetchRecordsPage(
    offset = 0,
    pageSize = 200,
    since: string | null = null,
  ): Promise<RemoteSyncRecord[]> {
    if (!Number.isInteger(offset) || offset < 0) {
      throw new RangeError('Sync offset must be a non-negative integer.')
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
      throw new RangeError('Sync page size must be between 1 and 1000.')
    }

    const { data, error } = await getClient()
      .from('user_sync_records')
      .select(
        'id,user_id,entity_type,entity_uuid,payload,device_uuid,client_revision,server_version,is_deleted,created_at,updated_at',
      )
      .gte('updated_at', since ?? '1970-01-01T00:00:00.000Z')
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1)

    if (error) throw error

    return (data ?? []).map(parseRecord)
  }

  async fetchRecord(
    entityType: SyncEntityType,
    entityUuid: string,
  ): Promise<RemoteSyncRecord | null> {
    const { data, error } = await getClient()
      .from('user_sync_records')
      .select(
        'id,user_id,entity_type,entity_uuid,payload,device_uuid,client_revision,server_version,is_deleted,created_at,updated_at',
      )
      .eq('entity_type', entityType)
      .eq('entity_uuid', entityUuid)
      .maybeSingle()

    if (error) throw error
    return data ? parseRecord(data) : null
  }

  async writeRecord(
    record: RemoteSyncWrite,
  ): Promise<RemoteSyncRecord | null> {
    if (!record.entityUuid.trim()) {
      throw new Error('Sync entity UUID must not be empty.')
    }
    if (!record.deviceUuid.trim()) {
      throw new Error('Sync device UUID must not be empty.')
    }
    if (
      !Number.isInteger(record.clientRevision) ||
      record.clientRevision < 1
    ) {
      throw new Error('Sync client revision must be a positive integer.')
    }
    if (
      record.expectedServerVersion !== null &&
      (!Number.isInteger(record.expectedServerVersion) ||
        record.expectedServerVersion < 1)
    ) {
      throw new Error('Expected server version must be null or positive.')
    }

    const { data, error } = await getClient().rpc('write_sync_record', {
      p_entity_type: record.entityType,
      p_entity_uuid: record.entityUuid,
      p_payload: record.payload,
      p_device_uuid: record.deviceUuid,
      p_client_revision: record.clientRevision,
      p_expected_server_version: record.expectedServerVersion,
      p_is_deleted: record.isDeleted,
    })

    if (error) throw error
    if (data == null) return null

    const response = Array.isArray(data) ? data[0] : data
    if (response == null) return null

    return parseRecord(response)
  }
}

export const syncRemote = new SupabaseSyncRemoteDataSource()
