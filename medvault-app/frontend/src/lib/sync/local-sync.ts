import { PUBLISHED_TAXONOMY_UUIDS } from './published-taxonomy'
import { isHighlightPayload, payloadToHighlight } from './highlight-sync'
import { isHistoryPayload, mergeRemoteHistory } from './reading-history-sync'
import {
  entityIdFor,
  isProgressEntityType,
  isProgressPayload,
  mergeIncomingProgress,
  progressFeatureKey,
  progressStoreName,
} from './progress-sync'
import { deviceIdentityRepository } from './device-identity'
import { databasePromise } from './database'
import {
  SUPPORTED_ENTITY_TYPES,
  type RemoteSyncRecord,
  type SyncEntityType,
} from './remote-sync'

export interface SyncApplyResult {
  applied: number
  unchanged: number
  conflicts: number
  conflictDetails: string[]
  ignored: number
}

export interface PendingSyncRecord {
  entityType: SyncEntityType
  entityUuid: string
  payload: Record<string, unknown>
  deviceUuid: string
  clientRevision: number
  expectedServerVersion: number | null
}

export interface PendingSyncTombstone {
  entityType: SyncEntityType
  entityUuid: string
  deviceUuid: string
  clientRevision: number
  expectedServerVersion: number | null
}

interface LocalSyncRecord {
  key: string
  entityType: SyncEntityType
  entityUuid: string
  payload: Record<string, unknown>
  deviceUuid: string
  clientRevision: number
  serverVersion: number | null
  remoteId: string | null
  isDirty: boolean
  isDeleted: boolean
  lastModifiedLocal: string
  lastSyncedAt: string | null
}

interface LocalSyncTombstone {
  key: string
  entityType: SyncEntityType
  entityUuid: string
  deviceUuid: string
  clientRevision: number
  serverVersion: number | null
  remoteId: string | null
  isDirty: boolean
  isDeleted: true
  lastModifiedLocal: string
  lastSyncedAt: string | null
}

const RECORDS = 'sync_records'
const TOMBSTONES = 'sync_tombstones'

function notifyLocalChange(): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('clinical-crumbs:local-change'))
    }
  } catch {
    /* non-DOM environment */
  }
}

function recordKey(type: string, uuid: string): string {
  return `${type}:${uuid}`
}

function isEntityType(value: string): value is SyncEntityType {
  return (SUPPORTED_ENTITY_TYPES as readonly string[]).includes(value)
}

function isValidPayload(
  value: unknown,
  entityType: SyncEntityType,
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }

  const payload = value as Record<string, unknown>
  if (payload.schemaVersion !== 1 || typeof payload.uuid !== 'string') {
    return false
  }

  if (entityType === 'highlight') return isHighlightPayload(payload)
  if (entityType === 'reading_history') return isHistoryPayload(payload)
  if (isProgressEntityType(entityType)) return isProgressPayload(entityType, payload)

  if (entityType === 'personal_note') {
    return (
      typeof payload.title === 'string' &&
      typeof payload.body === 'string' &&
      typeof payload.createdAt === 'string' &&
      Number.isFinite(Date.parse(payload.createdAt)) &&
      typeof payload.updatedAt === 'string' &&
      Number.isFinite(Date.parse(payload.updatedAt))
    )
  }

  return true
}

function isUserCreatedTaxonomy(payload: Record<string, unknown>): boolean {
  return payload.isUserCreated === true
}

function sortRemoteRecords(records: RemoteSyncRecord[]): RemoteSyncRecord[] {
  return [...records].sort((a, b) => {
    if (a.entityType === 'taxonomy' && b.entityType !== 'taxonomy') return -1
    if (b.entityType === 'taxonomy' && a.entityType !== 'taxonomy') return 1

    if (a.entityType === 'taxonomy' && b.entityType === 'taxonomy') {
      const depthA = Number(a.payload.depth) || 0
      const depthB = Number(b.payload.depth) || 0
      if (depthA !== depthB) return depthA - depthB
    }

    return a.updatedAt.localeCompare(b.updatedAt)
  })
}

/**
 * Browser-side implementation of the Android LocalSyncDataSource contract.
 * IndexedDB is the local source of truth for records created or imported
 * through the web client.
 */
