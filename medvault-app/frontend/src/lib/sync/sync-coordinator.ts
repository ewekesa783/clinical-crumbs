import { databasePromise } from './database'
import { registerCurrentDevice } from './device-registration'
import { backfillHighlights } from './highlight-sync'
import { backfillReadingHistory } from './reading-history-sync'
import { backfillProgress } from './progress-sync'
import { localSync } from './local-sync'
import { syncRemote, type RemoteSyncWrite } from './remote-sync'

export interface SyncResult {
  uploaded: number
  downloaded: number
  unchanged: number
  conflicts: number
  conflictDetails: string[]
  ignored: number
  errors: string[]
}

const PAGE_SIZE = 200
// Pull only what changed since the last clean sync, with a safety margin.
const CURSOR_OVERLAP_MS = 10 * 60 * 1000

const OWNER_KEY = 'clinical-crumbs:sync:owner'
const NO_BACKFILL_KEY = 'clinical-crumbs:sync:no-backfill'
const BACKFILL_DONE_KEY = 'clinical-crumbs:sync:backfill-highlights-done'
const BACKFILL_HISTORY_KEY = 'clinical-crumbs:sync:backfill-history-done'
const BACKFILL_PROGRESS_KEY = 'clinical-crumbs:sync:backfill-progress-done'
const STATUS_KEY = 'clinical-crumbs:sync:status'
const cursorKey = (userId: string) => `clinical-crumbs:sync:cursor:${userId}`

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStore(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* storage unavailable: sync still works, it just pulls everything */
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error)
}

function writeStatus(status: Record<string, unknown>): void {
  writeStore(
    STATUS_KEY,
    JSON.stringify({ at: new Date().toISOString(), ...status }),
  )
}

// A record this device believes is new may already exist on the server, for
// example a bookmark removed and added again. Take over the existing record.
async function writeWithRecovery(write: RemoteSyncWrite) {
  try {
    return await syncRemote.writeRecord(write)
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (write.expectedServerVersion !== null || code !== '23505') throw error

    const existing = await syncRemote.fetchRecord(write.entityType, write.entityUuid)
    if (!existing) throw error

    return syncRemote.writeRecord({
      ...write,
      expectedServerVersion: existing.serverVersion,
    })
  }
}

export class SyncCoordinator {
  private current: Promise<SyncResult> | null = null
  private queued: Promise<SyncResult> | null = null

  sync(): Promise<SyncResult> {
    if (!this.current) {
      this.current = this.runSync().finally(() => {
        this.current = null
      })
      return this.current
    }

    // A sync is already running and may be past its upload step, so exactly
    // one more run is queued behind it. Everyone who asks meanwhile shares it.
    if (!this.queued) {
      this.queued = this.current
        .catch(() => undefined)
        .then(() => {
          this.queued = null
          return this.sync()
        })
    }
    return this.queued
  }

