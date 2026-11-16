import JSZip from 'jszip'
import { databasePromise } from '../sync/database'
import { downloadBlob, type SaveFileHandle } from './file-download'

interface StoredResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  fileSizeBytes?: number
  importedAt?: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
  [key: string]: unknown
}

interface StoredQuestionBankPackage {
  uuid: string
  bytes: ArrayBuffer
  importedAt: string
}

interface StoredQuestionBankSession {
  uuid: string
  folderUuid: string
  title: string
  originalFileName: string
  relativeFilePath: string
  fileSizeBytes: number
  importedAt: string
}

interface StoredQuestionBankFolder {
  uuid: string
}

interface StoredTaxonomyNode {
  uuid: string
  [key: string]: unknown
}

interface BackupPayloadMetadata {
  sha256: string
  sizeBytes: number
}

const BACKUP_FORMAT_VERSION = 1

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
}

function safeFileToken(value: string, description: string): string {
  if (
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value)
  ) {
    throw new Error(`Invalid ${description} identifier: ${value}`)
  }

  return value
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

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value, null, 2))
}

function taxonomyForCurriculumPack(node: StoredTaxonomyNode) {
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

async function resourceBytes(resource: StoredResource): Promise<Uint8Array> {
  if (resource.format === 'pdf') {
    if (!(resource.content instanceof Blob)) {
      throw new Error(`PDF content is invalid: ${resource.title}`)
    }

    const bytes = new Uint8Array(await resource.content.arrayBuffer())

    if (
      bytes.length < 5 ||
      bytes[0] !== 0x25 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x44 ||
      bytes[3] !== 0x46 ||
      bytes[4] !== 0x2d
    ) {
      throw new Error(`The stored PDF is invalid: ${resource.title}`)
    }

    if (
      typeof resource.fileSizeBytes === 'number' &&
      resource.fileSizeBytes !== bytes.byteLength
    ) {
      throw new Error(
        `PDF file size mismatch for "${resource.title}". No complete backup was created.`,
      )
    }

    return bytes
  }

  if (resource.format !== 'htmlLesson') {
    throw new Error(`Unsupported resource format: ${resource.uuid}`)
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

  return lessonArchive.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
}

function selectedPreferences(): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  if (typeof localStorage === 'undefined') {
    return values
  }

  const selectedKeys = new Set([
    'clinical-crumbs-theme',
    'clinical-crumbs-reading-preferences',
    'clinical-crumbs-library-layout',
    'appearance.themePreference',
    'reading.textSize',
    'pdf_reader_continuous_mode',
    'clinical_crumbs_starter_content_ledger_v1',
  ])

  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (!key) continue

      if (
        selectedKeys.has(key) ||
        key.startsWith('pdf_reader_last_page_') ||
        key.startsWith('reader.scrollOffset.') ||
        key.startsWith('clinical-crumbs-lesson-zoom-')
      ) {
        const rawValue = localStorage.getItem(key)
        if (rawValue === null) continue

        try {
          values[key] = JSON.parse(rawValue)
        } catch {
          values[key] = rawValue
        }
      }
    }
  } catch (error) {
    throw new Error(
      `Could not read the selected application preferences: ${String(error)}`,
    )
  }

  return values
}

export interface FullBackupExportResult {
  fileName: string
  fileCount: number
  resourceCount: number
  taxonomyCount: number
  questionBankFolderCount: number
  questionBankPaperCount: number
}

async function writeArchiveToDestination(
  archive: JSZip,
  fileName: string,
  saveDestination: SaveFileHandle | null,
): Promise<void> {
  if (!saveDestination) {
    const blob = await archive.generateAsync({
      type: 'blob',
      mimeType: 'application/zip',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    })

    await downloadBlob(blob, fileName)
    return
  }

  const writable = await saveDestination.createWritable()
  const stream = archive.generateInternalStream({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    streamFiles: true,
  })

  await new Promise<void>((resolve, reject) => {
    let settled = false

    const fail = async (error: unknown) => {
      if (settled) return
      settled = true

      try {
        await writable.abort?.()
      } catch {
        // Preserve the original error.
      }

      reject(error)
    }

    stream.on('data', (chunk: Uint8Array) => {
      stream.pause()
      void writable.write(chunk).then(
        () => {
          if (!settled) stream.resume()
        },
        (error: unknown) => {
          void fail(error)
        },
      )
    })

    stream.on('error', (error: Error) => {
      void fail(error)
    })

    stream.on('end', () => {
      void (async () => {
        try {
          await writable.close()
          if (settled) return
          settled = true
          resolve()
        } catch (error) {
          await fail(error)
        }
      })()
    })

    stream.resume()
  })
}