export class IndexedDbLocalSyncDataSource {
  async saveLocalRecord(input: {
    entityType: SyncEntityType
    entityUuid: string
    payload: Record<string, unknown>
    deviceUuid: string
  }): Promise<LocalSyncRecord> {
    if (!isValidPayload(input.payload, input.entityType) || input.payload.uuid !== input.entityUuid) {
      throw new Error('Local sync payload must have schemaVersion 1 and a matching UUID.')
    }
    if (!input.deviceUuid.trim() || !input.entityUuid.trim()) {
      throw new Error('Local record and device UUIDs must not be empty.')
    }
    if (
      input.entityType === 'taxonomy' &&
      !isUserCreatedTaxonomy(input.payload)
    ) {
      throw new Error('Published taxonomy nodes are not personal sync records.')
    }

    const database = await databasePromise
    const transaction = database.transaction(
      [RECORDS, TOMBSTONES],
      'readwrite',
    )
    const store = transaction.objectStore(RECORDS)
    const tombstones = transaction.objectStore(TOMBSTONES)
    const key = recordKey(input.entityType, input.entityUuid)
    const current = await store.get(key) as LocalSyncRecord | undefined
    const tombstone = await tombstones.get(key) as LocalSyncTombstone | undefined
    const now = new Date().toISOString()

    if (current?.isDeleted || tombstone) {
      transaction.abort()
      throw new Error(
        'This record has been deleted. Restore it explicitly before editing.',
      )
    }

    const next: LocalSyncRecord = current
      ? {
          ...current,
          payload: structuredClone(input.payload),
          deviceUuid: input.deviceUuid,
          clientRevision: current.clientRevision + 1,
          isDirty: true,
          lastModifiedLocal: now,
        }
      : {
          key,
          entityType: input.entityType,
          entityUuid: input.entityUuid,
          payload: structuredClone(input.payload),
          deviceUuid: input.deviceUuid,
          clientRevision: 1,
          serverVersion: null,
          remoteId: null,
          isDirty: true,
          isDeleted: false,
          lastModifiedLocal: now,
          lastSyncedAt: null,
        }

    await store.put(next)
    await transaction.done
    notifyLocalChange()
    return next
  }

  async saveLocalTaxonomyNode(input: {
    node: Record<string, unknown>
    deviceUuid: string
  }): Promise<Record<string, unknown>> {
    const node = input.node
    const uuid = node.uuid
    const nullableString = (value: unknown) =>
      value === null || typeof value === 'string'
    const nullableInteger = (value: unknown) =>
      value === null || (typeof value === 'number' && Number.isInteger(value))

    if (
      typeof uuid !== 'string' ||
      !uuid.trim() ||
      node.schemaVersion !== 1 ||
      node.isUserCreated !== true ||
      !['subject', 'system', 'topic'].includes(String(node.nodeType)) ||
      typeof node.title !== 'string' ||
      typeof node.slug !== 'string' ||
      typeof node.path !== 'string' ||
      !Number.isInteger(node.depth) ||
      !Number.isInteger(node.sortOrder) ||
      !nullableString(node.parentUuid) ||
      !nullableString(node.shortDescription) ||
      !nullableString(node.iconKey) ||
      !nullableString(node.curriculumPackUuid) ||
      !nullableInteger(node.curriculumPackVersion) ||
      typeof node.createdAt !== 'string' ||
      !node.createdAt.endsWith('Z') ||
      !Number.isFinite(Date.parse(node.createdAt)) ||
      typeof node.updatedAt !== 'string' ||
      !node.updatedAt.endsWith('Z') ||
      !Number.isFinite(Date.parse(node.updatedAt))
    ) {
      throw new Error('Taxonomy node does not match the Flutter sync payload contract.')
    }

    if (!input.deviceUuid.trim()) {
      throw new Error('Device UUID must not be empty.')
    }

    const payload: Record<string, unknown> = {
      schemaVersion: 1,
      uuid,
      parentUuid: node.parentUuid,
      path: node.path,
      depth: node.depth,
      nodeType: node.nodeType,
      title: node.title,
      slug: node.slug,
      shortDescription: node.shortDescription,
      iconKey: node.iconKey,
      sortOrder: node.sortOrder,
      curriculumPackUuid: node.curriculumPackUuid,
      curriculumPackVersion: node.curriculumPackVersion,
      isUserCreated: true,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    }

    const database = await databasePromise
    const transaction = database.transaction(
      [RECORDS, TOMBSTONES, 'taxonomy_nodes'],
      'readwrite',
    )
    const records = transaction.objectStore(RECORDS)
    const tombstones = transaction.objectStore(TOMBSTONES)
    const taxonomy = transaction.objectStore('taxonomy_nodes')
    const key = recordKey('taxonomy', uuid)
    const current = await records.get(key) as LocalSyncRecord | undefined
    const tombstone = await tombstones.get(key) as LocalSyncTombstone | undefined

    if (current?.isDeleted || tombstone) {
      transaction.abort()
      throw new Error(
        'This taxonomy node has been deleted. Restore it explicitly before editing.',
      )
    }

    if (node.parentUuid !== null) {
      const parent = await taxonomy.get(node.parentUuid as string)
      if (!parent && !PUBLISHED_TAXONOMY_UUIDS.has(node.parentUuid as string)) {
        transaction.abort()
        throw new Error('The taxonomy parent does not exist in the local or published curriculum.')
      }
    }

    const existingNode = await taxonomy.get(uuid) as Record<string, unknown> | undefined
    const savedNode = {
      ...payload,
      noteCount: typeof existingNode?.noteCount === 'number'
        ? existingNode.noteCount
        : 0,
    }
    const now = new Date().toISOString()

    const next: LocalSyncRecord = current
      ? {
          ...current,
          payload: structuredClone(payload),
          deviceUuid: input.deviceUuid,
          clientRevision: current.clientRevision + 1,
          isDirty: true,
          lastModifiedLocal: now,
        }
      : {
          key,
          entityType: 'taxonomy',
          entityUuid: uuid,
          payload: structuredClone(payload),
          deviceUuid: input.deviceUuid,
          clientRevision: 1,
          serverVersion: null,
          remoteId: null,
          isDirty: true,
          isDeleted: false,
          lastModifiedLocal: now,
          lastSyncedAt: null,
        }

    await taxonomy.put(savedNode)
    await records.put(next)
    await transaction.done
    notifyLocalChange()
    return savedNode
  }

