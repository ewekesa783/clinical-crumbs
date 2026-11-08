export interface QuestionBankFolder {
  uuid: string
  parentUuid: string | null
  name: string
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface QuestionBankSession {
  uuid: string
  folderUuid: string
  title: string
  originalFileName: string
  relativeFilePath: string
  fileSizeBytes: number
  importedAt: string
}

export interface QuestionBankPackage {
  uuid: string
  bytes: ArrayBuffer
  importedAt: string
}
