import 'package:isar/isar.dart';

import 'sync_metadata_model.dart';

part 'sync_tombstone_model.g.dart';

/// Persistent deletion record retained until remote devices acknowledge it.
@collection
class SyncTombstoneModel {
  Id id = Isar.autoIncrement;

  /// Stable entity category, e.g. note, bookmark, history or taxonomy.
  @Index(composite: [CompositeIndex('entityUuid')], unique: true)
  late String entityType;

  /// UUID of the deleted entity.
  late String entityUuid;

  late SyncMetadataModel sync;
}
