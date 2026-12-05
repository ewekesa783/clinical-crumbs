import { databasePromise } from '../sync/database'

export interface BookmarkEntry {
  resourceUuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
  dateAdded: number
}

export async function addBookmark(resource: {
  uuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
}): Promise<void> {
  const db = await databasePromise

  await db.put('bookmarks', {
    resourceUuid: resource.uuid,
    title: resource.title,
    format: resource.format,
    dateAdded: Date.now(),
  } satisfies BookmarkEntry)

  void bridgeBookmarkWriteToSync(resource.uuid, {
    title: resource.title,
    format: resource.format,
  })
}

export async function removeBookmark(resourceUuid: string): Promise<void> {
  const db = await databasePromise
  await db.delete('bookmarks', resourceUuid)

  void bridgeBookmarkDeleteToSync(resourceUuid)
}

export async function isBookmarked(resourceUuid: string): Promise<boolean> {
  const db = await databasePromise
  return (await db.get('bookmarks', resourceUuid)) !== undefined
}

export async function getBookmarks(): Promise<BookmarkEntry[]> {
  const db = await databasePromise
  const entries = await db.getAll('bookmarks') as BookmarkEntry[]

  return entries.sort((a, b) => b.dateAdded - a.dateAdded)
}

export async function clearAllBookmarks(): Promise<void> {
  const db = await databasePromise
  await db.clear('bookmarks')
}


// ============================================================
// Sync bridge: bidirectional bookmark <-> sync_records
// ============================================================
async function bridgeBookmarkWriteToSync(
  resourceUuid: string,
  payload: { title: string; format: 'pdf' | 'htmlLesson' },
): Promise<void> {
  try {
    const { localSync, clearLocalSyncTombstone } = await import('../sync/local-sync')
    const { deviceIdentityRepository } = await import('../sync/device-identity')
    const identity = await deviceIdentityRepository.getOrCreate()

    const record = {
      entityType: 'bookmark' as const,
      entityUuid: resourceUuid,
      payload: {
        schemaVersion: 1,
        uuid: resourceUuid,
        title: payload.title,
        format: payload.format,
        bookmarkedAt: new Date().toISOString(),
      },
      deviceUuid: identity.deviceId,
    }

    try {
      await localSync.saveLocalRecord(record)
    } catch (err) {
      if ((err as Error)?.message?.includes('deleted')) {
        await clearLocalSyncTombstone('bookmark', resourceUuid)
        await localSync.saveLocalRecord(record)
      } else {
        throw err
      }
    }
  } catch (err) {
    console.warn('[sync-bridge] bookmark write failed:', err)
  }
}

async function bridgeBookmarkDeleteToSync(resourceUuid: string): Promise<void> {
  try {
    const { localSync } = await import('../sync/local-sync')
    const { deviceIdentityRepository } = await import('../sync/device-identity')
    const identity = await deviceIdentityRepository.getOrCreate()
    await localSync.markLocalDeleted('bookmark', resourceUuid, identity.deviceId)
  } catch (err) {
    console.warn('[sync-bridge] bookmark delete failed:', err)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('clinical-crumbs:sync-applied', async () => {
    try {
      const db = await databasePromise
      const tx = db.transaction(
        ['sync_records', 'sync_tombstones', 'bookmarks'],
        'readwrite',
      )
      const syncStore = tx.objectStore('sync_records')
      const bookmarkStore = tx.objectStore('bookmarks')
      const all = await syncStore.getAll() as Array<{
        entityType: string
        entityUuid: string
        payload: Record<string, unknown>
        isDeleted: boolean
      }>
      let changed = false
      const current = new Map(
        (await bookmarkStore.getAll() as BookmarkEntry[]).map(
          (entry) => [entry.resourceUuid, entry],
        ),
      )

      for (const rec of all) {
        if (rec.entityType !== 'bookmark') continue
        const pay = rec.payload
        if (typeof pay.title !== 'string' || (pay.format !== 'pdf' && pay.format !== 'htmlLesson')) continue

        const previous = current.get(rec.entityUuid)
        const dateAdded =
          Date.parse(String(pay.bookmarkedAt)) || previous?.dateAdded || Date.now()

        // Only write (and refresh the screen) when something actually changed.
        if (
          !previous ||
          previous.title !== pay.title ||
          previous.format !== pay.format ||
          previous.dateAdded !== dateAdded
        ) {
          await bookmarkStore.put({
            resourceUuid: rec.entityUuid,
            title: pay.title,
            format: pay.format,
            dateAdded,
          } satisfies BookmarkEntry)
          changed = true
        }
      }

      // A bookmark removed on another device arrives as a deletion record.
      const removed = await tx.objectStore('sync_tombstones').getAll() as Array<{
        entityType: string
        entityUuid: string
        lastModifiedLocal: string
      }>
      for (const tombstone of removed) {
        if (tombstone.entityType !== 'bookmark') continue
        const previous = current.get(tombstone.entityUuid)
        if (!previous) continue
        // A bookmark added again here has already cleared its deletion record,
        // so a record that is still present is a real removal.
        await bookmarkStore.delete(tombstone.entityUuid)
        changed = true
      }
      await tx.done
      if (changed) {
        window.dispatchEvent(new Event('clinical-crumbs:bookmarks-changed'))
      }
    } catch (err) {
      console.warn('[sync-bridge] bookmark inbound failed:', err)
    }
  })
}
