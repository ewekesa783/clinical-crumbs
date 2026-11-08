import { databasePromise } from '../sync/database'
import type { QuestionBankPackage } from './types'

const PACKAGES = 'question_bank_packages'
const MANAGED_PATH = 'question_bank/sessions'

function createUuid(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('Secure browser UUID generation is unavailable.')
  }

  return globalThis.crypto.randomUUID()
}

function packageUuidFromPath(relativeFilePath: string): string {
  const match = new RegExp(
    '^question_bank/sessions/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\\.zip$',
  ).exec(relativeFilePath)

  if (!match) {
    throw new Error(
      'Expected a path inside managed Question Bank session storage.',
    )
  }

  return match[1]
}

export class IndexedDbQuestionBankPackageStorage {
  async importSessionPackageBytes(bytes: Uint8Array): Promise<string> {
    if (bytes.byteLength === 0) {
      throw new Error('Question Bank session package cannot be empty.')
    }

    const uuid = createUuid()
    const database = await databasePromise

    const record: QuestionBankPackage = {
      uuid,
      bytes: bytes.slice().buffer as ArrayBuffer,
      importedAt: new Date().toISOString(),
    }

    await database.put(PACKAGES, record)

    return `${MANAGED_PATH}/${uuid}.zip`
  }

  async readSessionPackageBytes(
    relativeFilePath: string,
  ): Promise<Uint8Array> {
    const uuid = packageUuidFromPath(relativeFilePath)
    const database = await databasePromise
    const record = await database.get(PACKAGES, uuid) as
      | QuestionBankPackage
      | undefined

    if (!record?.bytes) {
      throw new Error('The stored Question Bank session package could not be found.')
    }

    return new Uint8Array(record.bytes)
  }

  async deleteSessionPackage(relativeFilePath: string): Promise<void> {
    const uuid = packageUuidFromPath(relativeFilePath)
    const database = await databasePromise
    await database.delete(PACKAGES, uuid)
  }
}

export const questionBankPackageStorage =
  new IndexedDbQuestionBankPackageStorage()
