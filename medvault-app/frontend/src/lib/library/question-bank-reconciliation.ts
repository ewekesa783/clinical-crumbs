import type {
  QuestionBankFolder,
  QuestionBankPackage,
  QuestionBankSession,
} from '../question-bank/types'

export interface QuestionBankReconciliationPlan {
  foldersToWrite: QuestionBankFolder[]
  sessionsToWrite: QuestionBankSession[]
  packagesToWrite: QuestionBankPackage[]
  sessionUuidsToDelete: string[]
  packageUuidsToDelete: string[]
  folderUuidsToDelete: string[]
  changed: boolean
}

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase()
}

function folderDepth(
  folder: QuestionBankFolder,
  foldersByUuid: Map<string, QuestionBankFolder>,
): number {
  let depth = 0
  let parentUuid = folder.parentUuid
  const visited = new Set([folder.uuid])

  while (parentUuid) {
    if (visited.has(parentUuid)) {
      throw new Error('Question Bank folders contain a hierarchy cycle.')
    }

    visited.add(parentUuid)
    depth += 1
    parentUuid = foldersByUuid.get(parentUuid)?.parentUuid ?? null
  }

  return depth
}

function isDescendantOrSelf(
  folderUuid: string,
  ancestorUuid: string,
  foldersByUuid: Map<string, QuestionBankFolder>,
): boolean {
  let currentUuid: string | null = folderUuid
  const visited = new Set<string>()

  while (currentUuid) {
    if (currentUuid === ancestorUuid) return true
    if (visited.has(currentUuid)) {
      throw new Error('Question Bank folders contain a hierarchy cycle.')
    }

    visited.add(currentUuid)
    currentUuid = foldersByUuid.get(currentUuid)?.parentUuid ?? null
  }

  return false
}

