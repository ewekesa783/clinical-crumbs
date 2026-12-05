import { databasePromise } from './database'
import { deviceIdentityRepository } from './device-identity'
import type { ReadingHistoryEntry } from '../library/reading-history'

// Reading history syncs what was opened and when. A PDF page number means the
// same thing on every device, so it travels too. A lesson's scroll position is
// in pixels and differs between a phone and a desktop window, so it stays local.

export function historyToPayload(
  entry: ReadingHistoryEntry,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    schemaVersion: 1,
    uuid: entry.resourceUuid,
    resourceUuid: entry.resourceUuid,
    title: entry.title,
    format: entry.format,
    lastOpenedAt: entry.lastOpenedAt,
  }

  if (entry.progress?.kind === 'pdf') {
    payload.progress = {
      kind: 'pdf',
      page: entry.progress.page,
      pageOffset: entry.progress.pageOffset,
    }
  }

  return payload
}

export function isHistoryPayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.resourceUuid === 'string' &&
    typeof payload.title === 'string' &&
    (payload.format === 'pdf' || payload.format === 'htmlLesson') &&
    Number.isFinite(payload.lastOpenedAt)
  )
}

/** Returns the entry to store, or null when the local copy is already newer. */
export function mergeRemoteHistory(
  payload: Record<string, unknown>,
  existing?: ReadingHistoryEntry,
): ReadingHistoryEntry | null {
  const lastOpenedAt = Number(payload.lastOpenedAt)
  if (existing && existing.lastOpenedAt >= lastOpenedAt) return null

  const remoteProgress = payload.progress as
    | { kind?: unknown; page?: unknown; pageOffset?: unknown }
    | undefined
  const pdfProgress =
    remoteProgress?.kind === 'pdf' &&
    Number.isFinite(remoteProgress.page) &&
    Number.isFinite(remoteProgress.pageOffset)
      ? {
          kind: 'pdf' as const,
          page: Number(remoteProgress.page),
          pageOffset: Number(remoteProgress.pageOffset),
        }
      : undefined

  const entry: ReadingHistoryEntry = {
    resourceUuid: String(payload.resourceUuid),
    title: String(payload.title),
    format: payload.format as 'pdf' | 'htmlLesson',
    lastOpenedAt,
  }
  const progress = pdfProgress ?? existing?.progress
  if (progress) entry.progress = progress
  return entry
}

// Syncing must never get in the way of reading, so failures are only logged.
export async function enqueueReadingHistory(
  entry: ReadingHistoryEntry,
): Promise<void> {
  try {
    const { localSync, clearLocalSyncTombstone } = await import('./local-sync')
    const identity = await deviceIdentityRepository.getOrCreate()
    const record = {
      entityType: 'reading_history' as const,
      entityUuid: entry.resourceUuid,
      payload: historyToPayload(entry),
      deviceUuid: identity.deviceId,
    }

    try {
      await localSync.saveLocalRecord(record)
    } catch (error) {
      // A resource that was deleted and later re-imported: lift the old deletion.
      if ((error as Error)?.message?.includes('deleted')) {
        await clearLocalSyncTombstone('reading_history', entry.resourceUuid)
        await localSync.saveLocalRecord(record)
      } else {
        throw error
      }
    }
  } catch (error) {
    console.warn('Could not queue reading history for sync.', error)
  }
}

const progressTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** PDF page changes arrive in bursts: queue only the last one. */
export function enqueueReadingProgress(resourceUuid: string): void {
  const pending = progressTimers.get(resourceUuid)
  if (pending) clearTimeout(pending)

  progressTimers.set(
    resourceUuid,
    setTimeout(() => {
      progressTimers.delete(resourceUuid)
      void (async () => {
        try {
          const database = await databasePromise
          const entry = (await database.get('reading_history', resourceUuid)) as
            | ReadingHistoryEntry
            | undefined
          if (entry) await enqueueReadingHistory(entry)
        } catch (error) {
          console.warn('Could not queue reading progress for sync.', error)
        }
      })()
    }, 3000),
  )
}

// One-time pass for history recorded before history sync existed.
export async function backfillReadingHistory(): Promise<number> {
  const { localSync } = await import('./local-sync')
  const database = await databasePromise
  const entries = (await database.getAll('reading_history')) as ReadingHistoryEntry[]
  const known = new Set<string>([
    ...((await database.getAllKeys('sync_records')) as string[]),
    ...((await database.getAllKeys('sync_tombstones')) as string[]),
  ])
  const identity = await deviceIdentityRepository.getOrCreate()
  let queued = 0

  for (const entry of entries) {
    if (!entry?.resourceUuid || known.has(`reading_history:${entry.resourceUuid}`)) continue
    await localSync.saveLocalRecord({
      entityType: 'reading_history',
      entityUuid: entry.resourceUuid,
      payload: historyToPayload(entry),
      deviceUuid: identity.deviceId,
    })
    queued++
  }

  return queued
}
