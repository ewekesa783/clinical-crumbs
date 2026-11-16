import { readOscePackageFile } from './archive-readers'
import { osceAssetRepository, oscePackageRepository } from './repositories'
import type { OscePackageRecord } from './types'

export class DuplicateOscePackageError extends Error {
  constructor(packageId: string, packageVersion: string) {
    super(
      `OSCE package "${packageId}" version "${packageVersion}" is already imported.`,
    )
    this.name = 'DuplicateOscePackageError'
  }
}

export async function importOscePackage(
  file: File,
): Promise<OscePackageRecord> {
  if (!file.name.trim()) {
    throw new Error('Select an OSCE package file to import.')
  }

  const parsed = await readOscePackageFile(file)
  const { curriculum, curriculumJson, manifest, assets } = parsed

  const existing = await oscePackageRepository.findByPackageVersion(
    curriculum.packageId,
    curriculum.packageVersion,
  )

  if (existing) {
    throw new DuplicateOscePackageError(
      curriculum.packageId,
      curriculum.packageVersion,
    )
  }

  const record: OscePackageRecord = {
    uuid: oscePackageRepository.createUuid(),
    packageId: curriculum.packageId,
    packageVersion: curriculum.packageVersion,
    packageName: curriculum.packageName,
    originalFileName: file.name,
    curriculumJson,
    manifest,
    importedAt: new Date().toISOString(),
  }

  try {
    await oscePackageRepository.save(record)

    if (assets.length > 0) {
      await osceAssetRepository.saveAssets(
        assets.map((asset) => ({
          key: [record.uuid, asset.path].join('::'),
          packageUuid: record.uuid,
          path: asset.path,
          blob: asset.blob,
          mimeType: asset.mimeType,
        })),
      )
    }
  } catch (error) {
    // Roll back any partial import if saving the package or its images fails.
    await Promise.allSettled([
      osceAssetRepository.deleteForPackage(record.uuid),
      oscePackageRepository.delete(record.uuid),
    ])

    // The unique IndexedDB index also protects against simultaneous imports.
    if (
      error instanceof DOMException &&
      error.name === 'ConstraintError'
    ) {
      throw new DuplicateOscePackageError(
        curriculum.packageId,
        curriculum.packageVersion,
      )
    }

    throw error
  }

  return record
}
