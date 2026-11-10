import 'supabase_sync_remote_data_source.dart';

/// Summary of one inbound synchronization batch.
class SyncApplyResult {
  const SyncApplyResult({
    required this.applied,
    required this.unchanged,
    required this.conflicts,
    required this.ignored,
  });

  final int applied;
  final int unchanged;
  final int conflicts;
  final int ignored;
}

/// A live local record ready to be uploaded.
class PendingSyncRecord {
  const PendingSyncRecord({
    required this.entityType,
    required this.entityUuid,
    required this.payload,
    required this.deviceUuid,
    required this.clientRevision,
    required this.expectedServerVersion,
  });

  final String entityType;
  final String entityUuid;
  final Map<String, dynamic> payload;
  final String deviceUuid;
  final int clientRevision;
  final int? expectedServerVersion;
}

/// A durable local deletion ready to be uploaded.
class PendingSyncTombstone {
  const PendingSyncTombstone({
    required this.entityType,
    required this.entityUuid,
    required this.deviceUuid,
    required this.clientRevision,
    required this.expectedServerVersion,
  });

  final String entityType;
  final String entityUuid;
  final String deviceUuid;
  final int clientRevision;
  final int? expectedServerVersion;
}

/// Database-neutral contract for local synchronization persistence.
abstract interface class LocalSyncDataSource {
  Future<List<PendingSyncRecord>> getPendingRecords();

  Future<List<PendingSyncTombstone>> getPendingTombstones();

  Future<SyncApplyResult> applyRemoteRecords(
    List<RemoteSyncRecord> remoteRecords,
  );

  Future<bool> acknowledgeRecordUpload({
    required String entityType,
    required String entityUuid,
    required int uploadedRevision,
    required String remoteId,
    required int serverVersion,
  });

  Future<bool> acknowledgeTombstoneUpload({
    required String entityType,
    required String entityUuid,
    required int uploadedRevision,
  });
}
