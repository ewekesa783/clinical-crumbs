import { openDB } from 'idb'

export const databasePromise = openDB('clinical-crumbs-web', 6, {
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

  },
})
