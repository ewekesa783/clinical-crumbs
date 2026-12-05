import { databasePromise } from '../sync/database'
import {
  enqueueReadingHistory,
  enqueueReadingProgress,
} from '../sync/reading-history-sync'

export type ReadingProgress =
  | {
      kind: 'pdf'
      page: number
      pageOffset: number
    }
  | {
      kind: 'htmlLesson'
      scrollTop: number
    }

export interface ReadingHistoryEntry {
  resourceUuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
  lastOpenedAt: number
  progress?: ReadingProgress
}

export async function recordResourceOpened(resource: {
  uuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
}): Promise<void> {
  const db = await databasePromise
  const existing = await db.get(
    'reading_history',
    resource.uuid,
  ) as ReadingHistoryEntry | undefined

  const entry = {
    ...existing,
    resourceUuid: resource.uuid,
    title: resource.title,
    format: resource.format,
    lastOpenedAt: Date.now(),
  } satisfies ReadingHistoryEntry
  await db.put('reading_history', entry)
  void enqueueReadingHistory(entry)
}

export async function getReadingProgress(
  resourceUuid: string,
): Promise<ReadingProgress | undefined> {
  const db = await databasePromise
  const entry = await db.get(
    'reading_history',
    resourceUuid,
  ) as ReadingHistoryEntry | undefined

  return entry?.progress
}

export async function saveReadingProgress(
  resourceUuid: string,
  progress: ReadingProgress,
): Promise<void> {
  const db = await databasePromise
  const entry = await db.get(
    'reading_history',
    resourceUuid,
  ) as ReadingHistoryEntry | undefined

  if (!entry) return

  await db.put('reading_history', {
    ...entry,
    progress,
  } satisfies ReadingHistoryEntry)

  if (progress.kind === 'pdf') enqueueReadingProgress(resourceUuid)
}

export async function getReadingHistory(
  limit?: number,
): Promise<ReadingHistoryEntry[]> {
  const db = await databasePromise
  const entries = await db.getAll('reading_history') as ReadingHistoryEntry[]
  entries.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
  return typeof limit === 'number' ? entries.slice(0, limit) : entries
}
