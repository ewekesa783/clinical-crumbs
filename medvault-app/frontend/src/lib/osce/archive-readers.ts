import JSZip from 'jszip'
import type {
  OsceCurriculumPackage,
  OsceManifest,
} from './types'

export interface ParsedOsceAsset {
  path: string
  blob: Blob
  mimeType: string
}

export interface ParsedOscePackage {
  curriculum: OsceCurriculumPackage
  curriculumJson: string
  manifest: OsceManifest | null
  assets: ParsedOsceAsset[]
}

export class InvalidOscePackageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidOscePackageError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(
  value: unknown,
  field: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidOscePackageError(
      `The OSCE package has a missing or invalid "${field}" field.`,
    )
  }

  return value
}

function parseJson(text: string, description: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new InvalidOscePackageError(
      `The ${description} does not contain valid JSON.`,
    )
  }
}

function requireNumber(
  value: unknown,
  field: string,
  minimum = 0,
): number {
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
    || value < minimum
  ) {
    throw new InvalidOscePackageError(
      `The OSCE package has a missing or invalid "${field}" numeric field.`,
    )
  }

  return value
}

function requireStringArray(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value)
    || !value.every(
      (item) => typeof item === 'string' && item.trim().length > 0,
    )
  ) {
    throw new InvalidOscePackageError(
      `The OSCE package has a missing or invalid "${field}" string array.`,
    )
  }

  return value
}

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new InvalidOscePackageError(
      `The OSCE package has a missing or invalid "${field}" object.`,
    )
  }

  return value
}

