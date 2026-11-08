const DB_NAME = 'clinical-crumbs-web'
const STORE_NAME = 'question_bank_progress'

export interface HtmlQuizProgress {
  page: number
  answers: Record<string, number>
  started: boolean
}

export interface LessonProgress {
  pageIndex: number
  offsets: Record<string, number>
  answers: Record<string, number>
  flipped: Record<string, boolean>
  htmlState?: HtmlQuizProgress
  lastOpenedAt?: string
}

// Serialise all operations for an individual paper. This prevents a new
// reader from loading stale progress while an earlier reader is still saving.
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

function openProgressStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function normaliseProgress(value?: Partial<LessonProgress>): LessonProgress {
  return {
    pageIndex: Math.max(0, value?.pageIndex ?? 0),
    offsets: value?.offsets ?? {},
    answers: value?.answers ?? {},
    flipped: { ...(value?.flipped ?? {}) },
    htmlState: value?.htmlState
      ? {
          page: Math.max(0, value.htmlState.page ?? 0),
          answers: { ...value.htmlState.answers },
          started: Boolean(value.htmlState.started),
        }
      : undefined,
    lastOpenedAt: value?.lastOpenedAt,
  }
}

async function readProgress(
  sessionUuid: string,
): Promise<LessonProgress> {
  const database = await openProgressStore()
  try {
    return await new Promise((resolve, reject) => {
      const request = database
        .transaction(STORE_NAME, 'readonly')
        .objectStore(STORE_NAME)
        .get(sessionUuid)

      request.onsuccess = () => resolve(normaliseProgress(request.result))
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

async function writeProgress(
  sessionUuid: string,
  progress: LessonProgress,
): Promise<void> {
  const database = await openProgressStore()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.get(sessionUuid)

      request.onsuccess = () => {
        const existing = normaliseProgress(request.result)
        store.put({
          sessionUuid,
          ...existing,
          ...progress,
          lastOpenedAt: progress.lastOpenedAt ?? existing.lastOpenedAt,
        })
      }

      request.onerror = () => transaction.abort()
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

export function getLessonProgress(
  sessionUuid: string,
): Promise<LessonProgress> {
  return enqueueSessionOperation(
    sessionUuid,
    () => readProgress(sessionUuid),
  )
}

export function saveLessonProgress(
  sessionUuid: string,
  progress: LessonProgress,
): Promise<void> {
  return enqueueSessionOperation(
    sessionUuid,
    () => writeProgress(sessionUuid, progress),
  )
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

  const database = await openProgressStore()
  try {
    return await new Promise((resolve, reject) => {
      const request = database
        .transaction(STORE_NAME, 'readonly')
        .objectStore(STORE_NAME)
        .getAll()

      request.onsuccess = () => {
        const records = request.result as Array<
          Partial<LessonProgress> & { sessionUuid: string }
        >
        resolve(records.map((record) => ({
          sessionUuid: record.sessionUuid,
          ...normaliseProgress(record),
        })))
      }

      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}
