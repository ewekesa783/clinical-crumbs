import JSZip from 'jszip'
import type {
  QuestionBankFolder,
  QuestionBankPackage,
  QuestionBankSession,
} from '../question-bank/types'
import { databasePromise } from '../sync/database'
import { downloadBlob } from './file-download'

interface StoredTaxonomyNode {
  uuid: string
  parentUuid?: string | null
  nodeType: 'subject' | 'system' | 'topic'
  title: string
  slug: string
  sortOrder: number
  [key: string]: unknown
}

interface StoredResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  fileSizeBytes?: number
  importedAt?: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
}

interface ResourceMetadata {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  fileSizeBytes: number
  importedAt: string
  format: 'pdf' | 'htmlLesson'
  archivePath: string
}

interface QuestionBankSessionMetadata {
  uuid: string
  folderUuid: string
  title: string
  originalFileName: string
  fileSizeBytes: number
  importedAt: string
  archivePath: string
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    toArrayBuffer(bytes),
  )

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function resourceBytes(resource: StoredResource): Promise<Uint8Array> {
  if (resource.format === 'pdf') {
    if (!(resource.content instanceof Blob)) {
      throw new Error(`PDF content is invalid: ${resource.title}`)
    }

    return new Uint8Array(await resource.content.arrayBuffer())
  }

  const html = resource.content instanceof Blob
    ? await resource.content.text()
    : resource.content

  if (
    typeof html !== 'string' ||
    !/<html[\s>]/i.test(html) ||
    !/<\/html\s*>/i.test(html)
  ) {
    throw new Error(`HTML lesson content is invalid: ${resource.title}`)
  }

  const lessonArchive = new JSZip()
  lessonArchive.file('index.html', html)

  const bytes = await lessonArchive.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })

  return bytes
}

function taxonomyForExport(node: StoredTaxonomyNode) {
  return {
    schemaVersion: node.schemaVersion ?? 1,
    uuid: node.uuid,
    parentUuid: node.parentUuid ?? null,
    path: node.path ?? node.uuid,
    depth: node.depth ?? 0,
    nodeType: node.nodeType,
    title: node.title,
    slug: node.slug,
    shortDescription: node.shortDescription ?? null,
    iconKey: node.iconKey ?? null,
    sortOrder: node.sortOrder,
    curriculumPackUuid: node.curriculumPackUuid ?? null,
    curriculumPackVersion: node.curriculumPackVersion ?? null,
    isUserCreated: node.isUserCreated === true,
    createdAt: node.createdAt ?? null,
    updatedAt: node.updatedAt ?? null,
  }
}

export interface CurriculumPackExportResult {
  taxonomyCount: number
  resourceCount: number
  questionBankFolderCount: number
  questionBankSessionCount: number
  fileName: string
}

export async function exportCurriculumPack(): Promise<CurriculumPackExportResult> {
  const db = await databasePromise

  const [
    storedTaxonomy,
    storedResources,
    folders,
    sessions,
    packages,
  ] = await Promise.all([
    db.getAll('taxonomy_nodes'),
    db.getAll('learning_resources'),
    db.getAll('question_bank_folders'),
    db.getAll('question_bank_sessions'),
    db.getAll('question_bank_packages'),
  ])

  const taxonomyNodes = (storedTaxonomy as StoredTaxonomyNode[])
    .map(taxonomyForExport)

  const archive = new JSZip()
  const contentVersion = new Date().toISOString()
  const resourceMetadata: ResourceMetadata[] = []
  const manifestResources: Array<{
    uuid: string
    archivePath: string
    fileSizeBytes: number
    sha256: string
  }> = []

  for (const resource of storedResources as StoredResource[]) {
    const bytes = await resourceBytes(resource)
    const extension = resource.format === 'pdf' ? 'pdf' : 'zip'
    const archivePath = `resources/${resource.uuid}.${extension}`

    archive.file(archivePath, toArrayBuffer(bytes))

    resourceMetadata.push({
      uuid: resource.uuid,
      topicUuid: resource.topicUuid,
      title: resource.title,
      originalFileName: resource.originalFileName,
      fileSizeBytes: bytes.byteLength,
      importedAt: resource.importedAt ?? new Date().toISOString(),
      format: resource.format,
      archivePath,
    })

    manifestResources.push({
      uuid: resource.uuid,
      archivePath,
      fileSizeBytes: bytes.byteLength,
      sha256: await sha256(bytes),
    })
  }

  archive.file(
    'curriculum-pack.json',
    JSON.stringify({ taxonomyNodes }, null, 2),
  )
  archive.file(
    'resources/metadata.json',
    JSON.stringify(resourceMetadata, null, 2),
  )
  archive.file(
    'content-manifest.json',
    JSON.stringify({
      contentVersion,
      resources: manifestResources,
    }, null, 2),
  )

  const questionBankFolders = folders as QuestionBankFolder[]
  const questionBankSessions = sessions as QuestionBankSession[]
  const questionBankPackages = packages as QuestionBankPackage[]

  if (questionBankFolders.length || questionBankSessions.length) {
    const folderUuids = new Set(
      questionBankFolders.map((folder) => folder.uuid),
    )
    const packageByUuid = new Map(
      questionBankPackages.map((pkg) => [pkg.uuid, pkg]),
    )

    const sessionMetadata: QuestionBankSessionMetadata[] = []

    for (const session of questionBankSessions) {
      if (!folderUuids.has(session.folderUuid)) {
        throw new Error(
          `Question Bank session references a missing folder: ${session.title}`,
        )
      }

      const questionPackage = packageByUuid.get(session.uuid)

      if (!questionPackage?.bytes) {
        throw new Error(
          `Question Bank package is missing: ${session.title}`,
        )
      }

      const bytes = new Uint8Array(questionPackage.bytes)
      const archivePath = `question-bank/files/${session.uuid}.zip`

      const packageArchive = await JSZip.loadAsync(
        toArrayBuffer(bytes),
      )

      if (
        !packageArchive.file('index.html') &&
        !packageArchive.file('preview/index.html')
      ) {
        throw new Error(
          `Question Bank package has no HTML entry point: ${session.title}`,
        )
      }

      archive.file(archivePath, toArrayBuffer(bytes))

      sessionMetadata.push({
        uuid: session.uuid,
        folderUuid: session.folderUuid,
        title: session.title,
        originalFileName: session.originalFileName,
        fileSizeBytes: bytes.byteLength,
        importedAt: session.importedAt,
        archivePath,
      })
    }

    archive.file(
      'question-bank/folders.json',
      JSON.stringify(
        questionBankFolders.map((folder) => ({
          ...folder,
          parentUuid: folder.parentUuid || null,
        })),
        null,
        2,
      ),
    )
    archive.file(
      'question-bank/sessions.json',
      JSON.stringify(sessionMetadata, null, 2),
    )
  }

  const blob = await archive.generateAsync({
    type: 'blob',
    mimeType: 'application/zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })

  const fileName =
    `clinical-crumbs-curriculum-pack-${contentVersion.replace(/[:.]/g, '-')}.zip`

  downloadBlob(blob, fileName)

  return {
    taxonomyCount: taxonomyNodes.length,
    resourceCount: resourceMetadata.length,
    questionBankFolderCount: questionBankFolders.length,
    questionBankSessionCount: questionBankSessions.length,
    fileName,
  }
}
