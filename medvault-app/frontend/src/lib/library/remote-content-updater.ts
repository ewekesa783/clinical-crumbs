import { databasePromise } from '../sync/database'
import {
  installStarterLibraryFromArchive,
  type StarterLibraryImportResult,
} from './starter-library'

const RELEASE_URL =
  'https://pub-f80975d431f14276b16996ee0ed3ff7c.r2.dev/release.json'

const MAX_DESCRIPTOR_BYTES = 1024 * 1024
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
const DESCRIPTOR_TIMEOUT_MS = 15_000
const ARCHIVE_TIMEOUT_MS = 20_000

const VERSION_PATTERN = /^([1-9][0-9]*)(?:\.([0-9]+))?$/
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/
const RESOURCE_PATH_PATTERN =
  /^resources\/(?:pdfs\/[0-9a-fA-F-]{36}\.pdf|html_lessons\/[0-9a-fA-F-]{36}\.zip)$/i

interface ReleaseManifest {
  schemaVersion: number
  contentVersion: string | number
  sourcePackVersion: number
  sourcePackUuid: string
  taxonomy: Array<{
    uuid: string
    sha256: string
  }>
  resources: Array<{
    uuid: string
    topicUuid: string
    title: string
    archivePath: string
    fileSizeBytes: number
    sha256: string
  }>
  oscePackages?: Array<{
    uuid: string
    packageId: string
    packageVersion: string
    packageName: string
    originalFileName: string
    importedAt: string
    manifest: {
      packageId: string
      packageVersion: string
      format: string
      formatVersion: string
      entry: string
    } | null
    archivePath: string
    fileSizeBytes: number
    sha256: string
  }>
  osceAssets?: Array<{
    packageUuid: string
    path: string
    mimeType: string
    archivePath: string
    fileSizeBytes: number
    sha256: string
  }>
  [key: string]: unknown
}

interface ReleaseDescriptor {
  schemaVersion: number
  contentVersion: string | number
  archiveUrl: string
  archiveSha256: string
  manifest: ReleaseManifest
}

export interface RemoteContentUpdateCheck {
  status: 'update-available' | 'up-to-date'
  installedVersion: string | null
  availableVersion: string
}

let preparedRelease: ReleaseDescriptor | null = null

function parseVersion(value: unknown): [number, number] {
  const normalized = String(value)
  const match = VERSION_PATTERN.exec(normalized)

  if (!match) {
    throw new Error(`Invalid content version: ${normalized}`)
  }

  const major = Number(match[1])
  const minor = Number(match[2] ?? '0')

  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) {
    throw new Error(`Invalid content version: ${normalized}`)
  }

  return [major, minor]
}

function compareVersions(left: unknown, right: unknown): number {
  const [leftMajor, leftMinor] = parseVersion(left)
  const [rightMajor, rightMinor] = parseVersion(right)

  if (leftMajor !== rightMajor) {
    return leftMajor > rightMajor ? 1 : -1
  }

  if (leftMinor !== rightMinor) {
    return leftMinor > rightMinor ? 1 : -1
  }

  return 0
}

function validateHttpsUrl(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`The release ${label} is missing or invalid.`)
  }

  let url: URL

  try {
    url = new URL(value)
  } catch {
    throw new Error(`The release ${label} is not a valid URL.`)
  }

  const isLoopback =
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]' ||
    url.hostname === '192.168.0.103'

  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) ||
    url.username ||
    url.password
  ) {
    throw new Error(`The release ${label} must use a trusted HTTPS URL.`)
  }

  return url.toString()
}