function validateCurriculum(value: unknown): OsceCurriculumPackage {
  if (!isRecord(value)) {
    throw new InvalidOscePackageError(
      'The curriculum JSON root must be an object.',
    )
  }

  requireString(value.format, 'format')
  requireString(value.formatVersion, 'formatVersion')
  requireString(value.packageId, 'packageId')
  requireString(value.packageVersion, 'packageVersion')
  requireString(value.packageName, 'packageName')
  requireString(value.generatedAt, 'generatedAt')
  requireString(value.description, 'description')
  requireString(value.disclaimer, 'disclaimer')

  if (!('publisher' in value)) {
    throw new InvalidOscePackageError(
      'The OSCE package is missing its publisher field.',
    )
  }

  if (value.format !== 'curriculum-package') {
    throw new InvalidOscePackageError(
      'Unsupported OSCE curriculum format. Expected "curriculum-package".',
    )
  }

  if (value.experience !== undefined) {
    const experience = requireObject(value.experience, 'experience')

    if (experience.type !== 'html') {
      throw new InvalidOscePackageError(
        'Unsupported OSCE experience type. Expected "html".',
      )
    }

    const entry = requireString(experience.entry, 'experience.entry')
    const segments = entry.split('/')

    if (
      !entry.startsWith('experiences/')
      || !/\.(html|htm)$/i.test(entry)
      || entry.startsWith('/')
      || entry.includes('\\')
      || segments.some((part) => part === '..' || part === '')
    ) {
      throw new InvalidOscePackageError(
        'The HTML experience entry must be a safe .html file inside the experiences folder.',
      )
    }
  }

  const curriculum = requireObject(value.curriculum, 'curriculum')
  requireString(curriculum.id, 'curriculum.id')
  requireString(curriculum.name, 'curriculum.name')
  requireString(curriculum.description, 'curriculum.description')

  if (!Array.isArray(curriculum.sections) || curriculum.sections.length === 0) {
    throw new InvalidOscePackageError(
      'The OSCE curriculum must contain at least one section.',
    )
  }

  const sectionIds = new Set<string>()

  for (const [sectionIndex, sectionValue] of curriculum.sections.entries()) {
    const sectionLabel = `curriculum.sections[${sectionIndex}]`
    const section = requireObject(sectionValue, sectionLabel)

    const sectionId = requireString(section.id, `${sectionLabel}.id`)
    requireString(section.name, `${sectionLabel}.name`)
    requireString(section.description, `${sectionLabel}.description`)
    requireString(section.contentType, `${sectionLabel}.contentType`)
    requireString(
      section.workingReferenceDate,
      `${sectionLabel}.workingReferenceDate`,
    )
    requireObject(section.meta, `${sectionLabel}.meta`)

    if (sectionIds.has(sectionId)) {
      throw new InvalidOscePackageError(
        `Duplicate OSCE section ID "${sectionId}".`,
      )
    }
    sectionIds.add(sectionId)

    if (!Array.isArray(section.index)) {
      throw new InvalidOscePackageError(
        `Section "${sectionId}" is missing its station index.`,
      )
    }

    if (!Array.isArray(section.stations)) {
      throw new InvalidOscePackageError(
        `Section "${sectionId}" is missing its station records.`,
      )
    }

    const indexedStations = new Map<string, Record<string, unknown>>()

    for (const [index, entryValue] of section.index.entries()) {
      const entry = requireObject(
        entryValue,
        `section "${sectionId}" index entry ${index + 1}`,
      )

      const stationId = requireString(
        entry.id,
        `section "${sectionId}" index entry ${index + 1} ID`,
      )

      requireNumber(entry.order, `index entry "${stationId}".order`, 1)
      requireString(entry.slug, `index entry "${stationId}".slug`)
      requireString(entry.title, `index entry "${stationId}".title`)
      requireString(entry.category, `index entry "${stationId}".category`)

      const difficulty = requireNumber(
        entry.difficulty,
        `index entry "${stationId}".difficulty`,
        1,
      )
      if (difficulty > 5) {
        throw new InvalidOscePackageError(
          `Station "${stationId}" has a difficulty outside the supported 1–5 range.`,
        )
      }

      requireString(
        entry.status,
        `index entry "${stationId}".status`,
      )

      if (indexedStations.has(stationId)) {
        throw new InvalidOscePackageError(
          `Section "${sectionId}" contains duplicate station index ID "${stationId}".`,
        )
      }

      indexedStations.set(stationId, entry)
    }

    const fullStations = new Set<string>()

    for (const [stationIndex, stationValue] of section.stations.entries()) {
      const station = requireObject(
        stationValue,
        `section "${sectionId}" station ${stationIndex + 1}`,
      )

      const stationId = requireString(
        station.id,
        `section "${sectionId}" station ${stationIndex + 1} ID`,
      )

      if (fullStations.has(stationId)) {
        throw new InvalidOscePackageError(
          `Section "${sectionId}" contains duplicate full station ID "${stationId}".`,
        )
      }

      const indexEntry = indexedStations.get(stationId)
      if (!indexEntry) {
        throw new InvalidOscePackageError(
          `Station "${stationId}" has no matching catalogue entry in section "${sectionId}".`,
        )
      }

      fullStations.add(stationId)

      const stationLabel = `station "${stationId}"`

      const order = requireNumber(station.order, `${stationLabel}.order`, 1)
      const slug = requireString(station.slug, `${stationLabel}.slug`)
      const title = requireString(station.title, `${stationLabel}.title`)
      const category = requireString(station.category, `${stationLabel}.category`)
      const difficulty = requireNumber(
        station.difficulty,
        `${stationLabel}.difficulty`,
        1,
      )
      const status = requireString(station.status, `${stationLabel}.status`)

      if (difficulty > 5) {
        throw new InvalidOscePackageError(
          `${stationLabel} has a difficulty outside the supported 1–5 range.`,
        )
      }

      for (const [field, actual] of Object.entries({
        order,
        slug,
        title,
        category,
        difficulty,
        status,
      })) {
        if (indexEntry[field] !== actual) {
          throw new InvalidOscePackageError(
            `${stationLabel} has a "${field}" value that does not match its catalogue entry.`,
          )
        }
      }

      requireString(station.version, `${stationLabel}.version`)

      const sourceRef = requireObject(
        station.sourceRef,
        `${stationLabel}.sourceRef`,
      )
      requireNumber(sourceRef.page, `${stationLabel}.sourceRef.page`, 1)
      requireString(sourceRef.edition, `${stationLabel}.sourceRef.edition`)

      requireStringArray(station.tags, `${stationLabel}.tags`)
      requireStringArray(station.checklist, `${stationLabel}.checklist`)
      requireStringArray(station.criticalError, `${stationLabel}.criticalError`)
      requireStringArray(station.majorOmissions, `${stationLabel}.majorOmissions`)
      requireStringArray(station.minorOmissions, `${stationLabel}.minorOmissions`)
      requireStringArray(station.modelAnswer, `${stationLabel}.modelAnswer`)
      requireStringArray(station.examinerQuestions, `${stationLabel}.examinerQuestions`)
      requireStringArray(station.takeaways, `${stationLabel}.takeaways`)

      const candidate = requireObject(
        station.candidate,
        `${stationLabel}.candidate`,
      )
      requireString(candidate.information, `${stationLabel}.candidate.information`)
      requireString(candidate.task, `${stationLabel}.candidate.task`)

      if (!Array.isArray(station.hiddenInformation)) {
        throw new InvalidOscePackageError(
          `${stationLabel}.hiddenInformation must be an array.`,
        )
      }

      const hiddenIds = new Set<string>()

      for (const [hiddenIndex, hiddenValue] of station.hiddenInformation.entries()) {
        const hidden = requireObject(
          hiddenValue,
          `${stationLabel}.hiddenInformation[${hiddenIndex}]`,
        )

        const hiddenId = requireString(
          hidden.id,
          `${stationLabel}.hiddenInformation[${hiddenIndex}].id`,
        )

        requireString(
          hidden.triggerType,
          `${stationLabel}.hiddenInformation "${hiddenId}".triggerType`,
        )
        requireString(
          hidden.triggerAction,
          `${stationLabel}.hiddenInformation "${hiddenId}".triggerAction`,
        )
        requireString(
          hidden.label,
          `${stationLabel}.hiddenInformation "${hiddenId}".label`,
        )
        requireString(
          hidden.content,
          `${stationLabel}.hiddenInformation "${hiddenId}".content`,
        )

        if (hiddenIds.has(hiddenId)) {
          throw new InvalidOscePackageError(
            `${stationLabel} contains duplicate hidden-information ID "${hiddenId}".`,
          )
        }
        hiddenIds.add(hiddenId)
      }

      const marking = requireObject(
        station.marking,
        `${stationLabel}.marking`,
      )
      requireNumber(marking.totalMarks, `${stationLabel}.marking.totalMarks`)

      if (!Array.isArray(marking.domains)) {
        throw new InvalidOscePackageError(
          `${stationLabel}.marking.domains must be an array.`,
        )
      }

      for (const [domainIndex, domainValue] of marking.domains.entries()) {
        const domain = requireObject(
          domainValue,
          `${stationLabel}.marking.domains[${domainIndex}]`,
        )
        requireString(
          domain.domain,
          `${stationLabel}.marking.domains[${domainIndex}].domain`,
        )
        requireNumber(
          domain.marks,
          `${stationLabel}.marking.domains[${domainIndex}].marks`,
        )
      }

      const reasoning = requireObject(
        station.reasoning,
        `${stationLabel}.reasoning`,
      )
      requireString(
        reasoning.interpretation,
        `${stationLabel}.reasoning.interpretation`,
      )
      requireStringArray(
        reasoning.differentials,
        `${stationLabel}.reasoning.differentials`,
      )
      requireString(
        reasoning.initialManagement,
        `${stationLabel}.reasoning.initialManagement`,
      )
      requireString(
        reasoning.highYield,
        `${stationLabel}.reasoning.highYield`,
      )
    }

    for (const [stationId, entry] of indexedStations) {
      if (
        String(entry.status).toLowerCase() === 'complete'
        && !fullStations.has(stationId)
      ) {
        throw new InvalidOscePackageError(
          `Station "${stationId}" is marked complete but has no full station record.`,
        )
      }
    }
  }

  return value as unknown as OsceCurriculumPackage
}

