import { databasePromise } from '../sync/database'
import {
  enqueueReadingHistory,
  enqueueReadingProgress,
} from '../sync/reading-history-sync'

// Where you were inside a lesson made of screens, questions and flashcards.
export interface LessonScreenState {
  screen: number
  answers: Record<string, number>
  flipped: number[]
}

export type ReadingProgress =
  | {
      kind: 'pdf'
      page: number
      pageOffset: number
    }
  | {
      kind: 'htmlLesson'
      scrollTop: number
      state?: LessonScreenState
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

  // A new scroll position must not wipe the saved lesson screen.
  const merged: ReadingProgress =
    progress.kind === 'htmlLesson' && entry.progress?.kind === 'htmlLesson'
      ? { ...entry.progress, ...progress }
      : progress

  await db.put('reading_history', {
    ...entry,
    progress: merged,
  } satisfies ReadingHistoryEntry)

  if (progress.kind === 'pdf') enqueueReadingProgress(resourceUuid)
}

export async function saveLessonReadingState(
  resourceUuid: string,
  value: unknown,
): Promise<void> {
  const raw = value as Partial<LessonScreenState> | null
  if (!raw || typeof raw !== 'object') return
  if (!Number.isInteger(raw.screen) || (raw.screen as number) < 0 || (raw.screen as number) > 1000) return

  const answers: Record<string, number> = {}
  for (const [key, choice] of Object.entries(raw.answers ?? {})) {
    if (Object.keys(answers).length >= 500) break
    if (Number.isInteger(choice) && choice >= 0 && choice < 50 && /^\d{1,4}$/.test(key)) {
      answers[key] = choice
    }
  }
  const flipped = (Array.isArray(raw.flipped) ? raw.flipped : [])
    .filter((index) => Number.isInteger(index) && index >= 0 && index < 1000)
    .slice(0, 500)

  const db = await databasePromise
  const entry = await db.get(
    'reading_history',
    resourceUuid,
  ) as ReadingHistoryEntry | undefined

  if (!entry) return

  const scrollTop = entry.progress?.kind === 'htmlLesson' ? entry.progress.scrollTop : 0
  await db.put('reading_history', {
    ...entry,
    progress: {
      kind: 'htmlLesson',
      scrollTop,
      state: { screen: raw.screen as number, answers, flipped },
    },
  } satisfies ReadingHistoryEntry)
}

export async function getReadingHistory(
  limit?: number,
): Promise<ReadingHistoryEntry[]> {
  const db = await databasePromise
  const entries = await db.getAll('reading_history') as ReadingHistoryEntry[]
  entries.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
  return typeof limit === 'number' ? entries.slice(0, limit) : entries
}