function validateManifest(value: unknown): ReleaseManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The published content manifest is invalid.')
  }

  const manifest = value as Record<string, unknown>

  if (
    manifest.schemaVersion !== 1 ||
    !Number.isInteger(manifest.sourcePackVersion) ||
    Number(manifest.sourcePackVersion) < 1 ||
    typeof manifest.sourcePackUuid !== 'string' ||
    !UUID_PATTERN.test(manifest.sourcePackUuid) ||
    !Array.isArray(manifest.taxonomy) ||
    !Array.isArray(manifest.resources)
  ) {
    throw new Error('The published content manifest metadata is invalid.')
  }

  parseVersion(manifest.contentVersion)

  const taxonomyUuids = new Set<string>()

  for (const entry of manifest.taxonomy) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.uuid !== 'string' ||
      !UUID_PATTERN.test(entry.uuid) ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_PATTERN.test(entry.sha256) ||
      taxonomyUuids.has(entry.uuid.toLowerCase())
    ) {
      throw new Error('The published taxonomy manifest is invalid.')
    }

    taxonomyUuids.add(entry.uuid.toLowerCase())
  }

  const resourceUuids = new Set<string>()

  for (const entry of manifest.resources) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.uuid !== 'string' ||
      !UUID_PATTERN.test(entry.uuid) ||
      typeof entry.topicUuid !== 'string' ||
      !UUID_PATTERN.test(entry.topicUuid) ||
      typeof entry.title !== 'string' ||
      !entry.title.trim() ||
      typeof entry.archivePath !== 'string' ||
      entry.archivePath.trim() !== entry.archivePath ||
      entry.archivePath.includes('..') ||
      entry.archivePath.includes('\\') ||
      entry.archivePath.startsWith('/') ||
      !RESOURCE_PATH_PATTERN.test(entry.archivePath) ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes < 1 ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_PATTERN.test(entry.sha256) ||
      resourceUuids.has(entry.uuid.toLowerCase())
    ) {
      throw new Error('The published resource manifest is invalid.')
    }

    resourceUuids.add(entry.uuid.toLowerCase())
  }

  const oscePackages = manifest.oscePackages ?? []
  const osceAssets = manifest.osceAssets ?? []

  if (!Array.isArray(oscePackages) || !Array.isArray(osceAssets)) {
    throw new Error('The published OSCE manifest is invalid.')
  }

  const oscePackageUuids = new Set<string>()
  const oscePackageIdentities = new Set<string>()

  for (const entry of oscePackages) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.uuid !== 'string' ||
      !UUID_PATTERN.test(entry.uuid) ||
      typeof entry.packageId !== 'string' ||
      !entry.packageId.trim() ||
      typeof entry.packageVersion !== 'string' ||
      !entry.packageVersion.trim() ||
      typeof entry.packageName !== 'string' ||
      !entry.packageName.trim() ||
      typeof entry.originalFileName !== 'string' ||
      !entry.originalFileName.trim() ||
      typeof entry.importedAt !== 'string' ||
      !entry.importedAt.trim() ||
      entry.archivePath !== `osce/packages/${entry.uuid}.json` ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes < 1 ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_PATTERN.test(entry.sha256) ||
      oscePackageUuids.has(entry.uuid.toLowerCase())
    ) {
      throw new Error('The published OSCE package manifest is invalid.')
    }

    const identity = `${entry.packageId}::${entry.packageVersion}`
    if (oscePackageIdentities.has(identity)) {
      throw new Error('The published OSCE package identities are duplicated.')
    }

    if (entry.manifest !== null) {
      const zipManifest = entry.manifest
      if (
        !zipManifest ||
        typeof zipManifest !== 'object' ||
        zipManifest.packageId !== entry.packageId ||
        zipManifest.packageVersion !== entry.packageVersion ||
        zipManifest.format !== 'curriculum-package' ||
        typeof zipManifest.formatVersion !== 'string' ||
        typeof zipManifest.entry !== 'string' ||
        !zipManifest.entry.trim() ||
        zipManifest.entry.startsWith('/') ||
        zipManifest.entry.includes('\\') ||
        zipManifest.entry.split('/').some((part: string) =>
          !part || part === '.' || part === '..'
        )
      ) {
        throw new Error('The published OSCE package ZIP manifest is invalid.')
      }
    }

    oscePackageUuids.add(entry.uuid.toLowerCase())
    oscePackageIdentities.add(identity)
  }

  const osceAssetKeys = new Set<string>()
  const osceAssetPathsByPackage = new Map<string, Set<string>>()

  for (const entry of osceAssets) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.packageUuid !== 'string' ||
      !UUID_PATTERN.test(entry.packageUuid) ||
      !oscePackageUuids.has(entry.packageUuid.toLowerCase()) ||
      typeof entry.path !== 'string' ||
      !entry.path.trim() ||
      entry.path.startsWith('/') ||
      entry.path.includes('\\') ||
      entry.path.split('/').some((part: string) =>
        !part || part === '.' || part === '..'
      ) ||
      !/^(assets|experiences)\//.test(entry.path) ||
      typeof entry.mimeType !== 'string' ||
      !entry.mimeType.trim() ||
      entry.archivePath !== `osce/assets/${entry.packageUuid}/${entry.path}` ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes < 1 ||
      entry.fileSizeBytes > 8 * 1024 * 1024 ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_PATTERN.test(entry.sha256)
    ) {
      throw new Error('The published OSCE asset manifest is invalid.')
    }

    const assetKey = `${entry.packageUuid.toLowerCase()}::${entry.path}`
    if (osceAssetKeys.has(assetKey)) {
      throw new Error('The published OSCE asset paths are duplicated.')
    }
    osceAssetKeys.add(assetKey)

    const packageKey = entry.packageUuid.toLowerCase()
    const packagePaths = osceAssetPathsByPackage.get(packageKey) ?? new Set<string>()
    packagePaths.add(entry.path)
    if (packagePaths.size > 40) {
      throw new Error('An OSCE package contains too many assets.')
    }
    osceAssetPathsByPackage.set(packageKey, packagePaths)
  }

  return value as ReleaseManifest
}