  private async runSync(): Promise<SyncResult> {
    const errors: string[] = []

    try {
      // Register this installation before accessing sync records.
      const device = await registerCurrentDevice()
      const database = await databasePromise

      // A different account signed in on this device: the old account's
      // upload queue must never be sent under the new account.
      const owner = readStore(OWNER_KEY)
      if (owner && owner !== device.userId) {
        await database.clear('sync_records')
        await database.clear('sync_tombstones')
        writeStore(cursorKey(device.userId), null)
        writeStore(NO_BACKFILL_KEY, '1')
        console.warn(
          'A different account signed in on this device. Its sync queue was reset.',
        )
      }
      writeStore(OWNER_KEY, device.userId)

      let since = readStore(cursorKey(device.userId))
      if (since && (await database.count('sync_records')) === 0) {
        since = null
      }

      // Download every page before applying local changes.
      const remoteRecords = []
      let offset = 0

      while (true) {
        const page = await syncRemote.fetchRecordsPage(offset, PAGE_SIZE, since)
        remoteRecords.push(...page)

        if (page.length < PAGE_SIZE) break
        offset += page.length
      }

      const applied = await localSync.applyRemoteRecords(remoteRecords)

      // Only move the cursor forward when nothing was left unresolved.
      if (applied.conflicts === 0 && remoteRecords.length > 0) {
        const newest = remoteRecords.reduce(
          (max, record) => (record.updatedAt > max ? record.updatedAt : max),
          remoteRecords[0].updatedAt,
        )
        const newestTime = Date.parse(newest)
        if (Number.isFinite(newestTime)) {
          writeStore(
            cursorKey(device.userId),
            new Date(newestTime - CURSOR_OVERLAP_MS).toISOString(),
          )
        }
      }

      if (!readStore(NO_BACKFILL_KEY) && !readStore(BACKFILL_DONE_KEY)) {
        try {
          await backfillHighlights()
          writeStore(BACKFILL_DONE_KEY, '1')
        } catch (error) {
          errors.push(`highlight backfill: ${describe(error)}`)
        }
      }

      if (!readStore(NO_BACKFILL_KEY) && !readStore(BACKFILL_HISTORY_KEY)) {
        try {
          await backfillReadingHistory()
          writeStore(BACKFILL_HISTORY_KEY, '1')
        } catch (error) {
          errors.push(`reading history backfill: ${describe(error)}`)
        }
      }

      if (!readStore(NO_BACKFILL_KEY) && !readStore(BACKFILL_PROGRESS_KEY)) {
        try {
          await backfillProgress()
          writeStore(BACKFILL_PROGRESS_KEY, '1')
        } catch (error) {
          errors.push(`progress backfill: ${describe(error)}`)
        }
      }

      let uploaded = 0
      let conflicts = applied.conflicts

      // Upload live records. One failing record must not block the rest.
      for (const record of await localSync.getPendingRecords()) {
        try {
          const remote = await writeWithRecovery({
            ...record,
            isDeleted: false,
          })

          if (!remote) {
            conflicts++
            continue
          }

          const acknowledged = await localSync.acknowledgeRecordUpload({
            entityType: record.entityType,
            entityUuid: record.entityUuid,
            uploadedRevision: record.clientRevision,
            remoteId: remote.id,
            serverVersion: remote.serverVersion,
          })

          if (acknowledged) {
            uploaded++
          } else {
            conflicts++
          }
        } catch (error) {
          errors.push(
            `${record.entityType}:${record.entityUuid} — ${describe(error)}`,
          )
        }
      }

      // Tombstones are uploaded after live records.
      for (const tombstone of await localSync.getPendingTombstones()) {
        try {
          const remote = await writeWithRecovery({
            entityType: tombstone.entityType,
            entityUuid: tombstone.entityUuid,
            payload: {},
            deviceUuid: tombstone.deviceUuid,
            clientRevision: tombstone.clientRevision,
            expectedServerVersion: tombstone.expectedServerVersion,
            isDeleted: true,
          })

          if (!remote) {
            conflicts++
            continue
          }

          const acknowledged = await localSync.acknowledgeTombstoneUpload({
            entityType: tombstone.entityType,
            entityUuid: tombstone.entityUuid,
            uploadedRevision: tombstone.clientRevision,
          })

          if (acknowledged) {
            uploaded++
          } else {
            conflicts++
          }
        } catch (error) {
          errors.push(
            `${tombstone.entityType}:${tombstone.entityUuid} (deletion) — ${describe(error)}`,
          )
        }
      }

      if (errors.length > 0) {
        console.warn(`Sync finished with ${errors.length} error(s):`, errors)
      }

      writeStatus({
        ok: errors.length === 0,
        uploaded,
        downloaded: applied.applied,
        conflicts,
        errors: errors.slice(0, 5),
      })

      return {
        uploaded,
        downloaded: applied.applied,
        unchanged: applied.unchanged,
        conflicts,
        conflictDetails: applied.conflictDetails,
        ignored: applied.ignored,
        errors,
      }
    } catch (error) {
      writeStatus({ ok: false, errors: [describe(error)] })
      throw error
    }
  }
}

export const syncCoordinator = new SyncCoordinator()
