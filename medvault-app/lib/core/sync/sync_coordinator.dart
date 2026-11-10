import 'local_sync_data_source.dart';
import 'supabase_sync_remote_data_source.dart';

class SyncResult {
  const SyncResult({
    required this.uploaded,
    required this.downloaded,
    required this.unchanged,
    required this.conflicts,
    required this.ignored,
  });

  final int uploaded;
  final int downloaded;
  final int unchanged;
  final int conflicts;
  final int ignored;
}

/// Coordinates bidirectional synchronization while leaving local Isar as
/// the source of truth.
class SyncCoordinator {
  SyncCoordinator({
    required LocalSyncDataSource local,
    required SupabaseSyncRemoteDataSource remote,
  })  : _local = local,
        _remote = remote;

  final LocalSyncDataSource _local;
  final SupabaseSyncRemoteDataSource _remote;

  bool _isRunning = false;

  Future<SyncResult> sync() async {
    if (_isRunning) {
      throw StateError('A synchronization is already in progress.');
    }

    _isRunning = true;

    try {
      // 1. Download all remote pages before applying any local changes.
      final remoteRecords = <RemoteSyncRecord>[];
      const pageSize = 200;
      var offset = 0;

      while (true) {
        final page = await _remote.fetchRecordsPage(
          offset: offset,
          pageSize: pageSize,
        );

        remoteRecords.addAll(page);
        if (page.length < pageSize) break;

        offset += page.length;
      }

      // 2. Merge remote changes without overwriting dirty local data.
      final applyResult = await _local.applyRemoteRecords(remoteRecords);

      var uploaded = 0;
      var conflicts = applyResult.conflicts;

      // 3. Upload pending live records.
      final pendingRecords = await _local.getPendingRecords();

      for (final record in pendingRecords) {
        final response = await _remote.writeRecord(
          entityType: record.entityType,
          entityUuid: record.entityUuid,
          payload: record.payload,
          deviceUuid: record.deviceUuid,
          clientRevision: record.clientRevision,
          expectedServerVersion: record.expectedServerVersion,
          isDeleted: false,
        );

        if (response == null) {
          conflicts++;
          continue;
        }

        final acknowledged = await _local.acknowledgeRecordUpload(
          entityType: record.entityType,
          entityUuid: record.entityUuid,
          uploadedRevision: record.clientRevision,
          remoteId: response.id,
          serverVersion: response.serverVersion,
        );

        if (acknowledged) {
          uploaded++;
        } else {
          conflicts++;
        }
      }

      // 4. Upload pending deletions separately from live records.
      final pendingTombstones = await _local.getPendingTombstones();

      for (final tombstone in pendingTombstones) {
        final response = await _remote.writeRecord(
          entityType: tombstone.entityType,
          entityUuid: tombstone.entityUuid,
          payload: const <String, dynamic>{},
          deviceUuid: tombstone.deviceUuid,
          clientRevision: tombstone.clientRevision,
          expectedServerVersion: tombstone.expectedServerVersion,
          isDeleted: true,
        );

        if (response == null) {
          conflicts++;
          continue;
        }

        final acknowledged = await _local.acknowledgeTombstoneUpload(
          entityType: tombstone.entityType,
          entityUuid: tombstone.entityUuid,
          uploadedRevision: tombstone.clientRevision,
        );

        if (acknowledged) {
          uploaded++;
        } else {
          conflicts++;
        }
      }

      return SyncResult(
        uploaded: uploaded,
        downloaded: applyResult.applied,
        unchanged: applyResult.unchanged,
        conflicts: conflicts,
        ignored: applyResult.ignored,
      );
    } finally {
      _isRunning = false;
    }
  }
}
