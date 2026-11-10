import 'package:isar/isar.dart';

import '../../../../core/database/sync_metadata_mapper.dart';
import '../../../../core/database/sync_tombstone_writer.dart';
import '../../../../core/sync/sync_metadata_factory.dart';
import '../../domain/entities/learning_resource.dart';
import '../../domain/repositories/learning_resource_repository.dart';
import '../models/learning_resource_mapper.dart';
import '../models/learning_resource_model.dart';

/// Isar-backed persistence for locally stored learning-resource metadata.
class IsarLearningResourceRepository implements LearningResourceRepository {
  IsarLearningResourceRepository(this._isar, this._metadataFactory);

  final Isar _isar;
  final SyncMetadataFactory _metadataFactory;

  @override
  Future<void> save(LearningResource resource) async {
    final model = LearningResourceMapper.toModel(resource);

    final existing = await _isar.learningResourceModels
        .where()
        .uuidEqualTo(model.uuid)
        .findFirst();

    if (existing != null) {
      model.id = existing.id;

      // A default/legacy value from an update must not erase known provenance.
      if (resource.provenance == LearningResourceProvenance.unknownLegacy &&
          existing.provenance != null &&
          existing.provenance !=
              LearningResourceProvenance.unknownLegacy.name) {
        model.provenance = existing.provenance;
      }
    }

    final provenance = model.provenance;
    if (provenance == LearningResourceProvenance.personal.name) {
      if (existing?.sync != null) {
        model.sync = SyncMetadataMapper.toModel(
          _metadataFactory.markModified(
            SyncMetadataMapper.toDomain(existing!.sync!),
          ),
        );
      } else {
        model.sync = resource.syncMetadata == null
            ? SyncMetadataMapper.toModel(_metadataFactory())
            : SyncMetadataMapper.toModel(resource.syncMetadata!);
      }
    } else {
      // Keep any existing metadata intact, but do not create personal-sync
      // metadata for published or unclassified legacy resources.
      model.sync ??= existing?.sync;
    }

    await _isar.writeTxn(() async {
      await _isar.learningResourceModels.put(model);
    });
  }

  @override
  Future<LearningResource?> getByUuid(String uuid) async {
    final model = await _isar.learningResourceModels
        .where()
        .uuidEqualTo(uuid)
        .findFirst();

    if (model == null) return null;
    return LearningResourceMapper.toDomain(model);
  }

  @override
  Future<List<LearningResource>> getByTopicUuid(String topicUuid) async {
    final models = await _isar.learningResourceModels
        .where()
        .topicUuidEqualTo(topicUuid)
        .sortByTitle()
        .findAll();

    return models.map(LearningResourceMapper.toDomain).toList();
  }

  @override
  Future<List<LearningResource>> getAll() async {
    final models = await _isar.learningResourceModels.where().findAll();
    return models.map(LearningResourceMapper.toDomain).toList();
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _isar.writeTxn(() async {
      final model = await _isar.learningResourceModels
          .where()
          .uuidEqualTo(uuid)
          .findFirst();

      if (model == null) return;

      if (model.provenance == LearningResourceProvenance.personal.name) {
        final currentSync =
            model.sync ?? SyncMetadataMapper.toModel(_metadataFactory());
        final tombstoneWriter = SyncTombstoneWriter(
          isar: _isar,
          metadataFactory: _metadataFactory,
        );

        await tombstoneWriter.writeIfAbsent(
          entityType: SyncTombstoneWriter.learningResource,
          entityUuid: model.uuid,
          currentSync: currentSync,
        );
      }

      await _isar.learningResourceModels.delete(model.id);
    });
  }
}