function validateDescriptor(value: unknown): ReleaseDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The published release descriptor is invalid.')
  }

  const descriptor = value as Record<string, unknown>

  if (
    descriptor.schemaVersion !== 1 ||
    typeof descriptor.contentVersion !== 'string' &&
      typeof descriptor.contentVersion !== 'number' ||
    typeof descriptor.archiveSha256 !== 'string' ||
    !SHA256_PATTERN.test(descriptor.archiveSha256)
  ) {
    throw new Error('The published release descriptor metadata is invalid.')
  }

  parseVersion(descriptor.contentVersion)

  const archiveUrl = validateHttpsUrl(descriptor.archiveUrl, 'archive URL')
  const manifest = validateManifest(descriptor.manifest)

  if (compareVersions(manifest.contentVersion, descriptor.contentVersion) !== 0) {
    throw new Error(
      'The release descriptor and content manifest versions do not match.',
    )
  }

  return {
    schemaVersion: 1,
    contentVersion: descriptor.contentVersion,
    archiveUrl,
    archiveSha256: descriptor.archiveSha256,
    manifest,
  }
}

async function fetchBounded(
  url: string,
  maxBytes: number,
  timeoutMs: number,
  accept: string,
): Promise<Uint8Array> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: accept },
    })

    if (response.status !== 200) {
      throw new Error(`Download failed with HTTP ${response.status}.`)
    }

    const contentLength = response.headers.get('content-length')

    if (contentLength !== null) {
      const declaredLength = Number(contentLength)

      if (!Number.isFinite(declaredLength) || declaredLength > maxBytes) {
        throw new Error('The downloaded file exceeds the permitted size.')
      }
    }

    if (!response.body) {
      throw new Error('The server returned an empty response.')
    }

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0

    while (true) {
      const { done, value } = await reader.read()

      if (done) break
      if (!value) continue

      totalBytes += value.byteLength

      if (totalBytes > maxBytes) {
        await reader.cancel()
        throw new Error('The downloaded file exceeds the permitted size.')
      }

      chunks.push(value)
    }

    const result = new Uint8Array(totalBytes)
    let offset = 0

    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }

    return result
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('The content server took too long to respond.')
    }

    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export async function getInstalledContentVersion(): Promise<string | null> {
  const db = await databasePromise
  const record = await db.get('library_meta', 'starterContentVersion')

  if (record?.value === undefined || record?.value === null) {
    return null
  }

  const version = String(record.value)
  parseVersion(version)
  return version
}

export async function checkRemoteContentUpdate(): Promise<RemoteContentUpdateCheck> {
  preparedRelease = null

  const descriptorBytes = await fetchBounded(
    RELEASE_URL,
    MAX_DESCRIPTOR_BYTES,
    DESCRIPTOR_TIMEOUT_MS,
    'application/json',
  )

  let parsed: unknown

  try {
    parsed = JSON.parse(new TextDecoder().decode(descriptorBytes))
  } catch {
    throw new Error('The published release descriptor is not valid JSON.')
  }

  const descriptor = validateDescriptor(parsed)
  const installedVersion = await getInstalledContentVersion()

  const isNewer =
    installedVersion === null ||
    compareVersions(descriptor.contentVersion, installedVersion) > 0

  if (isNewer) {
    preparedRelease = descriptor
  }

  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    installedVersion,
    availableVersion: String(descriptor.contentVersion),
  }
}

export async function installRemoteContentUpdate(): Promise<StarterLibraryImportResult> {
  if (!preparedRelease) {
    throw new Error('Check for content updates before installing.')
  }

  const descriptor = preparedRelease
  const installedVersion = await getInstalledContentVersion()

  if (
    installedVersion !== null &&
    compareVersions(descriptor.contentVersion, installedVersion) <= 0
  ) {
    preparedRelease = null
    throw new Error('This content release is no longer newer than the installed library.')
  }

  const archiveBytes = await fetchBounded(
    descriptor.archiveUrl,
    MAX_ARCHIVE_BYTES,
    ARCHIVE_TIMEOUT_MS,
    'application/zip, application/octet-stream',
  )

  const exactArrayBuffer = new ArrayBuffer(archiveBytes.byteLength)
  new Uint8Array(exactArrayBuffer).set(archiveBytes)

  const digest = await crypto.subtle.digest('SHA-256', exactArrayBuffer)
  const actualSha256 = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

  if (actualSha256.toLowerCase() !== descriptor.archiveSha256.toLowerCase()) {
    preparedRelease = null
    throw new Error('The downloaded content archive failed its SHA-256 check.')
  }

  try {
    const result = await installStarterLibraryFromArchive(
      exactArrayBuffer,
      descriptor.manifest,
    )
    preparedRelease = null
    return result
  } catch (error) {
    preparedRelease = null
    throw error
  }
}