/**
 * Validate curriculum JSON when restoring an OSCE package through a
 * content archive rather than through the file-import workflow.
 * Reuse the validator used by normal OSCE imports.
 */
export function validateOsceCurriculumPackage(
  value: unknown,
): OsceCurriculumPackage {
  return validateCurriculum(value)
}

function validateManifest(value: unknown): OsceManifest {
  if (!isRecord(value)) {
    throw new InvalidOscePackageError(
      'The ZIP manifest must be a JSON object.',
    )
  }

  const manifest: OsceManifest = {
    packageId: requireString(value.packageId, 'manifest.packageId'),
    packageVersion: requireString(
      value.packageVersion,
      'manifest.packageVersion',
    ),
    format: requireString(value.format, 'manifest.format'),
    formatVersion: requireString(
      value.formatVersion,
      'manifest.formatVersion',
    ),
    entry: requireString(value.entry, 'manifest.entry'),
  }

  if (manifest.format !== 'curriculum-package') {
    throw new InvalidOscePackageError(
      'The ZIP manifest declares an unsupported package format.',
    )
  }

  if (manifest.entry.startsWith('/') ||
      manifest.entry.includes('\\') ||
      manifest.entry.split('/').some((part) => part === '..' || part === '')) {
    throw new InvalidOscePackageError(
      'The ZIP manifest contains an unsafe curriculum entry path.',
    )
  }

  return manifest
}

