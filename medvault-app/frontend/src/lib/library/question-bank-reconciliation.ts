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
  sessionUuidReplacements: Array<{ from: string; to: string }>
  packageUuidsToDelete: string[]
  folderUuidsToDelete: string[]
  folderUuidReplacements: Array<{ from: string; to: string }>
  changed: boolean
}

function sameFolder(
  existing: QuestionBankFolder,
  incoming: QuestionBankFolder,
): boolean {
  return (
    existing.uuid === incoming.uuid &&
    (existing.parentUuid || null) === (incoming.parentUuid || null) &&
    existing.name === incoming.name &&
    existing.sortOrder === incoming.sortOrder &&
    existing.createdAt === incoming.createdAt &&
    existing.updatedAt === incoming.updatedAt
  )
}

function sameSession(
  existing: QuestionBankSession,
  incoming: QuestionBankSession,
): boolean {
  return (
    existing.uuid === incoming.uuid &&
    existing.folderUuid === incoming.folderUuid &&
    existing.title === incoming.title &&
    existing.originalFileName === incoming.originalFileName &&
    existing.relativeFilePath === incoming.relativeFilePath &&
    existing.fileSizeBytes === incoming.fileSizeBytes &&
    existing.importedAt === incoming.importedAt
  )
}

function sameBytes(left: ArrayBuffer, right: ArrayBuffer): boolean {
  if (left.byteLength !== right.byteLength) return false

  const a = new Uint8Array(left)
  const b = new Uint8Array(right)

  return a.every((value, index) => value === b[index])
}

export function createQuestionBankReconciliationPlan(
  existingFolders: QuestionBankFolder[],
  existingSessions: QuestionBankSession[],
  existingPackages: QuestionBankPackage[],
  incomingFolders: QuestionBankFolder[],
  incomingSessions: QuestionBankSession[],
  incomingPackages: QuestionBankPackage[],
  allowRevision = false,
): QuestionBankReconciliationPlan {
  const existingFoldersByUuid = new Map(
    existingFolders.map((folder) => [folder.uuid, folder]),
  )
  const existingSessionsByUuid = new Map(
    existingSessions.map((session) => [session.uuid, session]),
  )
  const existingPackagesByUuid = new Map(
    existingPackages.map((item) => [item.uuid, item]),
  )
  const incomingFoldersByUuid = new Map(
    incomingFolders.map((folder) => [folder.uuid, folder]),
  )
  const incomingPackagesByUuid = new Map(
    incomingPackages.map((item) => [item.uuid, item]),
  )

  if (
    incomingPackages.length !== incomingSessions.length ||
    incomingPackagesByUuid.size !== incomingPackages.length
  ) {
    throw new Error('Question Bank package metadata is incomplete or duplicated.')
  }

  for (const folder of incomingFolders) {
    const existing = existingFoldersByUuid.get(folder.uuid)

    if (existing && !sameFolder(existing, folder)) {
      throw new Error(
        `The Question Bank folder "${folder.name}" conflicts with an existing folder using the same ID. Existing content was preserved.`,
      )
    }

    if (
      folder.parentUuid &&
      !incomingFoldersByUuid.has(folder.parentUuid) &&
      !existingFoldersByUuid.has(folder.parentUuid)
    ) {
      throw new Error(
        `Question Bank folder "${folder.name}" references a missing parent folder.`,
      )
    }
  }

  const foldersToWrite = incomingFolders.filter(
    (folder) => !existingFoldersByUuid.has(folder.uuid),
  )

  const sessionsToWrite: QuestionBankSession[] = []
  const packagesToWrite: QuestionBankPackage[] = []

  for (const incoming of incomingSessions) {
    if (
      !incomingFoldersByUuid.has(incoming.folderUuid) &&
      !existingFoldersByUuid.has(incoming.folderUuid)
    ) {
      throw new Error(
        `Question Bank session "${incoming.title}" references a missing folder.`,
      )
    }

    const incomingPackage = incomingPackagesByUuid.get(incoming.uuid)

    if (!incomingPackage) {
      throw new Error(`Missing Question Bank package: ${incoming.title}`)
    }

    const existingSession = existingSessionsByUuid.get(incoming.uuid)
    const existingPackage = existingPackagesByUuid.get(incoming.uuid)

    const sessionRevised =
      existingSession !== undefined && !sameSession(existingSession, incoming)

    if (sessionRevised && !allowRevision) {
      throw new Error(
        `The Question Bank paper "${incoming.title}" conflicts with an existing paper using the same ID. Existing paper and answers were preserved.`,
      )
    }

    const packageRevised =
      existingPackage !== undefined &&
      !sameBytes(existingPackage.bytes, incomingPackage.bytes)

    if (packageRevised && !allowRevision) {
      throw new Error(
        `The Question Bank package "${incoming.title}" conflicts with an existing package using the same ID. Existing package and answers were preserved.`,
      )
    }

    // A published paper that changed keeps its ID: its file and details are replaced in
    // place, so the person's answers and position stay attached to it.
    if (!existingPackage || packageRevised) {
      packagesToWrite.push(incomingPackage)
    }

    if (!existingSession || sessionRevised) {
      sessionsToWrite.push({
        ...incoming,
        relativeFilePath: `question_bank/sessions/${incoming.uuid}.zip`,
      })
    }
  }

  return {
    foldersToWrite,
    sessionsToWrite,
    packagesToWrite,
    sessionUuidsToDelete: [],
    sessionUuidReplacements: [],
    packageUuidsToDelete: [],
    folderUuidsToDelete: [],
    folderUuidReplacements: [],
    changed:
      foldersToWrite.length > 0 ||
      sessionsToWrite.length > 0 ||
      packagesToWrite.length > 0,
  }
}
