import { databasePromise } from '../sync/database'
import type {
  QuestionBankFolder,
  QuestionBankSession,
} from './types'

const FOLDERS = 'question_bank_folders'
const SESSIONS = 'question_bank_sessions'

// IndexedDB cannot index null. Root folders use an empty parent key.
function folderFromRecord(record: QuestionBankFolder): QuestionBankFolder {
  return { ...record, parentUuid: record.parentUuid || null }
}

function requireUuidSupport(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('Secure browser UUID generation is unavailable.')
  }

  return globalThis.crypto.randomUUID()
}

export class IndexedDbQuestionBankFolderRepository {
  async save(folder: QuestionBankFolder): Promise<void> {
    const database = await databasePromise
    await database.put(FOLDERS, {
      ...folder,
      parentUuid: folder.parentUuid ?? '',
    })
  }

  async getByUuid(uuid: string): Promise<QuestionBankFolder | undefined> {
    const database = await databasePromise
    const record = await database.get(FOLDERS, uuid) as
      | QuestionBankFolder
      | undefined
    return record ? folderFromRecord(record) : undefined
  }

  async getChildren(
    parentUuid: string | null,
  ): Promise<QuestionBankFolder[]> {
    const database = await databasePromise
    const folders = await database.getAllFromIndex(
      FOLDERS,
      'by_parent',
      parentUuid ?? '',
    )

    return folders.map(folderFromRecord).sort((a: QuestionBankFolder, b: QuestionBankFolder) => {
      const order = a.sortOrder - b.sortOrder
      return order || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    })
  }

  async getAll(): Promise<QuestionBankFolder[]> {
    const database = await databasePromise
    const folders = await database.getAll(FOLDERS) as QuestionBankFolder[]
    return folders.map(folderFromRecord)
  }

  async deleteByUuid(uuid: string): Promise<void> {
    const database = await databasePromise
    await database.delete(FOLDERS, uuid)
  }

  createUuid(): string {
    return requireUuidSupport()
  }
}

export class IndexedDbQuestionBankSessionRepository {
  async save(session: QuestionBankSession): Promise<void> {
    const database = await databasePromise

    const existing = await database.getAllFromIndex(
      SESSIONS,
      'by_folder',
      session.folderUuid,
    )

    const duplicatePath = existing.find(
      (item: QuestionBankSession) =>
        item.uuid !== session.uuid &&
        item.relativeFilePath === session.relativeFilePath,
    )

    if (duplicatePath) {
      throw new Error('A Question Bank session already uses this package path.')
    }

    await database.put(SESSIONS, session)
  }

  async getByUuid(uuid: string): Promise<QuestionBankSession | undefined> {
    const database = await databasePromise
    return database.get(SESSIONS, uuid)
  }

  async getByFolderUuid(folderUuid: string): Promise<QuestionBankSession[]> {
    const database = await databasePromise
    const sessions = await database.getAllFromIndex(
      SESSIONS,
      'by_folder',
      folderUuid,
    )

    return sessions.sort((a: QuestionBankSession, b: QuestionBankSession) =>
      a.title.localeCompare(b.title),
    )
  }

  async getAll(): Promise<QuestionBankSession[]> {
    const database = await databasePromise
    return database.getAll(SESSIONS)
  }

  async deleteByUuid(uuid: string): Promise<void> {
    const database = await databasePromise
    await database.delete(SESSIONS, uuid)
  }

  createUuid(): string {
    return requireUuidSupport()
  }
}

export const questionBankFolderRepository =
  new IndexedDbQuestionBankFolderRepository()

export const questionBankSessionRepository =
  new IndexedDbQuestionBankSessionRepository()
