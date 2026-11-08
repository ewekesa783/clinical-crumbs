import { registerCurrentDevice } from './device-registration'
import { localSync } from './local-sync'
import { syncRemote } from './remote-sync'

export interface SyncResult {
  uploaded: number
  downloaded: number
  unchanged: number
  conflicts: number
  conflictDetails: string[]
  ignored: number
}

const PAGE_SIZE = 200

export class SyncCoordinator {
  private running = false

  async sync(): Promise<SyncResult> {
    if (this.running) {
      throw new Error('A sync operation is already in progress.')
    }

    this.running = true

    try {
      // Register this browser installation before accessing sync records.
      await registerCurrentDevice()

      // Download every page before applying local changes.
      const remoteRecords = []
      let offset = 0

      while (true) {
        const page = await syncRemote.fetchRecordsPage(offset, PAGE_SIZE)
        remoteRecords.push(...page)

        if (page.length < PAGE_SIZE) break
        offset += page.length
      }

      const applied = await localSync.applyRemoteRecords(remoteRecords)

      let uploaded = 0
      let conflicts = applied.conflicts

      // Upload live records in the order supplied by the local data source.
      for (const record of await localSync.getPendingRecords()) {
        const remote = await syncRemote.writeRecord({
          ...record,
          isDeleted: false,
        })

        if (!remote) {
          conflicts++
          continue
        }

        const acknowledged = await localSync.acknowledgeRecordUpload({
          entityType: record.entityType,
          entityUuid: record.entityUuid,
          uploadedRevision: record.clientRevision,
          remoteId: remote.id,
          serverVersion: remote.serverVersion,
        })

        if (acknowledged) {
          uploaded++
        } else {
          conflicts++
        }
      }

      // Tombstones are uploaded after live records.
      for (const tombstone of await localSync.getPendingTombstones()) {
        const remote = await syncRemote.writeRecord({
          entityType: tombstone.entityType,
          entityUuid: tombstone.entityUuid,
          payload: {},
          deviceUuid: tombstone.deviceUuid,
          clientRevision: tombstone.clientRevision,
          expectedServerVersion: tombstone.expectedServerVersion,
          isDeleted: true,
        })

        if (!remote) {
          conflicts++
          continue
        }

        const acknowledged = await localSync.acknowledgeTombstoneUpload({
          entityType: tombstone.entityType,
          entityUuid: tombstone.entityUuid,
          uploadedRevision: tombstone.clientRevision,
        })

        if (acknowledged) {
          uploaded++
        } else {
          conflicts++
        }
      }

      return {
        uploaded,
        downloaded: applied.applied,
        unchanged: applied.unchanged,
        conflicts,
        conflictDetails: applied.conflictDetails,
        ignored: applied.ignored,
      }
    } finally {
      this.running = false
    }
  }
}

export const syncCoordinator = new SyncCoordinator()
