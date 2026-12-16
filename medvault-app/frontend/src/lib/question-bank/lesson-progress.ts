import { databasePromise } from '../sync/database'
import { enqueueQbProgress } from '../sync/progress-sync'

const STORE_NAME = 'question_bank_progress'

export interface HtmlQuizProgress {
  page: number
  answers: Record<string, number | string>
  started: boolean
}

export interface LessonProgress {
  pageIndex: number
  offsets: Record<string, number>
  answers: Record<string, number>
  flipped: Record<string, boolean>
  htmlState?: HtmlQuizProgress
  lastOpenedAt?: string
  resetRevision: number
}

const pendingOperations = new Map<string, Promise<void>>()

function enqueueSessionOperation<T>(
  sessionUuid: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = pendingOperations.get(sessionUuid) ?? Promise.resolve()
  const result = previous.catch(() => undefined).then(operation)
  const settled = result.then(() => undefined, () => undefined)
  pendingOperations.set(sessionUuid, settled)

  void settled.then(() => {
    if (pendingOperations.get(sessionUuid) === settled) {
      pendingOperations.delete(sessionUuid)
    }
  })

  return result
}

function normaliseProgress(value?: Partial<LessonProgress>): LessonProgress {
  return {
    pageIndex: Math.max(0, value?.pageIndex ?? 0),
    offsets: { ...(value?.offsets ?? {}) },
    answers: { ...(value?.answers ?? {}) },
    flipped: { ...(value?.flipped ?? {}) },
    htmlState: value?.htmlState
      ? {
          page: Math.max(0, value.htmlState.page ?? 0),
          answers: { ...value.htmlState.answers },
          started: Boolean(value.htmlState.started),
        }
      : undefined,
    lastOpenedAt: value?.lastOpenedAt,
    resetRevision: Math.max(0, value?.resetRevision ?? 0),
  }
}

async function readProgress(sessionUuid: string): Promise<LessonProgress> {
  const database = await databasePromise
  const transaction = database.transaction(STORE_NAME, 'readonly')
  const record = await transaction.store.get(sessionUuid)
  await transaction.done
  return normaliseProgress(record)
}

async function writeProgress(
  sessionUuid: string,
  progress: LessonProgress,
): Promise<void> {
  const database = await databasePromise
  const transaction = database.transaction(STORE_NAME, 'readwrite')
  const store = transaction.store
  const existing = normaliseProgress(await store.get(sessionUuid))

  // Reject snapshots from readers opened before an explicit paper reset.
  if (progress.resetRevision !== existing.resetRevision) {
    await transaction.done
    return
  }

  await store.put({
    sessionUuid,
    ...existing,
    ...progress,
    offsets: { ...existing.offsets, ...progress.offsets },
    answers: { ...existing.answers, ...progress.answers },
    flipped: { ...existing.flipped, ...progress.flipped },
    htmlState: progress.htmlState
      ? {
          page: progress.htmlState.page,
          answers: { ...progress.htmlState.answers },
          started: progress.htmlState.started,
        }
      : existing.htmlState,
    lastOpenedAt: progress.lastOpenedAt ?? existing.lastOpenedAt,
    resetRevision: existing.resetRevision,
  })
  await transaction.done
  enqueueQbProgress(sessionUuid)
}

export function getLessonProgress(
  sessionUuid: string,
): Promise<LessonProgress> {
  return enqueueSessionOperation(sessionUuid, () => readProgress(sessionUuid))
}

export function saveLessonProgress(
  sessionUuid: string,
  progress: LessonProgress,
): Promise<void> {
  return enqueueSessionOperation(sessionUuid, () => writeProgress(sessionUuid, progress))
}

export function resetLessonProgress(
  sessionUuid: string,
): Promise<LessonProgress> {
  return enqueueSessionOperation(sessionUuid, async () => {
    const database = await databasePromise
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    const store = transaction.store
    const existing = normaliseProgress(await store.get(sessionUuid))
    const reset: LessonProgress = {
      pageIndex: 0,
      offsets: {},
      answers: {},
      flipped: {},
      htmlState: undefined,
      lastOpenedAt: existing.lastOpenedAt,
      resetRevision: existing.resetRevision + 1,
    }

    await store.put({ sessionUuid, ...reset })
    await transaction.done
    enqueueQbProgress(sessionUuid, true)
    return reset
  })
}

export function markLessonProgressOpened(
  sessionUuid: string,
): Promise<void> {
  return enqueueSessionOperation(sessionUuid, async () => {
    const progress = await readProgress(sessionUuid)
    await writeProgress(sessionUuid, {
      ...progress,
      lastOpenedAt: new Date().toISOString(),
    })
  })
}

export async function getAllLessonProgress(): Promise<
  Array<LessonProgress & { sessionUuid: string }>
> {
  await Promise.all([...pendingOperations.values()])

  const database = await databasePromise
  const transaction = database.transaction(STORE_NAME, 'readonly')
  const records = await transaction.store.getAll() as Array<
    Partial<LessonProgress> & { sessionUuid: string }
  >
  await transaction.done

  return records.map((record) => ({
    sessionUuid: record.sessionUuid,
    ...normaliseProgress(record),
  }))
}
