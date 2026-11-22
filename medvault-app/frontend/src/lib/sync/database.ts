import { openDB } from 'idb'

export const databasePromise = openDB('clinical-crumbs-web', 10, {
  upgrade(database) {
    if (!database.objectStoreNames.contains('device_identity')) {
      database.createObjectStore('device_identity')
    }

    if (!database.objectStoreNames.contains('sync_records')) {
      const records = database.createObjectStore('sync_records', {
        keyPath: 'key',
      })
      records.createIndex('by_entity', ['entityType', 'entityUuid'], {
        unique: true,
      })
    }

    if (!database.objectStoreNames.contains('sync_tombstones')) {
      const tombstones = database.createObjectStore('sync_tombstones', {
        keyPath: 'key',
      })
      tombstones.createIndex('by_entity', ['entityType', 'entityUuid'], {
        unique: true,
      })
    }

    if (!database.objectStoreNames.contains('taxonomy_nodes')) {
      database.createObjectStore('taxonomy_nodes', { keyPath: 'uuid' })
    }

    if (!database.objectStoreNames.contains('learning_resources')) {
      database.createObjectStore('learning_resources', { keyPath: 'uuid' })
    }

    if (!database.objectStoreNames.contains('highlights')) {
      const highlights = database.createObjectStore('highlights', {
        keyPath: 'id',
      })

      highlights.createIndex('by_resource', 'resourceUuid')
    }

    if (!database.objectStoreNames.contains('library_meta')) {
      database.createObjectStore('library_meta', { keyPath: 'key' })
    }

    if (!database.objectStoreNames.contains('reading_history')) {
      const history = database.createObjectStore('reading_history', {
        keyPath: 'resourceUuid',
      })
      history.createIndex('by_last_opened', 'lastOpenedAt')
    }

    if (!database.objectStoreNames.contains('bookmarks')) {
      const bookmarks = database.createObjectStore('bookmarks', {
        keyPath: 'resourceUuid',
      })
      bookmarks.createIndex('by_date_added', 'dateAdded')
    }

    if (!database.objectStoreNames.contains('question_bank_folders')) {
      const folders = database.createObjectStore('question_bank_folders', {
        keyPath: 'uuid',
      })
      folders.createIndex('by_parent', 'parentUuid')
    }

    if (!database.objectStoreNames.contains('question_bank_sessions')) {
      const sessions = database.createObjectStore('question_bank_sessions', {
        keyPath: 'uuid',
      })
      sessions.createIndex('by_folder', 'folderUuid')
    }

    if (!database.objectStoreNames.contains('question_bank_packages')) {
      database.createObjectStore('question_bank_packages', {
        keyPath: 'uuid',
      })
    }

    if (!database.objectStoreNames.contains('question_bank_progress')) {
      database.createObjectStore('question_bank_progress', {
        keyPath: 'sessionUuid',
      })
    }

    if (!database.objectStoreNames.contains('osce_packages')) {
      const packages = database.createObjectStore('osce_packages', {
        keyPath: 'uuid',
      })
      packages.createIndex('by_package_version', ['packageId', 'packageVersion'], {
        unique: true,
      })
    }

    if (!database.objectStoreNames.contains('osce_progress')) {
      const progress = database.createObjectStore('osce_progress', {
        keyPath: 'key',
      })
      progress.createIndex('by_package', 'packageUuid')
      progress.createIndex('by_station', ['packageUuid', 'sectionId', 'stationId'])
    }

    if (!database.objectStoreNames.contains('osce_bookmarks')) {
      const bookmarks = database.createObjectStore('osce_bookmarks', {
        keyPath: 'key',
      })
      bookmarks.createIndex('by_package', 'packageUuid')
      bookmarks.createIndex('by_date_added', 'dateAdded')
    }

    if (!database.objectStoreNames.contains('osce_assets')) {
      const assets = database.createObjectStore('osce_assets', {
        keyPath: 'key',
      })
      assets.createIndex('by_package', 'packageUuid')
    }

    if (!database.objectStoreNames.contains('notifications')) {
      const notifications = database.createObjectStore('notifications', {
        keyPath: 'id',
      })
      notifications.createIndex('by_created_at', 'createdAt')
    }

  },
})
