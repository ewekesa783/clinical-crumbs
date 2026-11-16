import { osceBookmarkRepository } from './repositories'
import type { OsceBookmark } from './types'

export function createOsceBookmarkKey(
  packageUuid: string,
  sectionId: string,
  stationId: string,
): string {
  return osceBookmarkRepository.createKey(
    packageUuid,
    sectionId,
    stationId,
  )
}

export async function isOsceStationBookmarked(options: {
  packageUuid: string
  sectionId: string
  stationId: string
}): Promise<boolean> {
  const key = createOsceBookmarkKey(
    options.packageUuid,
    options.sectionId,
    options.stationId,
  )

  return (await osceBookmarkRepository.get(key)) !== undefined
}

export async function addOsceBookmark(options: {
  packageUuid: string
  sectionId: string
  stationId: string
}): Promise<OsceBookmark> {
  const key = createOsceBookmarkKey(
    options.packageUuid,
    options.sectionId,
    options.stationId,
  )

  const existing = await osceBookmarkRepository.get(key)

  if (existing) {
    return existing
  }

  const bookmark: OsceBookmark = {
    key,
    packageUuid: options.packageUuid,
    sectionId: options.sectionId,
    stationId: options.stationId,
    dateAdded: new Date().toISOString(),
  }

  await osceBookmarkRepository.save(bookmark)

  return bookmark
}

export async function removeOsceBookmark(options: {
  packageUuid: string
  sectionId: string
  stationId: string
}): Promise<void> {
  const key = createOsceBookmarkKey(
    options.packageUuid,
    options.sectionId,
    options.stationId,
  )

  await osceBookmarkRepository.delete(key)
}

export async function toggleOsceBookmark(options: {
  packageUuid: string
  sectionId: string
  stationId: string
}): Promise<boolean> {
  const existing = await isOsceStationBookmarked(options)

  if (existing) {
    await removeOsceBookmark(options)
    return false
  }

  await addOsceBookmark(options)
  return true
}

export async function getOsceBookmarks(
  packageUuid?: string,
): Promise<OsceBookmark[]> {
  if (packageUuid) {
    return osceBookmarkRepository.getForPackage(packageUuid)
  }

  return osceBookmarkRepository.getAll()
}