  async deleteLocalTaxonomyNode(
    entityUuid: string,
    deviceUuid: string,
  ): Promise<void> {
    if (!entityUuid.trim() || !deviceUuid.trim()) {
      throw new Error('Taxonomy and device UUIDs must not be empty.')
    }

    if (PUBLISHED_TAXONOMY_UUIDS.has(entityUuid)) {
      throw new Error('Published taxonomy nodes cannot be deleted as personal records.')
    }

    const database = await databasePromise
    const transaction = database.transaction(
      [RECORDS, TOMBSTONES, 'taxonomy_nodes'],
      'readwrite',
    )
    const records = transaction.objectStore(RECORDS)
    const tombstones = transaction.objectStore(TOMBSTONES)
    const taxonomy = transaction.objectStore('taxonomy_nodes')
    const key = recordKey('taxonomy', entityUuid)
    const current = await records.get(key) as LocalSyncRecord | undefined
    const existing = await tombstones.get(key) as LocalSyncTombstone | undefined
    const node = await taxonomy.get(entityUuid) as Record<string, unknown> | undefined

    if (node && node.isUserCreated !== true) {
      transaction.abort()
      throw new Error('Published taxonomy nodes cannot be deleted.')
    }

    if (!node && !current && !existing) {
      transaction.abort()
      throw new Error('Taxonomy node was not found.')
    }

    if (existing?.isDirty) {
      await taxonomy.delete(entityUuid)
      await transaction.done
      return
    }

    const now = new Date().toISOString()
    const revision = Math.max(
      current?.clientRevision ?? 0,
      existing?.clientRevision ?? 0,
    ) + 1

    await records.delete(key)
    await taxonomy.delete(entityUuid)
    await tombstones.put({
      key,
      entityType: 'taxonomy',
      entityUuid,
      deviceUuid,
      clientRevision: revision,
      serverVersion: existing?.serverVersion ?? current?.serverVersion ?? null,
      remoteId: existing?.remoteId ?? current?.remoteId ?? null,
      isDirty: true,
      isDeleted: true,
      lastModifiedLocal: now,
      lastSyncedAt: existing?.lastSyncedAt ?? current?.lastSyncedAt ?? null,
    } satisfies LocalSyncTombstone)

    await transaction.done
  }

