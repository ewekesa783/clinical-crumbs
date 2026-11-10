import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/sync/sync_metadata.dart';
import 'package:medvault_app/core/sync/sync_metadata_factory.dart';
import 'package:medvault_app/core/time/clock.dart';

class FakeClock implements Clock {
  FakeClock(this.value);

  final DateTime value;

  @override
  DateTime now() => value;
}

void main() {
  test('creates initial metadata for a new local record', () {
    final createdAt = DateTime.utc(2026, 10, 5, 12, 30);
    final deviceIdentity = DeviceIdentity(deviceId: 'device-123');
    final clock = FakeClock(createdAt);

    final factory = SyncMetadataFactory(
      deviceIdentity: deviceIdentity,
      clock: clock,
    );

    final metadata = factory();

    expect(metadata.remoteId, isNull);
    expect(metadata.lastModifiedLocal, createdAt);
    expect(metadata.lastSyncedAt, isNull);
    expect(metadata.isDirty, isTrue);
    expect(metadata.isDeleted, isFalse);
    expect(metadata.deviceId, 'device-123');
    expect(metadata.syncRevision, 1);
  });

  test('marks existing metadata as a deletion tombstone', () {
    final now = DateTime.utc(2026, 10, 6, 9);
    final lastSyncedAt = DateTime.utc(2026, 10, 5, 15);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'deleting-device'),
      clock: FakeClock(now),
    );
    final current = SyncMetadata(
      remoteId: 'remote-456',
      lastModifiedLocal: DateTime.utc(2026, 10, 5, 12),
      lastSyncedAt: lastSyncedAt,
      isDirty: false,
      isDeleted: false,
      deviceId: 'original-device',
      syncRevision: 7,
    );

    final deleted = factory.markDeleted(current);

    expect(deleted.remoteId, 'remote-456');
    expect(deleted.lastModifiedLocal, now);
    expect(deleted.lastSyncedAt, lastSyncedAt);
    expect(deleted.isDirty, isTrue);
    expect(deleted.isDeleted, isTrue);
    expect(deleted.deviceId, 'deleting-device');
    expect(deleted.syncRevision, 8);
  });

  test('marking an existing tombstone is idempotent', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 10, 6)),
    );
    final current = SyncMetadata(
      remoteId: 'remote-456',
      lastModifiedLocal: DateTime.utc(2026, 10, 5),
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: true,
      deviceId: 'device-123',
      syncRevision: 8,
    );

    expect(factory.markDeleted(current), same(current));
  });

  test('marks an existing active record as locally modified', () {
    final now = DateTime.utc(2026, 10, 7, 10);
    final lastSyncedAt = DateTime.utc(2026, 10, 6, 15);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'editing-device'),
      clock: FakeClock(now),
    );
    final current = SyncMetadata(
      remoteId: 'remote-789',
      lastModifiedLocal: DateTime.utc(2026, 10, 6, 12),
      lastSyncedAt: lastSyncedAt,
      isDirty: false,
      isDeleted: false,
      deviceId: 'original-device',
      syncRevision: 4,
    );

    final modified = factory.markModified(current);

    expect(modified.remoteId, 'remote-789');
    expect(modified.lastModifiedLocal, now);
    expect(modified.lastSyncedAt, lastSyncedAt);
    expect(modified.isDirty, isTrue);
    expect(modified.isDeleted, isFalse);
    expect(modified.deviceId, 'editing-device');
    expect(modified.syncRevision, 5);
  });

  test('does not allow a tombstone to be marked as an ordinary edit', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 10, 7)),
    );
    final tombstone = SyncMetadata(
      remoteId: 'remote-789',
      lastModifiedLocal: DateTime.utc(2026, 10, 6),
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: true,
      deviceId: 'device-123',
      syncRevision: 5,
    );

    expect(
      () => factory.markModified(tombstone),
      throwsArgumentError,
    );
  });

  test('restoration supersedes the higher tombstone revision', () {
    final now = DateTime.utc(2026, 10, 8, 9);
    final lastSyncedAt = DateTime.utc(2026, 10, 7, 16);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'restoring-device'),
      clock: FakeClock(now),
    );
    final restored = SyncMetadata(
      remoteId: null,
      lastModifiedLocal: DateTime.utc(2026, 10, 5),
      lastSyncedAt: null,
      isDirty: false,
      isDeleted: false,
      deviceId: 'backup-device',
      syncRevision: 3,
    );
    final tombstone = SyncMetadata(
      remoteId: 'remote-789',
      lastModifiedLocal: DateTime.utc(2026, 10, 7),
      lastSyncedAt: lastSyncedAt,
      isDirty: true,
      isDeleted: true,
      deviceId: 'deleting-device',
      syncRevision: 8,
    );

    final result = factory.markRestored(
      restored: restored,
      tombstone: tombstone,
    );

    expect(result.remoteId, 'remote-789');
    expect(result.lastModifiedLocal, now);
    expect(result.lastSyncedAt, lastSyncedAt);
    expect(result.isDirty, isTrue);
    expect(result.isDeleted, isFalse);
    expect(result.deviceId, 'restoring-device');
    expect(result.syncRevision, 9);
  });

  test('restoration advances beyond the restored record if it is newer', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'restoring-device'),
      clock: FakeClock(DateTime.utc(2026, 10, 8)),
    );
    final restored = SyncMetadata(
      remoteId: 'remote-789',
      lastModifiedLocal: DateTime.utc(2026, 10, 7),
      lastSyncedAt: null,
      isDirty: false,
      isDeleted: false,
      deviceId: 'backup-device',
      syncRevision: 12,
    );
    final tombstone = SyncMetadata(
      remoteId: 'remote-789',
      lastModifiedLocal: DateTime.utc(2026, 10, 6),
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: true,
      deviceId: 'deleting-device',
      syncRevision: 8,
    );

    final result = factory.markRestored(
      restored: restored,
      tombstone: tombstone,
    );

    expect(result.syncRevision, 13);
  });

  test('restoration rejects metadata that is not a tombstone', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 10, 8)),
    );
    final restored = SyncMetadata(
      remoteId: null,
      lastModifiedLocal: DateTime.utc(2026, 10, 5),
      lastSyncedAt: null,
      isDirty: false,
      isDeleted: false,
      deviceId: 'backup-device',
      syncRevision: 3,
    );

    expect(
      () => factory.markRestored(
        restored: restored,
        tombstone: restored,
      ),
      throwsArgumentError,
    );
  });

  test('marks an uploaded record as synced without incrementing revision', () {
    final now = DateTime.utc(2026, 11, 3, 19);
    final modifiedAt = DateTime.utc(2026, 11, 2, 10);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'current-device'),
      clock: FakeClock(now),
    );
    final current = SyncMetadata(
      remoteId: null,
      lastModifiedLocal: modifiedAt,
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: false,
      deviceId: 'original-device',
      syncRevision: 6,
    );

    final synced = factory.markSynced(
      current: current,
      remoteId: 'remote-123',
      serverVersion: 1,
    );

    expect(synced.remoteId, 'remote-123');
    expect(synced.lastModifiedLocal, modifiedAt);
    expect(synced.lastSyncedAt, now);
    expect(synced.serverVersion, 1);
    expect(synced.isDirty, isFalse);
    expect(synced.isDeleted, isFalse);
    expect(synced.deviceId, 'original-device');
    expect(synced.syncRevision, 6);
  });

  test('does not acknowledge a deletion through ordinary sync metadata', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 11, 3)),
    );
    final tombstone = SyncMetadata(
      remoteId: 'remote-123',
      lastModifiedLocal: DateTime.utc(2026, 11, 2),
      lastSyncedAt: null,
      isDirty: true,
      isDeleted: true,
      deviceId: 'device-123',
      syncRevision: 7,
    );

    expect(
      () => factory.markSynced(
        current: tombstone,
        remoteId: 'remote-123',
        serverVersion: 2,
      ),
      throwsArgumentError,
    );
  });

  test('rejects invalid server acknowledgement details', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 11, 3)),
    );
    final current = SyncMetadata(
      lastModifiedLocal: DateTime.utc(2026, 11, 2),
      isDirty: true,
      isDeleted: false,
      deviceId: 'device-123',
      syncRevision: 1,
    );

    expect(
      () => factory.markSynced(
        current: current,
        remoteId: ' ',
        serverVersion: 1,
      ),
      throwsArgumentError,
    );
    expect(
      () => factory.markSynced(
        current: current,
        remoteId: 'remote-123',
        serverVersion: 0,
      ),
      throwsArgumentError,
    );
  });

  test('acknowledges the exact uploaded revision as clean', () {
    final now = DateTime.utc(2026, 11, 3, 20);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(now),
    );
    final current = SyncMetadata(
      lastModifiedLocal: DateTime.utc(2026, 11, 3, 19),
      isDirty: true,
      isDeleted: false,
      deviceId: 'device-123',
      syncRevision: 6,
    );

    final result = factory.acknowledgeUpload(
      current: current,
      remoteId: 'remote-123',
      serverVersion: 2,
      uploadedRevision: 6,
    );

    expect(result.remoteId, 'remote-123');
    expect(result.serverVersion, 2);
    expect(result.lastSyncedAt, now);
    expect(result.lastModifiedLocal, current.lastModifiedLocal);
    expect(result.isDirty, isFalse);
    expect(result.syncRevision, 6);
  });

  test('preserves a newer local edit after acknowledging an older upload', () {
    final now = DateTime.utc(2026, 11, 3, 21);
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(now),
    );
    final current = SyncMetadata(
      remoteId: null,
      lastModifiedLocal: DateTime.utc(2026, 11, 3, 20, 30),
      isDirty: true,
      isDeleted: false,
      deviceId: 'device-123',
      syncRevision: 7,
    );

    final result = factory.acknowledgeUpload(
      current: current,
      remoteId: 'remote-123',
      serverVersion: 2,
      uploadedRevision: 6,
    );

    expect(result.remoteId, 'remote-123');
    expect(result.serverVersion, 2);
    expect(result.lastSyncedAt, now);
    expect(result.lastModifiedLocal, current.lastModifiedLocal);
    expect(result.isDirty, isTrue);
    expect(result.isDeleted, isFalse);
    expect(result.deviceId, current.deviceId);
    expect(result.syncRevision, 7);
  });

  test('rejects invalid uploaded revisions', () {
    final factory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'device-123'),
      clock: FakeClock(DateTime.utc(2026, 11, 3)),
    );
    final current = SyncMetadata(
      lastModifiedLocal: DateTime.utc(2026, 11, 2),
      isDirty: true,
      isDeleted: false,
      deviceId: 'device-123',
      syncRevision: 6,
    );

    expect(
      () => factory.acknowledgeUpload(
        current: current,
        remoteId: 'remote-123',
        serverVersion: 2,
        uploadedRevision: 0,
      ),
      throwsArgumentError,
    );
    expect(
      () => factory.acknowledgeUpload(
        current: current,
        remoteId: 'remote-123',
        serverVersion: 2,
        uploadedRevision: 7,
      ),
      throwsArgumentError,
    );
  });
}
