import JSZip from 'jszip'
import {
  createStarterResourceReplacementPlan,
  hasStarterResourceReplacements,
} from './starter-library-replacement'
import {
  createQuestionBankReconciliationPlan,
} from './question-bank-reconciliation'
import { databasePromise } from '../sync/database'
import { getAllLessonProgress } from '../question-bank/lesson-progress'
import { isAdminBuild } from '../admin/admin-mode'
import { planTaxonomyRetirement } from './taxonomy-retirement'
import { validateOsceCurriculumPackage } from '../osce/archive-readers'
import type { OsceAssetRecord, OsceManifest, OscePackageRecord } from '../osce/types'
import type {
  QuestionBankFolder,
  QuestionBankPackage,
  QuestionBankSession,
} from '../question-bank/types'

interface TaxonomyNode {
  uuid: string
  parentUuid?: string
  nodeType: 'subject' | 'system' | 'topic'
  title: string
  slug: string
  sortOrder: number
  [key: string]: unknown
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

interface CurriculumPack {
  taxonomyNodes: TaxonomyNode[]
}

interface OscePackageManifestEntry {
  uuid: string
  packageId: string
  packageVersion: string
  packageName: string
  originalFileName: string
  importedAt: string
  manifest: OsceManifest | null
  archivePath: string
  fileSizeBytes: number
  sha256: string
}

interface OsceAssetManifestEntry {
  packageUuid: string
  path: string
  mimeType: string
  archivePath: string
  fileSizeBytes: number
  sha256: string
}

interface ContentManifest {
  contentVersion: string | number
  resources: Array<{
    uuid: string
    archivePath: string
    fileSizeBytes: number
    sha256: string
  }>
  oscePackages?: OscePackageManifestEntry[]
  osceAssets?: OsceAssetManifestEntry[]
}

interface PreparedOsceContent {
  packages: OscePackageRecord[]
  assets: OsceAssetRecord[]
}

export interface StarterLibraryImportResult {
  imported: boolean
  contentVersion: string
  taxonomyCount: number
  resourceCount: number
  questionBankFolderCount: number
  questionBankSessionCount: number
}

function compareContentVersions(left: unknown, right: unknown): number {
  const parse = (value: unknown) =>
    String(value).split('.').map((part) => Number(part))

  const leftParts = parse(left)
  const rightParts = parse(right)
  const length = Math.max(leftParts.length, rightParts.length)

  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0
    const rightPart = rightParts[index] ?? 0

    if (leftPart !== rightPart) return leftPart - rightPart
  }

  return 0
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const OSCE_ASSET_MIME_TYPES: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
}

function canonicalizeContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeContent)

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalizeContent(entry)]),
    )
  }

  return value
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', buffer)

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function validateOsceAssetPath(path: string, mimeType: string): void {
  if (
    !path ||
    path.startsWith('/') ||
    path.includes('\\\\') ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    (!path.startsWith('assets/') && !path.startsWith('experiences/'))
  ) {
    throw new Error(`The OSCE asset path is unsafe: ${path}`)
  }

  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  const expectedMimeType = OSCE_ASSET_MIME_TYPES[extension]

  if (!expectedMimeType || mimeType !== expectedMimeType) {
    throw new Error(`The OSCE asset type or MIME type is invalid: ${path}`)
  }

  if (
    path.startsWith('experiences/') &&
    !['html', 'htm', 'css', 'js', 'mjs'].includes(extension)
  ) {
    throw new Error(`Unsupported file type in OSCE experiences: ${path}`)
  }
}

