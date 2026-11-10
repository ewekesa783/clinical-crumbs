import 'package:isar/isar.dart';

import '../sync/sync_metadata_factory.dart';
import 'sync_metadata_mapper.dart';
import 'sync_metadata_model.dart';
import 'sync_tombstone_model.dart';

/// Writes durable deletion records inside an existing Isar write transaction.
class SyncTombstoneWriter {
  const SyncTombstoneWriter({
    required Isar isar,
    required SyncMetadataFactory metadataFactory,
  })  : _isar = isar,
        _metadataFactory = metadataFactory;

  final Isar _isar;
  final SyncMetadataFactory _metadataFactory;

  static const String note = 'note';
  static const String bookmark = 'bookmark';
  static const String history = 'history';
  static const String taxonomy = 'taxonomy';
  static const String learningResource = 'learning_resource';

  /// Inserts or updates the tombstone for an entity.
  ///
  /// Repeated deletion of the same revision is idempotent. If the entity was
  /// restored and subsequently deleted again, its newer active metadata
  /// produces a newer tombstone while reusing the existing Isar row.
  ///
  /// Must be called from an active Isar write transaction.
  Future<void> writeIfAbsent({
    required String entityType,
    required String entityUuid,
    required SyncMetadataModel currentSync,
  }) async {
    final existing = await _isar.syncTombstoneModels
        .filter()
        .entityTypeEqualTo(entityType)
        .entityUuidEqualTo(entityUuid)
        .findFirst();

    final deletedSync = _metadataFactory.markDeleted(
      SyncMetadataMapper.toDomain(currentSync),
    );

    final tombstone = SyncTombstoneModel()
      ..id = existing?.id ?? Isar.autoIncrement
      ..entityType = entityType
      ..entityUuid = entityUuid
      ..sync = SyncMetadataMapper.toModel(deletedSync);

    await _isar.syncTombstoneModels.put(tombstone);
  }
}
