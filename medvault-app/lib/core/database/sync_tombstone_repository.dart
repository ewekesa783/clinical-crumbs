import 'package:isar/isar.dart';

import 'sync_tombstone_model.dart';

/// Reads pending deletion records and safely acknowledges remote uploads.
class SyncTombstoneRepository {
  const SyncTombstoneRepository(this._isar);

  final Isar _isar;

  Future<List<SyncTombstoneModel>> getAll() {
    return _isar.syncTombstoneModels.where().findAll();
  }

  /// Removes a tombstone only when it is still the exact revision uploaded.
  ///
  /// Returns false if the tombstone no longer exists or has since changed.
  Future<bool> acknowledgeIfRevisionMatches({
    required String entityType,
    required String entityUuid,
    required int syncRevision,
  }) async {
    return _isar.writeTxn(() async {
      final tombstone = await _isar.syncTombstoneModels
          .filter()
          .entityTypeEqualTo(entityType)
          .entityUuidEqualTo(entityUuid)
          .findFirst();

      if (tombstone == null || tombstone.sync.syncRevision != syncRevision) {
        return false;
      }

      await _isar.syncTombstoneModels.delete(tombstone.id);
      return true;
    });
  }
}