function validateManifestMatchesCurriculum(
  manifest: OsceManifest,
  curriculum: OsceCurriculumPackage,
): void {
  const fields: Array<keyof Pick<
    OsceManifest,
    'packageId' | 'packageVersion' | 'format' | 'formatVersion'
  >> = [
    'packageId',
    'packageVersion',
    'format',
    'formatVersion',
  ]

  for (const field of fields) {
    if (manifest[field] !== curriculum[field]) {
      throw new InvalidOscePackageError(
        `The ZIP manifest "${field}" does not match the curriculum JSON.`,
      )
    }
  }
}

async function decodeZipText(
  zip: JSZip,
  path: string,
  description: string,
): Promise<string> {
  const entry = zip.file(path)

  if (!entry || entry.dir) {
    throw new InvalidOscePackageError(
      `The ZIP archive is missing ${description} "${path}".`,
    )
  }

  const bytes = await entry.async('uint8array')

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new InvalidOscePackageError(
      `The ZIP ${description} is not valid UTF-8 text.`,
    )
  }
}

async function readStandaloneHtml(file: File): Promise<ParsedOscePackage> {
  const maximumFileSize = 8 * 1024 * 1024

  if (file.size === 0 || file.size > maximumFileSize) {
    throw new InvalidOscePackageError(
      'The HTML file is empty or exceeds the 8 MB file-size limit.',
    )
  }

  const bytes = await file.arrayBuffer()
  let html: string

  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new InvalidOscePackageError(
      'The selected HTML file is not valid UTF-8 text.',
    )
  }

  if (!/<html[\s>]/i.test(html) && !/<!doctype\s+html/i.test(html)) {
    throw new InvalidOscePackageError(
      'The selected file does not appear to be a complete HTML document.',
    )
  }

  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hash = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

  const originalBase = file.name.replace(/\.(html|htm)$/i, '')
  const packageName = originalBase.trim() || 'Interactive OSCE experience'
  const entry = 'experiences/experience.html'
  const now = new Date().toISOString()
  const stationId = 'html-experience'
  const sectionId = 'html-experience-section'

  const curriculum = {
    id: 'html-experience-curriculum',
    name: packageName,
    description: 'Interactive HTML OSCE experience',
    sections: [{
      id: sectionId,
      name: 'Interactive experience',
      description: 'Open the complete interactive HTML experience.',
      contentType: 'interactive-html',
      workingReferenceDate: now,
      meta: {},
      index: [{
        order: 1,
        id: stationId,
        slug: 'interactive-experience',
        title: packageName,
        category: 'Interactive experience',
        difficulty: 1,
        status: 'complete',
      }],
      stations: [{
        id: stationId,
        order: 1,
        slug: 'interactive-experience',
        title: packageName,
        category: 'Interactive experience',
        difficulty: 1,
        status: 'complete',
        version: '1.0.0',
        sourceRef: { page: 1, edition: 'Standalone HTML' },
        tags: ['interactive-html'],
        candidate: {
          information: 'Open the interactive experience.',
          task: 'Complete the activities presented in the experience.',
        },
        hiddenInformation: [],
        checklist: [],
        marking: { domains: [], totalMarks: 0 },
        criticalError: [],
        majorOmissions: [],
        minorOmissions: [],
        modelAnswer: [],
        reasoning: {
          interpretation: 'Presented within the interactive experience.',
          differentials: [],
          initialManagement: 'Presented within the interactive experience.',
          highYield: 'Presented within the interactive experience.',
        },
        examinerQuestions: [],
        takeaways: [],
      }],
    }],
  }

  const packageValue = {
    format: 'curriculum-package',
    formatVersion: '1.0',
    packageId: `html-${hash}`,
    packageVersion: '1.0.0',
    packageName,
    generatedAt: now,
    description: 'Standalone interactive HTML OSCE experience.',
    disclaimer: 'Use this learning resource alongside current clinical guidance.',
    publisher: 'Clinical Crumbs',
    curriculum,
    experience: { type: 'html' as const, entry },
  }

  return {
    curriculum: packageValue as unknown as OsceCurriculumPackage,
    curriculumJson: JSON.stringify(packageValue),
    manifest: null,
    assets: [{
      path: entry,
      blob: new Blob([bytes], { type: 'text/html' }),
      mimeType: 'text/html',
    }],
  }
}

