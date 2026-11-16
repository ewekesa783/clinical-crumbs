import JSZip from 'jszip'
import { databasePromise } from '../sync/database'
import { localSync } from '../sync/local-sync'
import { deviceIdentityRepository } from '../sync/device-identity'

interface IncomingTaxonomyNode {
  schemaVersion: number
  uuid: string
  parentUuid: string | null
  path: string
  depth: number
  nodeType: 'subject' | 'system' | 'topic'
  title: string
  slug: string
  sortOrder: number
  [key: string]: unknown
}

interface IncomingResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  fileSizeBytes: number
  importedAt: string
  format: 'pdf' | 'htmlLesson'
  archivePath: string
}

interface ManifestResource {
  uuid: string
  archivePath: string
  fileSizeBytes: number
  sha256: string
}

interface StoredResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  fileSizeBytes: number
  importedAt: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
  archivePath?: string
  [key: string]: unknown
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes))
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

function validateTaxonomy(nodes: IncomingTaxonomyNode[]): void {
  const byUuid = new Map<string, IncomingTaxonomyNode>()

  for (const node of nodes) {
    if (
      !UUID_PATTERN.test(node.uuid) ||
      byUuid.has(node.uuid) ||
      !['subject', 'system', 'topic'].includes(node.nodeType) ||
      !node.title?.trim() ||
      !node.slug?.trim() ||
      !Number.isInteger(node.sortOrder) ||
      !Number.isInteger(node.depth) ||
      node.depth < 0
    ) {
      throw new Error(`Invalid or duplicate taxonomy entry: ${node.title}`)
    }

    byUuid.set(node.uuid, node)
  }

  for (const node of nodes) {
    if (node.nodeType === 'subject') {
      if (node.parentUuid !== null || node.depth !== 0) {
        throw new Error(`Invalid subject hierarchy: ${node.title}`)
      }
      continue
    }

    const parent = node.parentUuid
      ? byUuid.get(node.parentUuid)
      : undefined

    const expectedParent = node.nodeType === 'system' ? 'subject' : 'system'

    if (
      !parent ||
      parent.nodeType !== expectedParent ||
      node.depth !== parent.depth + 1 ||
      node.path !== `${parent.path}/${node.uuid}`
    ) {
      throw new Error(`Invalid parent or hierarchy for: ${node.title}`)
    }
  }
}

export interface CurriculumPackImportResult {
  taxonomyAdded: number
  taxonomyUpdated: number
  taxonomyUnchanged: number
  resourcesAdded: number
  resourcesUpdated: number
  resourcesUnchanged: number
  fileName: string
}