  async markLocalDeleted(
    entityType: SyncEntityType,
    entityUuid: string,
    deviceUuid: string,
  ): Promise<void> {
    const database = await databasePromise
    const transaction = database.transaction(
      [RECORDS, TOMBSTONES],
      'readwrite',
    )
    const records = transaction.objectStore(RECORDS)
    const tombstones = transaction.objectStore(TOMBSTONES)
    const key = recordKey(entityType, entityUuid)
    const current = await records.get(key) as LocalSyncRecord | undefined
    const existing = await tombstones.get(key) as LocalSyncTombstone | undefined

    if (existing?.isDirty) {
      await transaction.done
      return
    }

    const now = new Date().toISOString()
    const revision = Math.max(
      current?.clientRevision ?? 0,
      existing?.clientRevision ?? 0,
    ) + 1

    await records.delete(key)
    await tombstones.put({
      key,
      entityType,
      entityUuid,
      deviceUuid,
      clientRevision: revision,
      serverVersion: existing?.serverVersion ?? current?.serverVersion ?? null,
      remoteId: existing?.remoteId ?? current?.remoteId ?? null,
      isDirty: true,
      isDeleted: true,
      lastModifiedLocal: now,
      lastSyncedAt: existing?.lastSyncedAt ?? current?.lastSyncedAt ?? null,
    } satisfies LocalSyncTombstone)

    await transaction.done
    notifyLocalChange()
  }

  async getPendingRecords(): Promise<PendingSyncRecord[]> {
    const database = await databasePromise
    const records = await database.getAll(RECORDS) as LocalSyncRecord[]

    return records
      .filter((record) =>
        record.isDirty &&
        !record.isDeleted &&
        (record.entityType !== 'taxonomy' ||
          isUserCreatedTaxonomy(record.payload)),
      )
      .sort((a, b) => {
        const entityOrder: Record<SyncEntityType, number> = {
          taxonomy: 0,
          citation: 1,
          note: 2,
          personal_note: 3,
          bookmark: 4,
          history: 5,
          highlight: 6,
          reading_history: 7,
          qb_progress: 8,
          osce_progress: 9,
          osce_bookmark: 10,
          osce_experience: 11,
        }

        const orderDifference =
          entityOrder[a.entityType] - entityOrder[b.entityType]

        if (orderDifference !== 0) return orderDifference

        if (a.entityType === 'taxonomy' && b.entityType === 'taxonomy') {
          const depthDifference =
            (Number(a.payload.depth) || 0) -
            (Number(b.payload.depth) || 0)

          if (depthDifference !== 0) return depthDifference
        }

        return a.entityUuid.localeCompare(b.entityUuid)
      })
      .map((record) => ({
        entityType: record.entityType,
        entityUuid: record.entityUuid,
        payload: record.payload,
        deviceUuid: record.deviceUuid,
        clientRevision: record.clientRevision,
        expectedServerVersion: record.serverVersion,
      }))
  }

  async getPendingTombstones(): Promise<PendingSyncTombstone[]> {
    const database = await databasePromise
    const tombstones = await database.getAll(TOMBSTONES) as LocalSyncTombstone[]

    return tombstones
      .filter((item) => item.isDirty && item.isDeleted && isEntityType(item.entityType))
      .map((item) => ({
        entityType: item.entityType,
        entityUuid: item.entityUuid,
        deviceUuid: item.deviceUuid,
        clientRevision: item.clientRevision,
        expectedServerVersion: item.serverVersion,
      }))
  }