async function readStandaloneJson(file: File): Promise<ParsedOscePackage> {
  let curriculumJson: string

  try {
    curriculumJson = new TextDecoder('utf-8', { fatal: true }).decode(
      await file.arrayBuffer(),
    )
  } catch {
    throw new InvalidOscePackageError(
      'The selected JSON file is not valid UTF-8 text.',
    )
  }

  const curriculum = validateCurriculum(
    parseJson(curriculumJson, 'OSCE curriculum file'),
  )

  return {
    curriculum,
    curriculumJson,
    manifest: null,
    assets: [],
  }
}

async function extractZipAssets(zip: JSZip): Promise<ParsedOsceAsset[]> {
  const supportedTypes: Record<string, string> = {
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

  const maximumFiles = 40
  const maximumFileSize = 8 * 1024 * 1024
  const maximumTotalSize = 30 * 1024 * 1024
  const assets: ParsedOsceAsset[] = []
  let totalSize = 0

  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue

    const isAsset = path.startsWith('assets/')
    const isExperience = path.startsWith('experiences/')
    if (!isAsset && !isExperience) continue

    const segments = path.split('/')
    if (
      path.startsWith('/')
      || path.includes('\\')
      || segments.some((part) => part === '..' || part === '')
    ) {
      throw new InvalidOscePackageError(
        `The ZIP archive contains an unsafe asset path "${path}".`,
      )
    }

    const extension = path.split('.').pop()?.toLowerCase() ?? ''
    const mimeType = supportedTypes[extension]

    if (!mimeType) {
      throw new InvalidOscePackageError(
        `Unsupported file type in the OSCE package: "${path}". Supported files include HTML, CSS, JavaScript, images and fonts.`,
      )
    }

    if (isExperience && !['html', 'htm', 'css', 'js', 'mjs'].includes(extension)) {
      throw new InvalidOscePackageError(
        `Only HTML, CSS and JavaScript files are allowed in the experiences folder: "${path}".`,
      )
    }

    if (assets.length >= maximumFiles) {
      throw new InvalidOscePackageError(
        `The OSCE package exceeds the limit of ${maximumFiles} files.`,
      )
    }

    const blob = await entry.async('blob')

    if (blob.size === 0 || blob.size > maximumFileSize) {
      throw new InvalidOscePackageError(
        `The file "${path}" is empty or exceeds the 8 MB per-file limit.`,
      )
    }

    totalSize += blob.size
    if (totalSize > maximumTotalSize) {
      throw new InvalidOscePackageError(
        'The OSCE package assets exceed the 30 MB total size limit.',
      )
    }

    assets.push({
      path,
      blob: new Blob([blob], { type: mimeType }),
      mimeType,
    })
  }

  return assets
}

async function readZip(file: File): Promise<ParsedOscePackage> {
  let zip: JSZip

  try {
    zip = await JSZip.loadAsync(await file.arrayBuffer(), {
      checkCRC32: true,
    })
  } catch {
    throw new InvalidOscePackageError(
      'The selected ZIP archive is invalid or has failed its integrity check.',
    )
  }

  const manifestJson = await decodeZipText(
    zip,
    'manifest.json',
    'manifest file',
  )

  const manifest = validateManifest(
    parseJson(manifestJson, 'OSCE ZIP manifest'),
  )

  const curriculumJson = await decodeZipText(
    zip,
    manifest.entry,
    'curriculum file',
  )

  const curriculum = validateCurriculum(
    parseJson(curriculumJson, 'OSCE curriculum file'),
  )

  validateManifestMatchesCurriculum(manifest, curriculum)

  const assets = await extractZipAssets(zip)

  if (
    curriculum.experience
    && !assets.some((asset) => asset.path === curriculum.experience?.entry)
  ) {
    throw new InvalidOscePackageError(
      `The declared HTML experience "${curriculum.experience.entry}" is missing from the ZIP archive.`,
    )
  }

  return {
    curriculum,
    curriculumJson,
    manifest,
    assets,
  }
}

export async function readOscePackageFile(
  file: File,
): Promise<ParsedOscePackage> {
  const extension = file.name.split('.').pop()?.toLowerCase()

  if (extension === 'json') {
    return readStandaloneJson(file)
  }

  if (extension === 'html' || extension === 'htm') {
    return readStandaloneHtml(file)
  }

  if (extension === 'zip') {
    return readZip(file)
  }

  throw new InvalidOscePackageError(
    'Unsupported OSCE file. Select a .zip package, .json curriculum or standalone .html experience.',
  )
}