export async function importCurriculumPack(
  file: File,
): Promise<CurriculumPackImportResult> {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    throw new Error('Select a Clinical Crumbs curriculum-pack ZIP file.')
  }

  const archive = await JSZip.loadAsync(await file.arrayBuffer())

  const curriculumFile = archive.file('curriculum-pack.json')
  const metadataFile = archive.file('resources/metadata.json')
  const manifestFile = archive.file('content-manifest.json')

  if (!curriculumFile || !metadataFile || !manifestFile) {
    throw new Error('The archive is missing required curriculum-pack metadata.')
  }

  const [curriculumText, metadataText, manifestText] = await Promise.all([
    curriculumFile.async('text'),
    metadataFile.async('text'),
    manifestFile.async('text'),
  ])

  let curriculum: { taxonomyNodes?: IncomingTaxonomyNode[] }
  let resources: IncomingResource[]
  let manifest: { contentVersion?: string; resources?: ManifestResource[] }

  try {
    curriculum = JSON.parse(curriculumText)
    resources = JSON.parse(metadataText)
    manifest = JSON.parse(manifestText)
  } catch {
    throw new Error('The curriculum-pack JSON metadata is invalid.')
  }

  const taxonomyNodes = curriculum.taxonomyNodes

  if (
    !Array.isArray(taxonomyNodes) ||
    !Array.isArray(resources) ||
    !Array.isArray(manifest.resources) ||
    !manifest.contentVersion
  ) {
    throw new Error('The curriculum-pack metadata is incomplete.')
  }

  validateTaxonomy(taxonomyNodes)

  const resourceUuids = new Set<string>()
  const manifestByUuid = new Map<string, ManifestResource>()

  for (const entry of manifest.resources) {
    if (
      !UUID_PATTERN.test(entry.uuid) ||
      manifestByUuid.has(entry.uuid) ||
      !entry.archivePath ||
      !Number.isInteger(entry.fileSizeBytes) ||
      entry.fileSizeBytes <= 0 ||
      !/^[a-f0-9]{64}$/i.test(entry.sha256)
    ) {
      throw new Error('The content manifest contains an invalid resource entry.')
    }

    manifestByUuid.set(entry.uuid, entry)
  }

  const incomingNodeUuids = new Set(taxonomyNodes.map(node => node.uuid))

  const preparedResources = await Promise.all(
    resources.map(async resource => {
      if (
        !UUID_PATTERN.test(resource.uuid) ||
        resourceUuids.has(resource.uuid) ||
        !resource.topicUuid ||
        !resource.title?.trim() ||
        !resource.originalFileName?.trim() ||
        !Number.isInteger(resource.fileSizeBytes) ||
        resource.fileSizeBytes <= 0 ||
        !resource.importedAt ||
        !['pdf', 'htmlLesson'].includes(resource.format)
      ) {
        throw new Error(`Invalid resource metadata: ${resource.title}`)
      }

      resourceUuids.add(resource.uuid)

      const expectedExtension = resource.format === 'pdf' ? 'pdf' : 'zip'
      const expectedPath = `resources/${resource.uuid}.${expectedExtension}`

      if (resource.archivePath !== expectedPath) {
        throw new Error(`Invalid archive path for resource: ${resource.title}`)
      }

      const manifestEntry = manifestByUuid.get(resource.uuid)

      if (
        !manifestEntry ||
        manifestEntry.archivePath !== resource.archivePath ||
        manifestEntry.fileSizeBytes !== resource.fileSizeBytes
      ) {
        throw new Error(`Resource manifest mismatch: ${resource.title}`)
      }

      const archivedFile = archive.file(resource.archivePath)

      if (!archivedFile) {
        throw new Error(`Missing resource file: ${resource.title}`)
      }

      const bytes = await archivedFile.async('uint8array')

      if (
        bytes.byteLength !== resource.fileSizeBytes ||
        await sha256(bytes) !== manifestEntry.sha256
      ) {
        throw new Error(`Resource integrity check failed: ${resource.title}`)
      }

      let content: Blob | string

      if (resource.format === 'pdf') {
        if (
          bytes[0] !== 0x25 ||
          bytes[1] !== 0x50 ||
          bytes[2] !== 0x44 ||
          bytes[3] !== 0x46 ||
          bytes[4] !== 0x2d
        ) {
          throw new Error(`Invalid PDF file: ${resource.title}`)
        }

        content = new Blob([toArrayBuffer(bytes)], {
          type: 'application/pdf',
        })
      } else {
        const lessonArchive = await JSZip.loadAsync(toArrayBuffer(bytes))
        const indexFile = lessonArchive.file('index.html')

        if (!indexFile) {
          throw new Error(`HTML lesson has no index.html: ${resource.title}`)
        }

        content = await indexFile.async('text')

        if (
          !/<html[\s>]/i.test(content) ||
          !/<\/html\s*>/i.test(content)
        ) {
          throw new Error(`Invalid HTML lesson: ${resource.title}`)
        }
      }

      return {
        ...resource,
        content,
      } satisfies StoredResource
    }),
  )

  if (manifestByUuid.size !== resourceUuids.size) {
    throw new Error('The manifest and resource metadata contain different entries.')
  }

  const db = await databasePromise
  const [existingNodes, existingResources] = await Promise.all([
    db.getAll('taxonomy_nodes') as Promise<IncomingTaxonomyNode[]>,
    db.getAll('learning_resources') as Promise<StoredResource[]>,
  ])

  const existingNodeByUuid = new Map(existingNodes.map(node => [node.uuid, node]))
  const existingResourceByUuid = new Map(
    existingResources.map(resource => [resource.uuid, resource]),
  )

  for (const node of taxonomyNodes) {
    const existing = existingNodeByUuid.get(node.uuid)

    if (
      existing &&
      existing.nodeType !== node.nodeType
    ) {
      throw new Error(`Taxonomy UUID belongs to a different entry type: ${node.title}`)
    }

    if (node.isUserCreated !== true) {
      if (!existing || existing.isUserCreated === true) {
        throw new Error(
          `Published curriculum entry is not installed or conflicts with a local entry: ${node.title}`,
        )
      }
    } else if (existing && existing.isUserCreated !== true) {
      throw new Error(
        `A user-created entry conflicts with published curriculum: ${node.title}`,
      )
    }

    if (node.parentUuid && !incomingNodeUuids.has(node.parentUuid)) {
      throw new Error(`Missing parent in curriculum pack: ${node.title}`)
    }
  }

  for (const resource of preparedResources) {
    const parent = existingNodeByUuid.get(resource.topicUuid) ??
      taxonomyNodes.find(node => node.uuid === resource.topicUuid)

    if (!parent || !['topic', 'system'].includes(parent.nodeType)) {
      throw new Error(`Resource has an invalid topic or system: ${resource.title}`)
    }

    const existing = existingResourceByUuid.get(resource.uuid)

    if (existing?.archivePath) {
      const incomingBytes = resource.format === 'pdf'
        ? new Uint8Array(await (resource.content as Blob).arrayBuffer())
        : new Uint8Array(await new Blob([resource.content as string]).arrayBuffer())

      const existingBytes = existing.format === 'pdf'
        ? existing.content instanceof Blob
          ? new Uint8Array(await existing.content.arrayBuffer())
          : new Uint8Array()
        : new Uint8Array(await new Blob([
            existing.content instanceof Blob
              ? await existing.content.text()
              : existing.content,
          ]).arrayBuffer())

      if (
        existing.format !== resource.format ||
        await sha256(existingBytes) !== await sha256(incomingBytes)
      ) {
        throw new Error(
          `The imported pack attempts to replace protected starter content: ${resource.title}`,
        )
      }
    }
  }

  let taxonomyAdded = 0
  let taxonomyUpdated = 0
  let taxonomyUnchanged = 0
  let resourcesAdded = 0
  let resourcesUpdated = 0
  let resourcesUnchanged = 0

  // Published taxonomy is validation-only. Save user-created nodes through
  // LocalSync so revisions, dirty state and tombstone protections are kept.
  const device = await deviceIdentityRepository.getOrCreate()
  const userNodes = taxonomyNodes
    .filter(node => node.isUserCreated === true)
    .sort((a, b) => a.depth - b.depth)

  for (const node of userNodes) {
    const existing = existingNodeByUuid.get(node.uuid)

    const same = existing?.title === node.title &&
      existing.slug === node.slug &&
      existing.nodeType === node.nodeType &&
      (existing.parentUuid ?? null) === node.parentUuid &&
      existing.sortOrder === node.sortOrder &&
      existing.path === node.path

    await localSync.saveLocalTaxonomyNode({
      deviceUuid: device.deviceId,
      node,
    })

    if (!existing) taxonomyAdded += 1
    else if (same) taxonomyUnchanged += 1
    else taxonomyUpdated += 1
  }

  // Resource changes do not delete or rewrite bookmarks or reading history.
  const transaction = db.transaction(['learning_resources'], 'readwrite')
  const resourceStore = transaction.objectStore('learning_resources')

  for (const resource of preparedResources) {
    const existing = existingResourceByUuid.get(resource.uuid)

    if (!existing) {
      resourcesAdded += 1
      resourceStore.put(resource)
      continue
    }

    const sameMetadata = existing.topicUuid === resource.topicUuid &&
      existing.title === resource.title &&
      existing.originalFileName === resource.originalFileName &&
      existing.format === resource.format &&
      existing.fileSizeBytes === resource.fileSizeBytes

    const sameContent = existing.format !== resource.format
      ? false
      : existing.format === 'pdf'
        ? existing.content instanceof Blob &&
          resource.content instanceof Blob &&
          await sha256(new Uint8Array(await existing.content.arrayBuffer())) ===
            await sha256(new Uint8Array(await resource.content.arrayBuffer()))
        : typeof existing.content === 'string' &&
          typeof resource.content === 'string' &&
          existing.content === resource.content

    if (sameMetadata && sameContent) {
      resourcesUnchanged += 1
    } else {
      resourcesUpdated += 1
      resourceStore.put({
        ...resource,
        ...(existing.archivePath ? { archivePath: existing.archivePath } : {}),
      })
    }
  }

  await transaction.done

  return {
    taxonomyAdded,
    taxonomyUpdated,
    taxonomyUnchanged,
    resourcesAdded,
    resourcesUpdated,
    resourcesUnchanged,
    fileName: file.name,
  }
}