export function createQuestionBankReconciliationPlan(
  existingFolders: QuestionBankFolder[],
  existingSessions: QuestionBankSession[],
  incomingFolders: QuestionBankFolder[],
  incomingSessions: QuestionBankSession[],
  incomingPackages: QuestionBankPackage[],
): QuestionBankReconciliationPlan {
  const existingFoldersByUuid = new Map(
    existingFolders.map((folder) => [folder.uuid, folder]),
  )
  const incomingFoldersByUuid = new Map(
    incomingFolders.map((folder) => [folder.uuid, folder]),
  )

  const existingSessionsByUuid = new Map(
    existingSessions.map((session) => [session.uuid, session]),
  )
  const incomingPackagesByUuid = new Map(
    incomingPackages.map((item) => [item.uuid, item]),
  )

  if (incomingPackages.length !== incomingSessions.length) {
    throw new Error('Question Bank package metadata is incomplete.')
  }

  for (const session of incomingSessions) {
    if (!incomingPackagesByUuid.has(session.uuid)) {
      throw new Error(`Missing Question Bank package: ${session.title}`)
    }

    if (!incomingFoldersByUuid.has(session.folderUuid)) {
      throw new Error(
        `Question Bank session references an unknown folder: ${session.title}`,
      )
    }
  }

  // Match papers first. Their folder relationships provide structural
  // evidence when a containing folder has been renamed or reorganized.
  const incomingTitleCounts = new Map<string, number>()
  for (const session of incomingSessions) {
    const title = normalizeName(session.title)
    incomingTitleCounts.set(title, (incomingTitleCounts.get(title) ?? 0) + 1)
  }

  const sessionMatches = new Map<string, QuestionBankSession>()
  const sessionUuidsToDelete = new Set<string>()

  for (const incoming of incomingSessions) {
    const exact = existingSessionsByUuid.get(incoming.uuid)
    const title = normalizeName(incoming.title)
    const legacyCandidates = existingSessions.filter(
      (existing) =>
        existing.uuid !== incoming.uuid &&
        !incomingSessions.some((candidate) => candidate.uuid === existing.uuid) &&
        normalizeName(existing.title) === title,
    )

    // A previous broken installer may already have inserted the incoming
    // UUID. Prefer the single older identity if it is an unambiguous match.
    if (exact && legacyCandidates.length === 1) {
      sessionMatches.set(incoming.uuid, legacyCandidates[0])
      sessionUuidsToDelete.add(exact.uuid)
      continue
    }

    if (legacyCandidates.length > 1) {
      throw new Error(
        `Cannot safely reconcile the Question Bank paper "${incoming.title}": multiple existing papers have the same title.`,
      )
    }

    if (
      legacyCandidates.length === 1 &&
      (incomingTitleCounts.get(title) ?? 0) > 1
    ) {
      throw new Error(
        `Cannot safely reconcile the Question Bank paper "${incoming.title}": its title is not unique in the incoming release.`,
      )
    }

    if (exact) {
      sessionMatches.set(incoming.uuid, exact)
    } else if (legacyCandidates.length === 1) {
      sessionMatches.set(incoming.uuid, legacyCandidates[0])
    }
  }

  // Map incoming folder UUIDs to existing local identities. An exact UUID
  // normally wins, except when it is a duplicate of a legacy folder that
  // still contains the uniquely matched papers.
  const incomingFolderToExisting = new Map<string, string>()
  const matchedExistingFolderUuids = new Set<string>()
  const folderUuidsToDelete = new Set<string>()

  const incomingDepths = new Map(
    incomingFolders.map((folder) => [
      folder.uuid,
      folderDepth(folder, incomingFoldersByUuid),
    ]),
  )
  const orderedIncomingFolders = [...incomingFolders].sort(
    (a, b) => (incomingDepths.get(a.uuid) ?? 0) -
      (incomingDepths.get(b.uuid) ?? 0),
  )

  for (const incoming of orderedIncomingFolders) {
    const exact = existingFoldersByUuid.get(incoming.uuid)
    const mappedParent = incoming.parentUuid
      ? incomingFolderToExisting.get(incoming.parentUuid) ?? null
      : null

    if (incoming.parentUuid && !mappedParent) continue
    if (!exact) continue

    const legacyCandidates = existingFolders.filter((candidate) =>
      candidate.uuid !== exact.uuid &&
      !matchedExistingFolderUuids.has(candidate.uuid) &&
      (candidate.parentUuid || null) === mappedParent &&
      normalizeName(candidate.name) === normalizeName(incoming.name),
    )

    const matchedPaperUuids = new Set(
      [...sessionMatches.values()].map((session) => session.uuid),
    )
    const evidencedCandidates = legacyCandidates.filter((candidate) => {
      const papersInCandidate = existingSessions.filter(
        (paper) =>
          matchedPaperUuids.has(paper.uuid) &&
          isDescendantOrSelf(
            paper.folderUuid,
            candidate.uuid,
            existingFoldersByUuid,
          ),
      )

      return papersInCandidate.some((paper) =>
        incomingSessions.some((session) =>
          sessionMatches.get(session.uuid)?.uuid === paper.uuid &&
          isDescendantOrSelf(
            session.folderUuid,
            incoming.uuid,
            incomingFoldersByUuid,
          ),
        ),
      )
    })

    if (evidencedCandidates.length > 1) {
      throw new Error(
        `Cannot safely reconcile the duplicate Question Bank folder "${incoming.name}": multiple legacy folders contain matched papers.`,
      )
    }

    const exactFolderHasOnlyReconciledPapers = existingSessions
      .filter((session) => session.folderUuid === exact.uuid)
      .every((session) => sessionUuidsToDelete.has(session.uuid))
    const exactFolderHasNoChildren = !existingFolders.some(
      (folder) => folder.parentUuid === exact.uuid,
    )

    if (
      evidencedCandidates.length === 1 &&
      exactFolderHasOnlyReconciledPapers &&
      exactFolderHasNoChildren
    ) {
      const legacy = evidencedCandidates[0]
      incomingFolderToExisting.set(incoming.uuid, legacy.uuid)
      matchedExistingFolderUuids.add(legacy.uuid)
      folderUuidsToDelete.add(exact.uuid)
    } else {
      incomingFolderToExisting.set(incoming.uuid, exact.uuid)
      matchedExistingFolderUuids.add(exact.uuid)
    }
  }

  for (const incoming of orderedIncomingFolders) {
    if (incomingFolderToExisting.has(incoming.uuid)) continue

    const mappedParent = incoming.parentUuid
      ? incomingFolderToExisting.get(incoming.parentUuid)
      : null

    if (incoming.parentUuid && !mappedParent) continue

    const candidates = existingFolders.filter((existing) => {
      if (matchedExistingFolderUuids.has(existing.uuid)) return false

      const existingParent = existing.parentUuid || null
      return (
        existingParent === mappedParent &&
        normalizeName(existing.name) === normalizeName(incoming.name)
      )
    })

    if (candidates.length > 1) {
      throw new Error(
        `Cannot safely reconcile the Question Bank folder "${incoming.name}": multiple existing folders have the same name under its parent.`,
      )
    }

    if (candidates.length === 1) {
      incomingFolderToExisting.set(incoming.uuid, candidates[0].uuid)
      matchedExistingFolderUuids.add(candidates[0].uuid)
    }
  }

  // Structural matching handles renamed parent folders. An existing folder
  // is matched to an incoming sibling only when all its matched papers now
  // live somewhere inside that one incoming folder's subtree.
  for (const incoming of orderedIncomingFolders) {
    if (incomingFolderToExisting.has(incoming.uuid)) continue

    const mappedParent = incoming.parentUuid
      ? incomingFolderToExisting.get(incoming.parentUuid)
      : null

    if (incoming.parentUuid && !mappedParent) continue

    const candidates = existingFolders.filter((existing) => {
      if (matchedExistingFolderUuids.has(existing.uuid)) return false
      if ((existing.parentUuid || null) !== mappedParent) return false

      const matchedPapers = [...sessionMatches.values()].filter(
        (session) => session.folderUuid === existing.uuid,
      )

      if (matchedPapers.length === 0) return false

      const incomingPaperFolders = incomingSessions
        .filter((session) =>
          matchedPapers.some((paper) => paper.uuid === sessionMatches.get(session.uuid)?.uuid),
        )
        .map((session) => session.folderUuid)

      return (
        incomingPaperFolders.length > 0 &&
        incomingPaperFolders.every((folderUuid) =>
          isDescendantOrSelf(
            folderUuid,
            incoming.uuid,
            incomingFoldersByUuid,
          ),
        )
      )
    })

    if (candidates.length > 1) {
      throw new Error(
        `Cannot safely identify the renamed Question Bank folder "${incoming.name}": multiple existing folders contain matching papers.`,
      )
    }

    if (candidates.length === 1) {
      incomingFolderToExisting.set(incoming.uuid, candidates[0].uuid)
      matchedExistingFolderUuids.add(candidates[0].uuid)
    }
  }

  const foldersToWrite = incomingFolders.map((incoming) => {
    const uuid = incomingFolderToExisting.get(incoming.uuid) ?? incoming.uuid
    const parentUuid = incoming.parentUuid
      ? incomingFolderToExisting.get(incoming.parentUuid) ??
        incoming.parentUuid
      : null

    return { ...incoming, uuid, parentUuid }
  })

  const sessionsToWrite = incomingSessions.map((incoming) => {
    const existing = sessionMatches.get(incoming.uuid)
    const uuid = existing?.uuid ?? incoming.uuid
    const folderUuid =
      incomingFolderToExisting.get(incoming.folderUuid) ??
      incoming.folderUuid

    return {
      ...incoming,
      uuid,
      folderUuid,
      relativeFilePath: existing?.relativeFilePath ??
        `question_bank/sessions/${uuid}.zip`,
    }
  })

  const packagesToWrite = incomingSessions.map((incoming) => {
    const existing = sessionMatches.get(incoming.uuid)
    const uuid = existing?.uuid ?? incoming.uuid
    const incomingPackage = incomingPackagesByUuid.get(incoming.uuid)!

    return {
      ...incomingPackage,
      uuid,
    }
  })

  const packageUuidsToDelete = new Set(sessionUuidsToDelete)
  for (const incoming of incomingSessions) {
    const existing = sessionMatches.get(incoming.uuid)
    if (existing && existing.uuid !== incoming.uuid) {
      packageUuidsToDelete.add(incoming.uuid)
    }
  }

  const changed =
    sessionUuidsToDelete.size > 0 ||
    folderUuidsToDelete.size > 0 ||
    incomingFolders.some((folder) => {
      const mappedUuid = incomingFolderToExisting.get(folder.uuid) ?? folder.uuid
      return mappedUuid !== folder.uuid ||
        (existingFoldersByUuid.get(mappedUuid)?.name !== folder.name) ||
        (existingFoldersByUuid.get(mappedUuid)?.parentUuid ?? null) !==
          (folder.parentUuid
            ? incomingFolderToExisting.get(folder.parentUuid) ?? folder.parentUuid
            : null)
    }) ||
    sessionsToWrite.some((session) => {
      const incoming = incomingSessions.find(
        (candidate) =>
          sessionMatches.get(candidate.uuid)?.uuid === session.uuid ||
          candidate.uuid === session.uuid,
      )
      return !incoming ||
        session.uuid !== incoming.uuid ||
        session.folderUuid !== incoming.folderUuid ||
        session.relativeFilePath !== incoming.relativeFilePath ||
        session.title !== incoming.title
    })

  return {
    foldersToWrite,
    sessionsToWrite,
    packagesToWrite,
    sessionUuidsToDelete: [...sessionUuidsToDelete],
    packageUuidsToDelete: [...packageUuidsToDelete],
    folderUuidsToDelete: [...folderUuidsToDelete],
    changed,
  }
}
