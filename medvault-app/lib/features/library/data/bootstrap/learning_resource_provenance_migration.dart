import 'package:isar/isar.dart';

import '../models/learning_resource_model.dart';
import 'starter_content_ledger.dart';

/// Conservatively classifies legacy resources using positive starter-ledger
/// evidence. Resources absent from the ledger remain unresolved.
class LearningResourceProvenanceMigration {
  LearningResourceProvenanceMigration({
    required Isar isar,
    required StarterContentLedger ledger,
  })  : _isar = isar,
        _ledger = ledger;

  final Isar _isar;
  final StarterContentLedger _ledger;

  /// Marks only null-provenance resources confirmed by the starter ledger.
  ///
  /// Safe to run repeatedly. It never changes personal, published, or
  /// explicitly unknownLegacy records.
  Future<int> migrate() async {
    final knownUuids = _ledger.knownResourceUuids;
    if (knownUuids.isEmpty) return 0;

    final resources = await _isar.learningResourceModels.where().findAll();
    final confirmedPublished = resources
        .where(
          (resource) =>
              resource.provenance == null && knownUuids.contains(resource.uuid),
        )
        .toList();

    if (confirmedPublished.isEmpty) return 0;

    for (final resource in confirmedPublished) {
      resource.provenance = 'published';
    }

    await _isar.writeTxn(() async {
      await _isar.learningResourceModels.putAll(confirmedPublished);
    });

    return confirmedPublished.length;
  }
}
