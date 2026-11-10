import '../storage/device_identity.dart';
import '../time/clock.dart';
import 'sync_metadata.dart';

/// Creates and advances synchronization metadata for local record changes.
class SyncMetadataFactory {
  const SyncMetadataFactory({
    required DeviceIdentity deviceIdentity,
    required Clock clock,
  })  : _deviceIdentity = deviceIdentity,
        _clock = clock;

  final DeviceIdentity _deviceIdentity;
  final Clock _clock;

  /// Creates initial metadata for a newly created local record.
  SyncMetadata call() {
    return SyncMetadata(
      remoteId: null,
      lastModifiedLocal: _clock.now(),
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: false,
      deviceId: _deviceIdentity.deviceId,
      syncRevision: 1,
    );
  }

  /// Records successful remote acknowledgement without creating a revision.
  ///
  /// The caller must verify that the local revision still matches the
  /// revision that was uploaded before applying this metadata.
  /// Acknowledges an uploaded revision without losing newer local edits.
  ///
  /// If the local revision advanced while the upload was in flight, the
  /// returned server identity/version is retained but the record stays dirty.
  SyncMetadata acknowledgeUpload({
    required SyncMetadata current,
    required String remoteId,
    required int serverVersion,
    required int uploadedRevision,
  }) {
    if (uploadedRevision < 1 || uploadedRevision > current.syncRevision) {
      throw ArgumentError.value(
        uploadedRevision,
        'uploadedRevision',
        'Must be positive and no greater than the current revision.',
      );
    }

    if (current.syncRevision == uploadedRevision) {
      return markSynced(
        current: current,
        remoteId: remoteId,
        serverVersion: serverVersion,
      );
    }

    if (current.isDeleted) {
      throw ArgumentError.value(
        current,
        'current',
        'Deleted records must be acknowledged through their tombstones.',
      );
    }
    if (remoteId.trim().isEmpty) {
      throw ArgumentError.value(remoteId, 'remoteId', 'Must not be empty.');
    }
    if (serverVersion < 1) {
      throw ArgumentError.value(
        serverVersion,
        'serverVersion',
        'Must be at least 1.',
      );
    }

    return SyncMetadata(
      remoteId: remoteId,
      lastModifiedLocal: current.lastModifiedLocal,
      lastSyncedAt: _clock.now(),
      serverVersion: serverVersion,
      isDirty: true,
      isDeleted: false,
      deviceId: current.deviceId,
      syncRevision: current.syncRevision,
    );
  }

  SyncMetadata markSynced({
    required SyncMetadata current,
    required String remoteId,
    required int serverVersion,
  }) {
    if (current.isDeleted) {
      throw ArgumentError.value(
        current,
        'current',
        'Deleted records must be acknowledged through their tombstones.',
      );
    }
    if (remoteId.trim().isEmpty) {
      throw ArgumentError.value(remoteId, 'remoteId', 'Must not be empty.');
    }
    if (serverVersion < 1) {
      throw ArgumentError.value(
        serverVersion,
        'serverVersion',
        'Must be at least 1.',
      );
    }

    return SyncMetadata(
      remoteId: remoteId,
      lastModifiedLocal: current.lastModifiedLocal,
      lastSyncedAt: _clock.now(),
      serverVersion: serverVersion,
      isDirty: false,
      isDeleted: false,
      deviceId: current.deviceId,
      syncRevision: current.syncRevision,
    );
  }

  /// Marks an existing active record as locally modified.
  ///
  /// Preserves its remote link and last successful sync timestamp.
  SyncMetadata markModified(SyncMetadata current) {
    if (current.isDeleted) {
      throw ArgumentError.value(
        current,
        'current',
        'A deleted record must be restored before it can be modified.',
      );
    }

    return SyncMetadata(
      remoteId: current.remoteId,
      lastModifiedLocal: _clock.now(),
      lastSyncedAt: current.lastSyncedAt,
      serverVersion: current.serverVersion,
      isDirty: true,
      isDeleted: false,
      deviceId: _deviceIdentity.deviceId,
      syncRevision: current.syncRevision + 1,
    );
  }

  /// Creates a new active revision that supersedes a deletion tombstone.
  ///
  /// The resulting revision is greater than both the restored record's
  /// revision and the tombstone's revision.
  SyncMetadata markRestored({
    required SyncMetadata restored,
    required SyncMetadata tombstone,
  }) {
    if (!tombstone.isDeleted) {
      throw ArgumentError.value(
        tombstone,
        'tombstone',
        'Restoration requires deletion metadata.',
      );
    }

    return SyncMetadata(
      remoteId: tombstone.remoteId ?? restored.remoteId,
      lastModifiedLocal: _clock.now(),
      lastSyncedAt: tombstone.lastSyncedAt ?? restored.lastSyncedAt,
      serverVersion: tombstone.serverVersion ?? restored.serverVersion,
      isDirty: true,
      isDeleted: false,
      deviceId: _deviceIdentity.deviceId,
      syncRevision: (restored.syncRevision > tombstone.syncRevision
              ? restored.syncRevision
              : tombstone.syncRevision) +
          1,
    );
  }

  /// Creates a deletion tombstone while preserving the record's remote link.
  ///
  /// Repeated deletion is idempotent and does not increment the revision
  /// again.
  SyncMetadata markDeleted(SyncMetadata current) {
    if (current.isDeleted) return current;

    return SyncMetadata(
      remoteId: current.remoteId,
      lastModifiedLocal: _clock.now(),
      lastSyncedAt: current.lastSyncedAt,
      serverVersion: current.serverVersion,
      isDirty: true,
      isDeleted: true,
      deviceId: _deviceIdentity.deviceId,
      syncRevision: current.syncRevision + 1,
    );
  }
}