  async applyRemoteRecords(
    remoteRecords: RemoteSyncRecord[],
  ): Promise<SyncApplyResult> {
    const result: SyncApplyResult = {
      applied: 0,
      unchanged: 0,
      conflicts: 0,
      conflictDetails: [],
      ignored: 0,
    }

    // A merged progress record that holds something new is uploaded from this
    // device, so its id has to be known before the transaction opens.
    const ownDeviceUuid = remoteRecords.some((item) => isProgressEntityType(item.entityType))
      ? (await deviceIdentityRepository.getOrCreate()).deviceId
      : ''

    const database = await databasePromise
    const transaction = database.transaction(
      [
        RECORDS,
        TOMBSTONES,
        'taxonomy_nodes',
        'highlights',
        'reading_history',
        'question_bank_progress',
        'osce_progress',
        'osce_bookmarks',
        'library_meta',
      ],
      'readwrite',
    )
    const recordsStore = transaction.objectStore(RECORDS)
    const tombstonesStore = transaction.objectStore(TOMBSTONES)
    const taxonomyStore = transaction.objectStore('taxonomy_nodes')
    const highlightsStore = transaction.objectStore('highlights')
    const historyStore = transaction.objectStore('reading_history')

    const localRecords = new Map<string, LocalSyncRecord>(
      (await recordsStore.getAll() as LocalSyncRecord[]).map((item) => [item.key, item]),
    )
    const localTombstones = new Map<string, LocalSyncTombstone>(
      (await tombstonesStore.getAll() as LocalSyncTombstone[]).map((item) => [item.key, item]),
    )

    for (const remote of sortRemoteRecords(remoteRecords)) {
      if (
        !isEntityType(remote.entityType) ||
        !remote.entityUuid.trim() ||
        remote.serverVersion < 1 ||
        remote.clientRevision < 1
      ) {
        result.ignored++
        continue
      }

      const key = recordKey(remote.entityType, remote.entityUuid)
      const local = localRecords.get(key)
      const recordConflict = (reason: string) => {
        result.conflicts++
        result.conflictDetails.push(
          `${remote.entityType}:${remote.entityUuid} — ${reason}`,
        )
      }
      const tombstone = localTombstones.get(key)

      if (remote.isDeleted) {
        if (remote.entityType === 'taxonomy' && local &&
            !isUserCreatedTaxonomy(local.payload)) {
          result.ignored++
          continue
        }

        if (local?.isDirty) {
          // Re-created here (never uploaded from this device) after it was
          // deleted elsewhere: keep the new copy and replace the deletion.
          if (local.serverVersion === null) {
            const adopted: LocalSyncRecord = {
              ...local,
              serverVersion: remote.serverVersion,
              remoteId: remote.id,
            }
            await recordsStore.put(adopted)
            localRecords.set(key, adopted)
            result.unchanged++
            continue
          }
          recordConflict('local record has unsynced changes')
          continue
        }

        if (local && (local.serverVersion ?? 0) >= remote.serverVersion) {
          result.unchanged++
          continue
        }

        if (tombstone?.isDirty) {
          recordConflict('local deletion has not been synced')
          continue
        }

        if (tombstone && (tombstone.serverVersion ?? 0) >= remote.serverVersion) {
          result.unchanged++
          continue
        }

        if (local) {
          await recordsStore.delete(key)
          localRecords.delete(key)
        }

        const nextTombstone: LocalSyncTombstone = {
          key,
          entityType: remote.entityType,
          entityUuid: remote.entityUuid,
          deviceUuid: remote.deviceUuid,
          clientRevision: remote.clientRevision,
          serverVersion: remote.serverVersion,
          remoteId: remote.id,
          isDirty: false,
          isDeleted: true,
          lastModifiedLocal: remote.updatedAt,
          lastSyncedAt: new Date().toISOString(),
        }

        await tombstonesStore.put(nextTombstone)
        localTombstones.set(key, nextTombstone)

        if (remote.entityType === 'taxonomy') {
          if (!PUBLISHED_TAXONOMY_UUIDS.has(remote.entityUuid)) {
            await taxonomyStore.delete(remote.entityUuid)
          }
        }

        if (remote.entityType === 'highlight') {
          await highlightsStore.delete(remote.entityUuid)
        }

        if (remote.entityType === 'reading_history') {
          await historyStore.delete(remote.entityUuid)
        }

        if (remote.entityType === 'osce_bookmark') {
          const bookmarkStore = transaction.objectStore('osce_bookmarks')
          for (const bookmarkKey of (await bookmarkStore.getAllKeys()) as string[]) {
            if (entityIdFor(bookmarkKey) === remote.entityUuid) {
              await bookmarkStore.delete(bookmarkKey)
            }
          }
        }

        result.applied++
        continue
      }

      if (!isValidPayload(remote.payload, remote.entityType) ||
          remote.payload.uuid !== remote.entityUuid) {
        result.ignored++
        continue
      }

      if (remote.entityType === 'taxonomy') {
        if (!isUserCreatedTaxonomy(remote.payload)) {
          result.ignored++
          continue
        }

        const parentUuid = remote.payload.parentUuid
        if (parentUuid !== null && parentUuid !== undefined) {
          const parentKey = recordKey('taxonomy', String(parentUuid))
          if (
            !localRecords.has(parentKey) &&
            !PUBLISHED_TAXONOMY_UUIDS.has(String(parentUuid))
          ) {
            recordConflict(`taxonomy parent ${String(parentUuid)} is not present locally or in the published curriculum`)
            continue
          }
        }
      }

      if (tombstone) {
        if (tombstone.isDirty) {
          if (tombstone.serverVersion === remote.serverVersion) {
            result.unchanged++
          } else {
            recordConflict('remote live record conflicts with a pending local deletion')
          }
          continue
        }

        if ((tombstone.serverVersion ?? 0) >= remote.serverVersion) {
          result.unchanged++
          continue
        }

        await tombstonesStore.delete(key)
        localTombstones.delete(key)
      }

      // Study progress is merged with what this device already has, so work
      // done on two devices is combined instead of one copy replacing the other.
      if (isProgressEntityType(remote.entityType)) {
        if (local && (local.serverVersion ?? 0) >= remote.serverVersion) {
          result.unchanged++
          continue
        }

        const featureStore = transaction.objectStore(progressStoreName(remote.entityType))
        const existingValue = await featureStore.get(
          progressFeatureKey(remote.entityType, remote.payload),
        )
        const merged = mergeIncomingProgress(
          remote.entityType,
          remote.payload,
          existingValue,
        )
        if (merged.write) await featureStore.put(merged.write)

        const progressRecord: LocalSyncRecord = {
          key,
          entityType: remote.entityType,
          entityUuid: remote.entityUuid,
          payload: merged.payload,
          deviceUuid: merged.needsUpload ? ownDeviceUuid : remote.deviceUuid,
          clientRevision: merged.needsUpload
            ? Math.max(local?.clientRevision ?? 0, remote.clientRevision) + 1
            : remote.clientRevision,
          serverVersion: remote.serverVersion,
          remoteId: remote.id,
          isDirty: merged.needsUpload,
          isDeleted: false,
          lastModifiedLocal: merged.needsUpload
            ? new Date().toISOString()
            : remote.updatedAt,
          lastSyncedAt: new Date().toISOString(),
        }
        await recordsStore.put(progressRecord)
        localRecords.set(key, progressRecord)

        if (merged.write) result.applied++
        else result.unchanged++
        continue
      }

      if (local) {
        if (local.isDirty) {
          // We already know this version (or a newer one): nothing to merge.
          if (
            local.serverVersion !== null &&
            local.serverVersion >= remote.serverVersion
          ) {
            result.unchanged++
            continue
          }

          // A record that was never uploaded from here, or a highlight edited
          // on two devices: the newer edit wins instead of sticking as a
          // permanent conflict.
          const neverUploaded = local.serverVersion === null
          // Highlights and reading history: the most recent edit wins.
          const isHighlight =
            remote.entityType === 'highlight' ||
            remote.entityType === 'reading_history'
          const stampField =
            remote.entityType === 'reading_history' ? 'lastOpenedAt' : 'updatedAt'

          if (!neverUploaded && !isHighlight) {
            recordConflict('remote version differs from an unsynced local record')
            continue
          }

          const localIsNewer = isHighlight
            ? (Number(local.payload[stampField]) || 0) >=
              (Number(remote.payload[stampField]) || 0)
            : true

          if (localIsNewer) {
            const adopted: LocalSyncRecord = {
              ...local,
              serverVersion: remote.serverVersion,
              remoteId: remote.id,
            }
            await recordsStore.put(adopted)
            localRecords.set(key, adopted)
            result.unchanged++
            continue
          }
          // The remote highlight is newer: fall through and take it.
        }

        if ((local.serverVersion ?? 0) >= remote.serverVersion) {
          result.unchanged++
          continue
        }
      }

      if (remote.entityType === 'note') {
        const duplicate = [...localRecords.values()].some((item) =>
          item.entityType === 'note' &&
          item.entityUuid !== remote.entityUuid &&
          item.payload.topicUuid === remote.payload.topicUuid &&
          item.payload.mode === remote.payload.mode,
        )
        if (duplicate) {
          recordConflict('another local note already uses this topic and mode')
          continue
        }
      }

      if (remote.entityType === 'history') {
        const duplicate = [...localRecords.values()].some((item) =>
          item.entityType === 'history' &&
          item.entityUuid !== remote.entityUuid &&
          item.payload.noteUuid === remote.payload.noteUuid,
        )
        if (duplicate) {
          recordConflict('another local history entry already exists for this note')
          continue
        }
      }

      const next: LocalSyncRecord = {
        key,
        entityType: remote.entityType,
        entityUuid: remote.entityUuid,
        payload: structuredClone(remote.payload),
        deviceUuid: remote.deviceUuid,
        clientRevision: remote.clientRevision,
        serverVersion: remote.serverVersion,
        remoteId: remote.id,
        isDirty: false,
        isDeleted: false,
        lastModifiedLocal: remote.updatedAt,
        lastSyncedAt: new Date().toISOString(),
      }

      await recordsStore.put(next)

      if (remote.entityType === 'taxonomy') {
        await taxonomyStore.put(structuredClone(remote.payload))
      }

      if (remote.entityType === 'highlight') {
        await highlightsStore.put(payloadToHighlight(remote.payload))
      }

      if (remote.entityType === 'reading_history') {
        const existingEntry = await historyStore.get(remote.entityUuid)
        const merged = mergeRemoteHistory(remote.payload, existingEntry)
        if (merged) await historyStore.put(merged)
      }

      localRecords.set(key, next)
      result.applied++
    }

    await transaction.done

    // Bridge: notify feature stores so they can re-read their own persisted data
    if (result.applied > 0 && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('clinical-crumbs:sync-applied', {
          detail: { applied: result.applied },
        }))
      } catch { /* non-DOM environment */ }
    }

    return result
  }

  async getLocalRecords(entityType?: SyncEntityType): Promise<Array<{
    entityType: SyncEntityType
    entityUuid: string
    payload: Record<string, unknown>
  }>> {
    const database = await databasePromise
    const transaction = database.transaction(RECORDS, 'readonly')
    const store = transaction.objectStore(RECORDS)
    const records = await store.getAll() as LocalSyncRecord[]
    await transaction.done

    return records
      .filter((record) => !record.isDeleted && (!entityType || record.entityType === entityType))
      .map((record) => ({
        entityType: record.entityType,
        entityUuid: record.entityUuid,
        payload: structuredClone(record.payload),
      }))
  }

  async acknowledgeRecordUpload(input: {
    entityType: string
    entityUuid: string
    uploadedRevision: number
    remoteId: string
    serverVersion: number
  }): Promise<boolean> {
    if (!isEntityType(input.entityType)) {
      throw new Error(`Unsupported sync entity type: ${input.entityType}`)
    }

    const database = await databasePromise
    const transaction = database.transaction(RECORDS, 'readwrite')
    const store = transaction.objectStore(RECORDS)
    const key = recordKey(input.entityType, input.entityUuid)
    const current = await store.get(key) as LocalSyncRecord | undefined

    if (
      !current ||
      current.isDeleted ||
      current.clientRevision < input.uploadedRevision ||
      (current.entityType === 'taxonomy' &&
        !isUserCreatedTaxonomy(current.payload))
    ) {
      await transaction.done
      return false
    }

    const next: LocalSyncRecord = {
      ...current,
      remoteId: input.remoteId,
      serverVersion: input.serverVersion,
      lastSyncedAt: new Date().toISOString(),
      isDirty: current.clientRevision === input.uploadedRevision
        ? false
        : true,
    }

    await store.put(next)
    await transaction.done
    return true
  }

  async acknowledgeTombstoneUpload(input: {
    entityType: string
    entityUuid: string
    uploadedRevision: number
  }): Promise<boolean> {
    if (!isEntityType(input.entityType)) {
      throw new Error(`Unsupported sync entity type: ${input.entityType}`)
    }

    const database = await databasePromise
    const transaction = database.transaction(TOMBSTONES, 'readwrite')
    const store = transaction.objectStore(TOMBSTONES)
    const key = recordKey(input.entityType, input.entityUuid)
    const current = await store.get(key) as LocalSyncTombstone | undefined

    if (
      !current ||
      !current.isDeleted ||
      current.clientRevision !== input.uploadedRevision
    ) {
      await transaction.done
      return false
    }

    await store.put({
      ...current,
      isDirty: false,
      lastSyncedAt: new Date().toISOString(),
    } satisfies LocalSyncTombstone)

    await transaction.done
    return true
  }
}

export async function clearLocalSyncTombstone(
  entityType: SyncEntityType,
  entityUuid: string,
): Promise<void> {
  const database = await databasePromise
  const transaction = database.transaction([RECORDS, TOMBSTONES], 'readwrite')
  const key = recordKey(entityType, entityUuid)
  await transaction.objectStore(RECORDS).delete(key)
  await transaction.objectStore(TOMBSTONES).delete(key)
  await transaction.done
}

export const localSync = new IndexedDbLocalSyncDataSource()
