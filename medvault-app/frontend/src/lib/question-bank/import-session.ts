import { packageQuestionBankFile } from './archive-readers'
import {
  questionBankPackageStorage,
} from './package-storage'
import {
  questionBankSessionRepository,
} from './repositories'
import type { QuestionBankSession } from './types'

export class DuplicateQuestionBankSessionError extends Error {
  constructor() {
    super('This question session is already in this folder.')
    this.name = 'DuplicateQuestionBankSessionError'
  }
}

export async function importQuestionBankSession(options: {
  file: File
  folderUuid: string
  title: string
}): Promise<QuestionBankSession> {
  const { file, folderUuid, title } = options

  if (!folderUuid) {
    throw new Error('Choose a Question Bank folder before importing.')
  }

  const normalizedTitle = title.trim()
  if (!normalizedTitle) {
    throw new Error('Enter a title for this question session.')
  }

  const packageBytes = await packageQuestionBankFile(file)
  const existing = await questionBankSessionRepository.getAll()

  const duplicate = existing.some(
    (session) =>
      session.folderUuid === folderUuid &&
      session.originalFileName === file.name &&
      session.fileSizeBytes === packageBytes.byteLength,
  )

  if (duplicate) {
    throw new DuplicateQuestionBankSessionError()
  }

  let storedPath: string | undefined

  try {
    storedPath =
      await questionBankPackageStorage.importSessionPackageBytes(
        packageBytes,
      )

    const session: QuestionBankSession = {
      uuid: questionBankSessionRepository.createUuid(),
      folderUuid,
      title: normalizedTitle,
      originalFileName: file.name,
      relativeFilePath: storedPath,
      fileSizeBytes: packageBytes.byteLength,
      importedAt: new Date().toISOString(),
    }

    await questionBankSessionRepository.save(session)
    storedPath = undefined

    return session
  } catch (error) {
    if (storedPath) {
      try {
        await questionBankPackageStorage.deleteSessionPackage(storedPath)
      } catch {
        // Preserve the original import error.
      }
    }

    throw error
  }
}
