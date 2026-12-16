import { databasePromise } from '../sync/database'
import type {
  OsceAssetRecord,
  OsceBookmark,
  OscePackageRecord,
  OsceStationProgress,
} from './types'

function createUuid(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('Secure UUID generation is not available in this browser.')
  }

  return globalThis.crypto.randomUUID()
}

export const oscePackageRepository = {
  createUuid,

  async get(uuid: string): Promise<OscePackageRecord | undefined> {
    const database = await databasePromise
    return database.get('osce_packages', uuid)
  },

  async getAll(): Promise<OscePackageRecord[]> {
    const database = await databasePromise
    return database.getAll('osce_packages')
  },

  async findByPackageVersion(
    packageId: string,
    packageVersion: string,
  ): Promise<OscePackageRecord | undefined> {
    const database = await databasePromise

    return database.getFromIndex(
      'osce_packages',
      'by_package_version',
      [packageId, packageVersion],
    )
  },

  async save(record: OscePackageRecord): Promise<void> {
    const database = await databasePromise
    await database.put('osce_packages', record)
  },

  async rename(uuid: string, packageName: string): Promise<void> {
    const database = await databasePromise
    const record = await database.get('osce_packages', uuid)
    if (!record) throw new Error('OSCE package not found.')
    await database.put('osce_packages', { ...record, packageName })
  },
  async delete(uuid: string): Promise<void> {
    const database = await databasePromise
    const transaction = database.transaction(
      ['osce_packages', 'osce_progress', 'osce_bookmarks', 'osce_assets'],
      'readwrite',
    )
    const progress = transaction.objectStore('osce_progress')
    const bookmarks = transaction.objectStore('osce_bookmarks')
    const assets = transaction.objectStore('osce_assets')

    const [progressKeys, bookmarkKeys, assetKeys] = await Promise.all([
      progress.index('by_package').getAllKeys(uuid),
      bookmarks.index('by_package').getAllKeys(uuid),
      assets.index('by_package').getAllKeys(uuid),
    ])

    await Promise.all([
      ...progressKeys.map((key) => progress.delete(key)),
      ...bookmarkKeys.map((key) => bookmarks.delete(key)),
      ...assetKeys.map((key) => assets.delete(key)),
      transaction.objectStore('osce_packages').delete(uuid),
    ])
    await transaction.done
  },
}

export const osceAssetRepository = {
  async saveAssets(assets: OsceAssetRecord[]): Promise<void> {
    if (assets.length === 0) return

    const database = await databasePromise
    const transaction = database.transaction('osce_assets', 'readwrite')

    await Promise.all(assets.map((asset) => transaction.store.put(asset)))
    await transaction.done
  },

  async getForPackage(packageUuid: string): Promise<OsceAssetRecord[]> {
    const database = await databasePromise

    return database.getAllFromIndex(
      'osce_assets',
      'by_package',
      packageUuid,
    )
  },

  async deleteForPackage(packageUuid: string): Promise<void> {
    const database = await databasePromise
    const transaction = database.transaction('osce_assets', 'readwrite')
    const assets = await transaction.store.index('by_package').getAll(packageUuid)

    await Promise.all(assets.map((asset) => transaction.store.delete(asset.key)))
    await transaction.done
  },
}

export const osceProgressRepository = {
  createUuid,

  async get(key: string): Promise<OsceStationProgress | undefined> {
    const database = await databasePromise
    return database.get('osce_progress', key)
  },

  async getForStation(
    packageUuid: string,
    sectionId: string,
    stationId: string,
  ): Promise<OsceStationProgress | undefined> {
    const database = await databasePromise
    const key = [packageUuid, sectionId, stationId].join('::')
    return database.get('osce_progress', key)
  },

  async getForPackage(packageUuid: string): Promise<OsceStationProgress[]> {
    const database = await databasePromise

    return database.getAllFromIndex(
      'osce_progress',
      'by_package',
      packageUuid,
    )
  },

  async save(progress: OsceStationProgress): Promise<void> {
    const database = await databasePromise
    await database.put('osce_progress', progress)
    void import('../sync/progress-sync')
      .then((sync) => sync.enqueueOsceProgress(progress.key))
      .catch(() => undefined)
  },

  async delete(key: string): Promise<void> {
    const database = await databasePromise
    await database.delete('osce_progress', key)
  },

  createKey(
    packageUuid: string,
    sectionId: string,
    stationId: string,
  ): string {
    return [packageUuid, sectionId, stationId].join('::')
  },
}

export const osceBookmarkRepository = {
  createUuid,

  async get(key: string): Promise<OsceBookmark | undefined> {
    const database = await databasePromise
    return database.get('osce_bookmarks', key)
  },

  async getForPackage(packageUuid: string): Promise<OsceBookmark[]> {
    const database = await databasePromise

    return database.getAllFromIndex(
      'osce_bookmarks',
      'by_package',
      packageUuid,
    )
  },

  async getAll(): Promise<OsceBookmark[]> {
    const database = await databasePromise
    return database.getAll('osce_bookmarks')
  },

  async save(bookmark: OsceBookmark): Promise<void> {
    const database = await databasePromise
    await database.put('osce_bookmarks', bookmark)
    void import('../sync/progress-sync')
      .then((sync) => sync.enqueueOsceBookmark(bookmark))
      .catch(() => undefined)
  },

  async delete(key: string): Promise<void> {
    const database = await databasePromise
    await database.delete('osce_bookmarks', key)
    void import('../sync/progress-sync')
      .then((sync) => sync.enqueueOsceBookmarkRemoval(key))
      .catch(() => undefined)
  },

  createKey(
    packageUuid: string,
    sectionId: string,
    stationId: string,
  ): string {
    return [packageUuid, sectionId, stationId].join('::')
  },
}
