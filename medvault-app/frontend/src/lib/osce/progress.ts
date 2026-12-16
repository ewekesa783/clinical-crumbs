import { osceProgressRepository } from './repositories'
import type { OsceStationProgress } from './types'

const pendingOperations = new Map<string, Promise<void>>()

function enqueueOperation(
  key: string,
  operation: () => Promise<void>,
): Promise<void> {
  const previous = pendingOperations.get(key) ?? Promise.resolve()

  const current = previous
    .catch(() => undefined)
    .then(operation)

  pendingOperations.set(key, current)

  void current.finally(() => {
    if (pendingOperations.get(key) === current) {
      pendingOperations.delete(key)
    }
  }).catch(() => undefined)

  return current
}

export function createOsceProgressKey(
  packageUuid: string,
  sectionId: string,
  stationId: string,
): string {
  return osceProgressRepository.createKey(
    packageUuid,
    sectionId,
    stationId,
  )
}

export function createEmptyOsceProgress(options: {
  packageUuid: string
  sectionId: string
  stationId: string
  checklistLength: number
}): OsceStationProgress {
  const now = new Date().toISOString()

  return {
    key: createOsceProgressKey(
      options.packageUuid,
      options.sectionId,
      options.stationId,
    ),
    packageUuid: options.packageUuid,
    sectionId: options.sectionId,
    stationId: options.stationId,
    checklistCompleted: Array.from(
      { length: options.checklistLength },
      () => false,
    ),
    revealedHiddenInformation: [],
    candidateNotes: '',
    examinerResponses: {},
    startedAt: null,
    lastOpenedAt: now,
    completedAt: null,
    attempts: 0,
  }
}

export async function getOsceProgress(options: {
  packageUuid: string
  sectionId: string
  stationId: string
  checklistLength: number
}): Promise<OsceStationProgress> {
  const key = createOsceProgressKey(
    options.packageUuid,
    options.sectionId,
    options.stationId,
  )

  await pendingOperations.get(key)?.catch(() => undefined)

  const existing = await osceProgressRepository.get(key)

  if (!existing) {
    return createEmptyOsceProgress(options)
  }

  // Extend older saved progress if a later package adds checklist items.
  if (existing.checklistCompleted.length < options.checklistLength) {
    existing.checklistCompleted = [
      ...existing.checklistCompleted,
      ...Array.from(
        { length: options.checklistLength - existing.checklistCompleted.length },
        () => false,
      ),
    ]
  }

  return existing
}

export async function saveOsceProgress(
  progress: OsceStationProgress,
): Promise<void> {
  const snapshot: OsceStationProgress = {
    ...progress,
    checklistCompleted: [...progress.checklistCompleted],
    revealedHiddenInformation: [...progress.revealedHiddenInformation],
    examinerResponses: { ...progress.examinerResponses },
  }

  await enqueueOperation(
    snapshot.key,
    async () => {
      await osceProgressRepository.save(snapshot)
    },
  )
}

export async function updateOsceProgress(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
  update: (progress: OsceStationProgress) => OsceStationProgress,
): Promise<OsceStationProgress> {
  const key = createOsceProgressKey(
    options.packageUuid,
    options.sectionId,
    options.stationId,
  )

  let updated: OsceStationProgress | undefined

  await enqueueOperation(key, async () => {
    const existing = await osceProgressRepository.get(key)
      ?? createEmptyOsceProgress(options)

    const normalized = { ...existing }

    if (normalized.checklistCompleted.length < options.checklistLength) {
      normalized.checklistCompleted = [
        ...normalized.checklistCompleted,
        ...Array.from(
          { length: options.checklistLength - normalized.checklistCompleted.length },
          () => false,
        ),
      ]
    }

    updated = update(normalized)

    await osceProgressRepository.save(updated)
  })

  if (!updated) {
    throw new Error('Unable to update OSCE station progress.')
  }

  return updated
}

export async function markOsceStationOpened(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => ({
    ...progress,
    lastOpenedAt: new Date().toISOString(),
  }))
}

export async function startOsceAttempt(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => ({
    ...progress,
    startedAt: new Date().toISOString(),
    completedAt: null,
    attempts: progress.attempts + 1,
  }))
}

export async function completeOsceAttempt(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => ({
    ...progress,
    completedAt: new Date().toISOString(),
  }))
}

export async function toggleOsceChecklistItem(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
  index: number,
  checked: boolean,
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => {
    if (progress.completedAt) {
      throw new Error('This OSCE attempt is complete. Start another attempt to continue.')
    }

    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= progress.checklistCompleted.length
    ) {
      throw new Error('Invalid OSCE checklist item.')
    }

    const checklistCompleted = [...progress.checklistCompleted]
    checklistCompleted[index] = checked

    return {
      ...progress,
      checklistCompleted,
    }
  })
}

export async function revealOsceHiddenInformation(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
  hiddenInformationId: string,
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => {
    if (progress.completedAt) {
      throw new Error('This OSCE attempt is complete. Start another attempt to continue.')
    }

    return {
      ...progress,
      revealedHiddenInformation: progress.revealedHiddenInformation.includes(
      hiddenInformationId,
    )
      ? progress.revealedHiddenInformation
      : [...progress.revealedHiddenInformation, hiddenInformationId],
    }
  })
}

export async function saveOsceCandidateNotes(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
  candidateNotes: string,
): Promise<OsceStationProgress> {
  return updateOsceProgress(options, (progress) => {
    if (progress.completedAt) {
      throw new Error('This OSCE attempt is complete. Start another attempt to continue.')
    }

    return { ...progress, candidateNotes }
  })
}

export async function saveOsceExaminerResponse(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
  questionIndex: number,
  response: string,
): Promise<OsceStationProgress> {
  if (!Number.isInteger(questionIndex) || questionIndex < 0) {
    throw new Error('Invalid examiner question index.')
  }

  return updateOsceProgress(options, (progress) => {
    if (progress.completedAt) {
      throw new Error('This OSCE attempt is complete. Start another attempt to continue.')
    }

    return {
      ...progress,
      examinerResponses: {
        ...progress.examinerResponses,
        [String(questionIndex)]: response,
      },
    }
  })
}

export async function resetOsceStationProgress(
  options: {
    packageUuid: string
    sectionId: string
    stationId: string
    checklistLength: number
  },
): Promise<OsceStationProgress> {
  const empty = createEmptyOsceProgress(options)

  await enqueueOperation(empty.key, async () => {
    const previous = await osceProgressRepository.get(empty.key)
    empty.resetRevision = (previous?.resetRevision ?? 0) + 1
    await osceProgressRepository.save(empty)
  })

  return empty
}

export async function flushOsceProgress(): Promise<void> {
  await Promise.all([...pendingOperations.values()])
}