export async function exportFullLibraryBackup(
  fileName: string,
  saveDestination: SaveFileHandle | null,
): Promise<FullBackupExportResult> {
  try {
    const db = await databasePromise

    const [
      storedTaxonomy,
      storedResources,
      bookmarks,
      history,
      questionBankFolders,
      questionBankSessions,
      questionBankPackages,
    ] = await Promise.all([
      db.getAll('taxonomy_nodes'),
      db.getAll('learning_resources'),
      db.getAll('bookmarks'),
      db.getAll('reading_history'),
      db.getAll('question_bank_folders'),
      db.getAll('question_bank_sessions'),
      db.getAll('question_bank_packages'),
    ])

    const taxonomy = storedTaxonomy as StoredTaxonomyNode[]
    const resources = storedResources as StoredResource[]
    const folders = questionBankFolders as StoredQuestionBankFolder[]
    const sessions = questionBankSessions as StoredQuestionBankSession[]
    const packages = questionBankPackages as StoredQuestionBankPackage[]

    const payloads = new Map<string, Uint8Array>()

    function addJson(path: string, value: unknown): void {
      payloads.set(path, jsonBytes(value))
    }

    // Flutter-compatible database snapshot paths.
    addJson('database/taxonomy.json', taxonomy)
    addJson('database/notes.json', [])
    addJson('database/citations.json', [])

    // Personal data and selected preferences, following the Flutter layout.
    addJson('personal-data/bookmarks.json', bookmarks)
    addJson('personal-data/history.json', history)
    addJson('personal-data/preferences.json', selectedPreferences())

    // Curriculum pack metadata is generated from the same taxonomy records.
    addJson(
      'curriculum-pack.json',
      { taxonomyNodes: taxonomy.map(taxonomyForCurriculumPack) },
    )

    const resourceMetadata: Array<Record<string, unknown>> = []

    for (const resource of resources) {
      const uuid = safeFileToken(resource.uuid, 'resource')
      const bytes = await resourceBytes(resource)
      const isHtmlLesson = resource.format === 'htmlLesson'
      const archivePath = isHtmlLesson
        ? `resources/html_lessons/${uuid}.zip`
        : `resources/pdfs/${uuid}.pdf`

      payloads.set(archivePath, bytes)

      const { content: _content, ...metadata } = resource
      resourceMetadata.push({
        ...metadata,
        fileSizeBytes: bytes.byteLength,
        format: resource.format,
        archivePath,
      })
    }

    addJson('resources/metadata.json', resourceMetadata)

    // Question Bank metadata and original imported ZIP files.
    // Session UUIDs identify metadata; package UUIDs are embedded in relativeFilePath.
    const folderUuids = new Set(folders.map((folder) => folder.uuid))
    const packageByUuid = new Map(
      packages.map((item) => [item.uuid, item]),
    )
    const sessionByPackageUuid = new Map<
      string,
      StoredQuestionBankSession
    >()

    if (packageByUuid.size !== packages.length) {
      throw new Error('Duplicate Question Bank package identifiers were found.')
    }

    for (const session of sessions) {
      if (!folderUuids.has(session.folderUuid)) {
        throw new Error(
          `Question Bank paper "${session.title}" references a missing folder. The backup was not created.`,
        )
      }

      const match =
        /^question_bank\/sessions\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.zip$/.exec(
          session.relativeFilePath,
        )

      if (!match) {
        throw new Error(
          `Question Bank paper "${session.title}" has an invalid stored package path. The backup was not created.`,
        )
      }

      const packageUuid = match[1]

      if (sessionByPackageUuid.has(packageUuid)) {
        throw new Error(
          `Multiple Question Bank papers reference the same stored package. The backup was not created.`,
        )
      }

      if (!packageByUuid.has(packageUuid)) {
        throw new Error(
          `Question Bank paper "${session.title}" has no stored package. The backup was not created.`,
        )
      }

      sessionByPackageUuid.set(packageUuid, session)
    }

    const sessionMetadata: Array<Record<string, unknown>> = []

    for (const stored of packages) {
      const uuid = safeFileToken(stored.uuid, 'Question Bank package')
      const session = sessionByPackageUuid.get(uuid)

      if (!session) {
        throw new Error(
          `Question Bank package "${uuid}" has no paper metadata. The backup was not created.`,
        )
      }

      const bytes = new Uint8Array(stored.bytes)

      if (
        bytes.byteLength === 0 ||
        session.fileSizeBytes !== bytes.byteLength
      ) {
        throw new Error(
          `Question Bank paper file size mismatch for "${session.title}". The backup was not created.`,
        )
      }

      const packageArchive = await JSZip.loadAsync(toArrayBuffer(bytes))
      if (
        !packageArchive.file('index.html') &&
        !packageArchive.file('preview/index.html')
      ) {
        throw new Error(
          `Question Bank package "${session.title}" has no HTML entry point. The backup was not created.`,
        )
      }

      const archivePath = `question-bank/files/${uuid}.zip`
      payloads.set(archivePath, bytes)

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

    addJson('question-bank/folders.json', folders)
    addJson('question-bank/sessions.json', sessionMetadata)

    const createdAt = new Date().toISOString()
    const manifestPayloads: Record<string, BackupPayloadMetadata> = {}

    for (const [path, bytes] of payloads.entries()) {
      manifestPayloads[path] = {
        sha256: await sha256(bytes),
        sizeBytes: bytes.byteLength,
      }
    }

    const manifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt,
      payloads: manifestPayloads,
    }

    const archive = new JSZip()

    for (const [path, bytes] of payloads.entries()) {
      archive.file(path, toArrayBuffer(bytes))
    }

    archive.file(
      'backup-manifest.json',
      JSON.stringify(manifest, null, 2),
    )

    await writeArchiveToDestination(archive, fileName, saveDestination)

    return {
      fileName,
      fileCount: payloads.size,
      resourceCount: resources.length,
      taxonomyCount: taxonomy.length,
      questionBankFolderCount: folders.length,
      questionBankPaperCount: sessions.length,
    }
  } catch (error) {
    throw new Error(
      `Could not create the full-library ZIP backup. Details: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}