async function prepareOsceContent(
  archive: JSZip,
  manifest: ContentManifest,
): Promise<PreparedOsceContent> {
  const packageEntries = manifest.oscePackages ?? []
  const assetEntries = manifest.osceAssets ?? []

  if (!Array.isArray(packageEntries) || !Array.isArray(assetEntries)) {
    throw new Error('The starter OSCE metadata is invalid.')
  }

  if (packageEntries.length === 0 && assetEntries.length > 0) {
    throw new Error('OSCE assets were supplied without OSCE packages.')
  }

  if (packageEntries.length === 0) {
    return { packages: [], assets: [] }
  }

  const packagesFile = archive.file('osce/packages.json')
  const assetsFile = archive.file('osce/assets.json')

  if (!packagesFile || !assetsFile) {
    throw new Error('The starter library is missing OSCE package or asset metadata.')
  }

  const [packagesMetadataText, assetsMetadataText] = await Promise.all([
    packagesFile.async('text'),
    assetsFile.async('text'),
  ])

  const packagesMetadata: unknown = JSON.parse(packagesMetadataText)
  const assetsMetadata: unknown = JSON.parse(assetsMetadataText)

  if (
    !Array.isArray(packagesMetadata) ||
    !Array.isArray(assetsMetadata) ||
    JSON.stringify(canonicalizeContent(packagesMetadata)) !==
      JSON.stringify(canonicalizeContent(packageEntries)) ||
    JSON.stringify(canonicalizeContent(assetsMetadata)) !==
      JSON.stringify(canonicalizeContent(assetEntries))
  ) {
    throw new Error('The OSCE archive metadata does not match the content manifest.')
  }

  const packageUuids = new Set<string>()
  const packageIdentities = new Set<string>()
  const preparedPackages: OscePackageRecord[] = []

  for (const entry of packageEntries) {
    if (
      !entry ||
      !UUID_PATTERN.test(entry.uuid) ||
      !entry.packageId?.trim() ||
      !entry.packageVersion?.trim() ||
      !entry.packageName?.trim() ||
      !entry.originalFileName?.trim() ||
      !entry.importedAt?.trim() ||
      entry.archivePath !== `osce/packages/${entry.uuid}.json` ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes < 1 ||
      !/^[a-f0-9]{64}$/i.test(entry.sha256) ||
      packageUuids.has(entry.uuid.toLowerCase())
    ) {
      throw new Error('The starter OSCE package metadata is invalid.')
    }

    const identity = `${entry.packageId}::${entry.packageVersion}`
    if (packageIdentities.has(identity)) {
      throw new Error(`Duplicate OSCE package identity: ${identity}`)
    }

    packageUuids.add(entry.uuid.toLowerCase())
    packageIdentities.add(identity)

    const archivedFile = archive.file(entry.archivePath)
    if (!archivedFile) {
      throw new Error(`Missing OSCE curriculum package: ${entry.packageName}`)
    }

    const bytes = await archivedFile.async('uint8array')
    if (
      bytes.byteLength !== entry.fileSizeBytes ||
      (await sha256Hex(bytes)).toLowerCase() !== entry.sha256.toLowerCase()
    ) {
      throw new Error(`OSCE curriculum package integrity check failed: ${entry.packageName}`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      throw new Error(`OSCE curriculum JSON is invalid: ${entry.packageName}`)
    }

    const curriculum = validateOsceCurriculumPackage(parsed)

    if (
      curriculum.packageId !== entry.packageId ||
      curriculum.packageVersion !== entry.packageVersion ||
      curriculum.packageName !== entry.packageName
    ) {
      throw new Error(`OSCE curriculum metadata does not match: ${entry.packageName}`)
    }

    let packageManifest: OsceManifest | null = null
    if (entry.manifest !== null) {
      const candidate = entry.manifest
      if (
        !candidate ||
        candidate.packageId !== curriculum.packageId ||
        candidate.packageVersion !== curriculum.packageVersion ||
        candidate.format !== curriculum.format ||
        candidate.formatVersion !== curriculum.formatVersion ||
        !candidate.entry?.trim() ||
        candidate.entry.startsWith('/') ||
        candidate.entry.includes('\\\\') ||
        candidate.entry.split('/').some(
          (part) => !part || part === '.' || part === '..',
        )
      ) {
        throw new Error(`OSCE ZIP manifest metadata is invalid: ${entry.packageName}`)
      }
      packageManifest = candidate
    }

    preparedPackages.push({
      uuid: entry.uuid,
      packageId: entry.packageId,
      packageVersion: entry.packageVersion,
      packageName: entry.packageName,
      originalFileName: entry.originalFileName,
      curriculumJson: JSON.stringify(curriculum),
      manifest: packageManifest,
      importedAt: entry.importedAt,
    })
  }

  const assetPaths = new Set<string>()
  const assetCounts = new Map<string, number>()
  const assetTotals = new Map<string, number>()
  const preparedAssets: OsceAssetRecord[] = []

  for (const entry of assetEntries) {
    if (
      !entry ||
      !UUID_PATTERN.test(entry.packageUuid) ||
      !packageUuids.has(entry.packageUuid.toLowerCase()) ||
      typeof entry.path !== 'string' ||
      typeof entry.mimeType !== 'string' ||
      entry.archivePath !== `osce/assets/${entry.packageUuid}/${entry.path}` ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes < 1 ||
      entry.fileSizeBytes > 8 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/i.test(entry.sha256)
    ) {
      throw new Error('The starter OSCE asset metadata is invalid.')
    }

    validateOsceAssetPath(entry.path, entry.mimeType)

    const assetKey = `${entry.packageUuid.toLowerCase()}::${entry.path}`
    if (assetPaths.has(assetKey)) {
      throw new Error(`Duplicate OSCE asset path: ${entry.path}`)
    }
    assetPaths.add(assetKey)

    const count = (assetCounts.get(entry.packageUuid) ?? 0) + 1
    const total = (assetTotals.get(entry.packageUuid) ?? 0) + entry.fileSizeBytes
    if (count > 40 || total > 30 * 1024 * 1024) {
      throw new Error(`OSCE package asset limits exceeded: ${entry.packageUuid}`)
    }
    assetCounts.set(entry.packageUuid, count)
    assetTotals.set(entry.packageUuid, total)

    const archivedFile = archive.file(entry.archivePath)
    if (!archivedFile) {
      throw new Error(`Missing OSCE asset: ${entry.path}`)
    }

    const bytes = await archivedFile.async('uint8array')
    if (
      bytes.byteLength !== entry.fileSizeBytes ||
      (await sha256Hex(bytes)).toLowerCase() !== entry.sha256.toLowerCase()
    ) {
      throw new Error(`OSCE asset integrity check failed: ${entry.path}`)
    }

    const blobBuffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(blobBuffer).set(bytes)
    const blob = new Blob([blobBuffer], { type: entry.mimeType })
    preparedAssets.push({
      key: `${entry.packageUuid}::${entry.path}`,
      packageUuid: entry.packageUuid,
      path: entry.path,
      blob,
      mimeType: entry.mimeType,
    })
  }

  return {
    packages: preparedPackages,
    assets: preparedAssets,
  }
}

function validateQuestionBankFolders(
  folders: QuestionBankFolder[],
): void {
  const folderUuids = new Set<string>()

  for (const folder of folders) {
    if (
      !UUID_PATTERN.test(folder.uuid) ||
      !folder.name?.trim() ||
      !Number.isInteger(folder.sortOrder) ||
      !folder.createdAt ||
      !folder.updatedAt ||
      folderUuids.has(folder.uuid)
    ) {
      throw new Error('The starter Question Bank folder metadata is invalid.')
    }

    folderUuids.add(folder.uuid)
  }

  for (const folder of folders) {
    if (folder.parentUuid !== null) {
      if (
        !folder.parentUuid ||
        !folderUuids.has(folder.parentUuid) ||
        folder.parentUuid === folder.uuid
      ) {
        throw new Error(
          `Invalid parent folder reference: ${folder.name}`,
        )
      }
    }

    const visited = new Set<string>([folder.uuid])
    let parentUuid = folder.parentUuid

    while (parentUuid !== null) {
      if (visited.has(parentUuid)) {
        throw new Error('The starter Question Bank folders contain a cycle.')
      }

      visited.add(parentUuid)
      parentUuid =
        folders.find((candidate) => candidate.uuid === parentUuid)
          ?.parentUuid ?? null
    }
  }
}

export async function prepareQuestionBank(
  archive: JSZip,
): Promise<{
  folders: QuestionBankFolder[]
  sessions: QuestionBankSession[]
  packages: QuestionBankPackage[]
}> {
  const foldersFile = archive.file('question-bank/folders.json')
  const sessionsFile = archive.file('question-bank/sessions.json')

  if (!foldersFile && !sessionsFile) {
    return { folders: [], sessions: [], packages: [] }
  }

  if (!foldersFile || !sessionsFile) {
    throw new Error(
      'The starter library has incomplete Question Bank metadata.',
    )
  }

  const [foldersText, sessionsText] = await Promise.all([
    foldersFile.async('text'),
    sessionsFile.async('text'),
  ])

  const folders = JSON.parse(foldersText) as QuestionBankFolder[]
  const sessionMetadata = JSON.parse(
    sessionsText,
  ) as QuestionBankSessionMetadata[]

  if (!Array.isArray(folders) || !Array.isArray(sessionMetadata)) {
    throw new Error('The starter Question Bank metadata is invalid.')
  }

  validateQuestionBankFolders(folders)

  const folderUuids = new Set(folders.map((folder) => folder.uuid))
  const sessionUuids = new Set<string>()

  const prepared = await Promise.all(
    sessionMetadata.map(async (session) => {
      if (
        !UUID_PATTERN.test(session.uuid) ||
        !folderUuids.has(session.folderUuid) ||
        !session.title?.trim() ||
        !session.originalFileName?.trim() ||
        !Number.isInteger(session.fileSizeBytes) ||
        session.fileSizeBytes <= 0 ||
        !session.importedAt ||
        session.archivePath !==
          `question-bank/files/${session.uuid}.zip` ||
        sessionUuids.has(session.uuid)
      ) {
        throw new Error(
          `Invalid starter Question Bank session metadata: ${session.title}`,
        )
      }

      sessionUuids.add(session.uuid)

      const archivedFile = archive.file(session.archivePath)

      if (!archivedFile) {
        throw new Error(
          `Missing starter Question Bank package: ${session.title}`,
        )
      }

      const bytes = await archivedFile.async('uint8array')

      if (bytes.byteLength !== session.fileSizeBytes) {
        throw new Error(
          `Question Bank package size mismatch: ${session.title}`,
        )
      }

      const packageBuffer = bytes.slice().buffer as ArrayBuffer
      const sessionArchive = await JSZip.loadAsync(packageBuffer)

      if (
        !sessionArchive.file('index.html') &&
        !sessionArchive.file('preview/index.html')
      ) {
        throw new Error(
          `Question Bank package has no HTML entry point: ${session.title}`,
        )
      }

      const relativeFilePath =
        `question_bank/sessions/${session.uuid}.zip`

      const restoredSession: QuestionBankSession = {
        uuid: session.uuid,
        folderUuid: session.folderUuid,
        title: session.title,
        originalFileName: session.originalFileName,
        relativeFilePath,
        fileSizeBytes: session.fileSizeBytes,
        importedAt: session.importedAt,
      }

      const restoredPackage: QuestionBankPackage = {
        uuid: session.uuid,
        bytes: packageBuffer,
        importedAt: session.importedAt,
      }

      return {
        session: restoredSession,
        package: restoredPackage,
      }
    }),
  )

  return {
    folders,
    sessions: prepared.map((item) => item.session),
    packages: prepared.map((item) => item.package),
  }
}

export async function installStarterLibrary(
  archiveUrl: string,
): Promise<StarterLibraryImportResult> {
  const response = await fetch(archiveUrl)

  if (!response.ok) {
    throw new Error(`Could not download the starter library (${response.status}).`)
  }

  return installStarterLibraryFromArchive(await response.arrayBuffer())
}

async function installStarterLibraryFromArchiveUnlocked(
  archiveBytes: ArrayBuffer,
  expectedManifest?: Record<string, unknown>,
): Promise<StarterLibraryImportResult> {
  const archive = await JSZip.loadAsync(archiveBytes)

  const curriculumFile = archive.file('curriculum-pack.json')
  const metadataFile = archive.file('resources/metadata.json')
  const manifestFile = archive.file('content-manifest.json')

  if (!curriculumFile || !metadataFile || !manifestFile) {
    throw new Error('The starter library archive is missing required metadata.')
  }

  const [curriculumText, metadataText, manifestText] = await Promise.all([
    curriculumFile.async('text'),
    metadataFile.async('text'),
    manifestFile.async('text'),
  ])

  const curriculum = JSON.parse(curriculumText) as CurriculumPack
  const resources = JSON.parse(metadataText) as ResourceMetadata[]
  const manifest = JSON.parse(manifestText) as ContentManifest

  if (expectedManifest) {
    const canonicalize = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.map(canonicalize)
      }

      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, entry]) => [key, canonicalize(entry)]),
        )
      }

      return value
    }

    if (
      JSON.stringify(canonicalize(manifest)) !==
      JSON.stringify(canonicalize(expectedManifest))
    ) {
      throw new Error(
        'The content archive manifest does not match the published release.',
      )
    }
  }

  if (
    !Array.isArray(curriculum.taxonomyNodes) ||
    !Array.isArray(resources) ||
    !manifest.contentVersion
  ) {
    throw new Error('The starter library metadata is invalid.')
  }

  const questionBank = await prepareQuestionBank(archive)
  const preparedOsce = await prepareOsceContent(archive, manifest)
  const db = await databasePromise
  const installed = await db.get('library_meta', 'starterContentVersion')

  if (
    installed?.value &&
    compareContentVersions(manifest.contentVersion, installed.value) < 0
  ) {
    return {
      imported: false,
      contentVersion: String(installed.value),
      taxonomyCount: 0,
      resourceCount: 0,
      questionBankFolderCount: 0,
      questionBankSessionCount: 0,
    }
  }

  const [
    installedFolders,
    installedSessions,
    installedPackages,
  ] = await Promise.all([
    db.getAll('question_bank_folders'),
    db.getAll('question_bank_sessions'),
    db.getAll('question_bank_packages'),
  ])

  const [installedOscePackages, installedOsceAssets] = await Promise.all([
    db.getAll('osce_packages'),
    db.getAll('osce_assets'),
  ])

  const installedOsceByIdentity = new Map(
    installedOscePackages.map((record) => [
      `${record.packageId}::${record.packageVersion}`,
      record,
    ]),
  )
  const installedOsceByUuid = new Map(
    installedOscePackages.map((record) => [record.uuid.toLowerCase(), record]),
  )

  const osceUuidMap = new Map<string, string>()
  const oscePackagesToWrite: OscePackageRecord[] = []

  for (const incoming of preparedOsce.packages) {
    const identity = `${incoming.packageId}::${incoming.packageVersion}`
    const existingByIdentity = installedOsceByIdentity.get(identity)
    const existingByUuid = installedOsceByUuid.get(incoming.uuid.toLowerCase())

    if (!existingByIdentity && existingByUuid && (
      existingByUuid.packageId !== incoming.packageId ||
      existingByUuid.packageVersion !== incoming.packageVersion
    )) {
      throw new Error(
        `OSCE package UUID conflicts with an installed package: ${incoming.packageName}`,
      )
    }

    const retainedUuid = existingByIdentity?.uuid ?? incoming.uuid
    osceUuidMap.set(incoming.uuid.toLowerCase(), retainedUuid)
    oscePackagesToWrite.push({ ...incoming, uuid: retainedUuid })
  }

  const osceAssetsToWrite: OsceAssetRecord[] = preparedOsce.assets.map(
    (asset) => {
      const retainedUuid = osceUuidMap.get(asset.packageUuid.toLowerCase())
      if (!retainedUuid) {
        throw new Error(`OSCE asset has no matching package: ${asset.path}`)
      }

      return {
        ...asset,
        key: `${retainedUuid}::${asset.path}`,
        packageUuid: retainedUuid,
      }
    },
  )

  const incomingOscePackageUuids = new Set(
    oscePackagesToWrite.map((record) => record.uuid),
  )

  const questionBankPlan = createQuestionBankReconciliationPlan(
    installedFolders.map((folder) => ({
      ...folder,
      parentUuid: folder.parentUuid || null,
    })),
    installedSessions,
    installedPackages,
    questionBank.folders,
    questionBank.sessions,
    questionBank.packages,
    !isAdminBuild,
  )

  if (installed?.value === String(manifest.contentVersion)) {
    const [installedNodes, installedResources] = await Promise.all([
      db.getAll('taxonomy_nodes'),
      db.getAll('learning_resources'),
    ])

    const nodesByUuid = new Map(installedNodes.map((record) => [record.uuid, record]))
    const resourcesByUuid = new Map(installedResources.map((record) => [record.uuid, record]))
    const foldersByUuid = new Map(installedFolders.map((record) => [record.uuid, record]))
    const sessionsByUuid = new Map(installedSessions.map((record) => [record.uuid, record]))
    const packagesByUuid = new Map(installedPackages.map((record) => [record.uuid, record]))
    const oscePackagesByIdentity = new Map(
      installedOscePackages.map((record) => [
        `${record.packageId}::${record.packageVersion}`,
        record,
      ]),
    )

    const taxonomyComplete = curriculum.taxonomyNodes.every((node) => {
      const record = nodesByUuid.get(node.uuid)
      return (
        record &&
        record.nodeType === node.nodeType &&
        record.title === node.title &&
        record.slug === node.slug &&
        record.sortOrder === node.sortOrder &&
        (record.parentUuid ?? null) === (node.parentUuid ?? null)
      )
    })

    const resourcesComplete = resources.every((resource) => {
      const record = resourcesByUuid.get(resource.uuid)
      return (
        record &&
        record.topicUuid === resource.topicUuid &&
        record.title === resource.title &&
        record.originalFileName === resource.originalFileName &&
        record.fileSizeBytes === resource.fileSizeBytes &&
        record.importedAt === resource.importedAt &&
        record.format === resource.format &&
        record.archivePath === resource.archivePath &&
        record.content != null
      )
    })

    const foldersComplete = questionBank.folders.every((folder) => {
      const record = foldersByUuid.get(folder.uuid)
      return (
        record &&
        record.name === folder.name &&
        record.sortOrder === folder.sortOrder &&
        record.createdAt === folder.createdAt &&
        record.updatedAt === folder.updatedAt &&
        record.parentUuid === (folder.parentUuid ?? '')
      )
    })

    const sessionsComplete = questionBank.sessions.every((session) => {
      const record = sessionsByUuid.get(session.uuid)
      return (
        record &&
        record.folderUuid === session.folderUuid &&
        record.title === session.title &&
        record.originalFileName === session.originalFileName &&
        record.relativeFilePath === session.relativeFilePath &&
        record.fileSizeBytes === session.fileSizeBytes &&
        record.importedAt === session.importedAt
      )
    })

    const packagesComplete = questionBank.sessions.every((session) => {
      const record = packagesByUuid.get(session.uuid)
      return (
        record?.bytes instanceof ArrayBuffer &&
        record.bytes.byteLength === session.fileSizeBytes
      )
    })

    const oscePackagesComplete = oscePackagesToWrite.every((incoming) => {
      const record = oscePackagesByIdentity.get(
        `${incoming.packageId}::${incoming.packageVersion}`,
      )
      if (!record) return false

      let curriculumMatches = false
      try {
        curriculumMatches =
          JSON.stringify(canonicalizeContent(JSON.parse(record.curriculumJson))) ===
          JSON.stringify(canonicalizeContent(JSON.parse(incoming.curriculumJson)))
      } catch {
        curriculumMatches = false
      }

      return (
        record.packageName === incoming.packageName &&
        record.originalFileName === incoming.originalFileName &&
        JSON.stringify(canonicalizeContent(record.manifest)) ===
          JSON.stringify(canonicalizeContent(incoming.manifest)) &&
        curriculumMatches
      )
    })

    const expectedOsceAssetsByKey = new Map(
      osceAssetsToWrite.map((asset) => [asset.key, asset]),
    )
    const installedAssetsForIncomingPackages = installedOsceAssets.filter(
      (asset) => incomingOscePackageUuids.has(asset.packageUuid),
    )
    const osceAssetsComplete =
      installedAssetsForIncomingPackages.length === osceAssetsToWrite.length &&
      osceAssetsToWrite.every((incoming) => {
        const record = expectedOsceAssetsByKey.get(incoming.key)
        const installedAsset = installedAssetsForIncomingPackages.find(
          (candidate) => candidate.key === incoming.key,
        )
        return Boolean(
          record &&
          installedAsset &&
          installedAsset.path === record.path &&
          installedAsset.mimeType === record.mimeType &&
          installedAsset.blob instanceof Blob &&
          installedAsset.blob.size === record.blob.size
        )
      })

    if (
      taxonomyComplete &&
      resourcesComplete &&
      foldersComplete &&
      sessionsComplete &&
      packagesComplete &&
      oscePackagesComplete &&
      osceAssetsComplete &&
      !questionBankPlan.changed &&
      !hasStarterResourceReplacements(installedResources, resources)
    ) {
      return {
        imported: false,
        contentVersion: String(manifest.contentVersion),
        taxonomyCount: curriculum.taxonomyNodes.length,
        resourceCount: resources.length,
        questionBankFolderCount: questionBank.folders.length,
        questionBankSessionCount: questionBank.sessions.length,
      }
    }
  }

  // Extract and validate everything before opening the IndexedDB transaction.
  const preparedResources = await Promise.all(
    resources.map(async (resource) => {
      const archivedFile = archive.file(resource.archivePath)

      if (!archivedFile) {
        throw new Error(`Missing starter resource: ${resource.title}`)
      }

      const bytes = await archivedFile.async('uint8array')

      if (bytes.byteLength !== resource.fileSizeBytes) {
        throw new Error(`Starter resource size mismatch: ${resource.title}`)
      }

      if (resource.format === 'htmlLesson') {
        const lessonPackage = await JSZip.loadAsync(
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer,
        )
        const indexFile = lessonPackage.file('index.html')

        if (!indexFile) {
          throw new Error(`HTML lesson has no index.html: ${resource.title}`)
        }

        return {
          ...resource,
          content: await indexFile.async('text'),
        }
      }

      if (resource.format === 'pdf') {
        const pdfBytes = new Uint8Array(bytes.byteLength)
        pdfBytes.set(bytes)

        return {
          ...resource,
          content: new Blob([pdfBytes.buffer], { type: 'application/pdf' }),
        }
      }

      throw new Error(`Unsupported resource format: ${resource.format}`)
    }),
  )

  // Flush queued Question Bank progress writes before reconciling session IDs.
  await getAllLessonProgress()

  const transaction = db.transaction(
    [
      'taxonomy_nodes',
      'learning_resources',
      'bookmarks',
      'reading_history',
      'question_bank_folders',
      'question_bank_sessions',
      'question_bank_packages',
      'question_bank_progress',
      'osce_packages',
      'osce_assets',
      'library_meta',
    ],
    'readwrite',
  )

  const taxonomyStore = transaction.objectStore('taxonomy_nodes')
  const resourceStore = transaction.objectStore('learning_resources')
  const bookmarkStore = transaction.objectStore('bookmarks')
  const historyStore = transaction.objectStore('reading_history')
  const folderStore = transaction.objectStore('question_bank_folders')
  const sessionStore = transaction.objectStore('question_bank_sessions')
  const packageStore = transaction.objectStore('question_bank_packages')
  const progressStore = transaction.objectStore('question_bank_progress')
  const oscePackageStore = transaction.objectStore('osce_packages')
  const osceAssetStore = transaction.objectStore('osce_assets')
  const metaStore = transaction.objectStore('library_meta')

  type BookmarkRecord = {
    resourceUuid: string
    title: string
    format: 'pdf' | 'htmlLesson'
    dateAdded: number
  }

  type HistoryRecord = {
    resourceUuid: string
    title: string
    format: 'pdf' | 'htmlLesson'
    lastOpenedAt: number
    progress?: unknown
  }

  const [
    installedResources,
    existingBookmarks,
    existingHistory,
    existingQuestionBankProgress,
  ] = await Promise.all([
    resourceStore.getAll(),
    bookmarkStore.getAll() as Promise<BookmarkRecord[]>,
    historyStore.getAll() as Promise<HistoryRecord[]>,
    progressStore.getAll(),
  ])

  const replacementPlan = createStarterResourceReplacementPlan(
    installedResources,
    preparedResources,
    existingBookmarks,
    existingHistory,
  )
  const retiredUuids = new Set(replacementPlan.retiredUuids)

  const progressBySessionUuid = new Map(
    existingQuestionBankProgress.map((record) => [
      record.sessionUuid,
      record,
    ]),
  )

  const progressWrites = questionBankPlan.sessionUuidReplacements.flatMap(
    ({ from, to }) => {
      const previous = progressBySessionUuid.get(from)
      if (!previous || from === to) return []

      const incoming = progressBySessionUuid.get(to)
      const previousHtml = previous.htmlState
      const incomingHtml = incoming?.htmlState

      const previousOpenedAt = previous.lastOpenedAt
      const incomingOpenedAt = incoming?.lastOpenedAt
      const previousIsNewer =
        !incomingOpenedAt ||
        Boolean(
          previousOpenedAt &&
          Date.parse(previousOpenedAt) > Date.parse(incomingOpenedAt),
        )

      const latestOpenedAt =
        previousIsNewer
          ? previousOpenedAt
          : incomingOpenedAt ?? previousOpenedAt

      const latestProgress = previousIsNewer ? previous : incoming ?? previous

      const merged = {
        sessionUuid: to,
        pageIndex: latestProgress.pageIndex,
        offsets: {
          ...previous.offsets,
          ...(incoming?.offsets ?? {}),
        },
        answers: {
          ...previous.answers,
          ...(incoming?.answers ?? {}),
        },
        flipped: {
          ...previous.flipped,
          ...(incoming?.flipped ?? {}),
        },
        htmlState: latestProgress.htmlState ?? previousHtml ?? incomingHtml,
        lastOpenedAt: latestOpenedAt,
      }

      return [
        progressStore.put(merged),
        progressStore.delete(from),
      ]
    },
  )

  // Preserve local Question Bank content when an incoming folder replaces
  // its identity. Incoming records are written afterwards and take precedence.
  const folderUuidMap = new Map(
    questionBankPlan.folderUuidReplacements.map(({ from, to }) => [
      from,
      to,
    ]),
  )
  const incomingFolderUuids = new Set(
    questionBank.folders.map((folder) => folder.uuid),
  )
  const incomingSessionUuids = new Set(
    questionBank.sessions.map((session) => session.uuid),
  )
  const retiredFolderUuids = new Set(
    questionBankPlan.folderUuidsToDelete,
  )
  const retiredSessionUuids = new Set(
    questionBankPlan.sessionUuidsToDelete,
  )

  const preservedFolderWrites = installedFolders.flatMap((folder) => {
    if (
      retiredFolderUuids.has(folder.uuid) ||
      incomingFolderUuids.has(folder.uuid)
    ) {
      return []
    }

    const parentUuid = folder.parentUuid
      ? folderUuidMap.get(folder.parentUuid) ?? folder.parentUuid
      : ''

    if (parentUuid === (folder.parentUuid || '')) return []

    return [folderStore.put({ ...folder, parentUuid })]
  })

  const preservedSessionWrites = installedSessions.flatMap((session) => {
    if (
      retiredSessionUuids.has(session.uuid) ||
      incomingSessionUuids.has(session.uuid)
    ) {
      return []
    }

    const folderUuid =
      folderUuidMap.get(session.folderUuid) ?? session.folderUuid

    if (folderUuid === session.folderUuid) return []

    return [sessionStore.put({ ...session, folderUuid })]
  })

  // Retire published topic nodes that this release no longer lists and that hold no lesson.
  // The admin build keeps its own taxonomy untouched.
  const retiredTaxonomyUuids: string[] = isAdminBuild
    ? []
    : planTaxonomyRetirement(
        await taxonomyStore.getAll(),
        new Set(curriculum.taxonomyNodes.map((node) => node.uuid)),
        new Set<string>([
          ...installedResources
            .filter((resource) => !retiredUuids.has(resource.uuid))
            .map((resource) => String(resource.topicUuid)),
          ...preparedResources.map((resource) => String(resource.topicUuid)),
        ]),
      )

  const existingAssetsForIncomingPackages = installedOsceAssets.filter(
    (asset) => incomingOscePackageUuids.has(asset.packageUuid),
  )

  await Promise.all([
    ...curriculum.taxonomyNodes.map((node) => taxonomyStore.put(node)),
    ...retiredTaxonomyUuids.map((uuid) => taxonomyStore.delete(uuid)),
    ...preparedResources.map((resource) => resourceStore.put(resource)),
    ...Array.from(retiredUuids, (uuid) => resourceStore.delete(uuid)),
    ...existingBookmarks
      .filter((entry) => retiredUuids.has(entry.resourceUuid))
      .map((entry) => bookmarkStore.delete(entry.resourceUuid)),
    ...existingHistory
      .filter((entry) => retiredUuids.has(entry.resourceUuid))
      .map((entry) => historyStore.delete(entry.resourceUuid)),
    ...replacementPlan.bookmarksToWrite.map((entry) =>
      bookmarkStore.put(entry),
    ),
    ...replacementPlan.historyToWrite.map((entry) =>
      historyStore.put(entry),
    ),
    ...preservedFolderWrites,
    ...preservedSessionWrites,
    ...questionBankPlan.foldersToWrite.map((folder) =>
      folderStore.put({
        ...folder,
        parentUuid: folder.parentUuid ?? '',
      }),
    ),
    ...questionBankPlan.sessionsToWrite.map((session) =>
      sessionStore.put(session),
    ),
    ...questionBankPlan.packagesToWrite.map((questionBankPackage) =>
      packageStore.put(questionBankPackage),
    ),
    ...questionBankPlan.sessionUuidsToDelete.map((uuid) =>
      sessionStore.delete(uuid),
    ),
    ...questionBankPlan.packageUuidsToDelete.map((uuid) =>
      packageStore.delete(uuid),
    ),
    ...progressWrites,
    ...oscePackagesToWrite.map((record) => oscePackageStore.put(record)),
    ...existingAssetsForIncomingPackages.map((asset) =>
      osceAssetStore.delete(asset.key),
    ),
    ...osceAssetsToWrite.map((asset) => osceAssetStore.put(asset)),
    ...questionBankPlan.folderUuidsToDelete.map((uuid) =>
      folderStore.delete(uuid),
    ),
    metaStore.put({
      key: 'starterContentVersion',
      value: String(manifest.contentVersion),
    }),
    metaStore.put({
      key: 'starterLibraryInstalledAt',
      value: new Date().toISOString(),
    }),
  ])

  await transaction.done

  return {
    imported: true,
    contentVersion: String(manifest.contentVersion),
    taxonomyCount: curriculum.taxonomyNodes.length,
    resourceCount: resources.length,
    questionBankFolderCount: questionBank.folders.length,
    questionBankSessionCount: questionBank.sessions.length,
  }
}

let installationQueue: Promise<void> = Promise.resolve()

export function installStarterLibraryFromArchive(
  archiveBytes: ArrayBuffer,
  expectedManifest?: Record<string, unknown>,
): Promise<StarterLibraryImportResult> {
  const installation = installationQueue.then(() =>
    installStarterLibraryFromArchiveUnlocked(archiveBytes, expectedManifest),
  )

  installationQueue = installation.then(
    () => undefined,
    () => undefined,
  )

  return installation
}

