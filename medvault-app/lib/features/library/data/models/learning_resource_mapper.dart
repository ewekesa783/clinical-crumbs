import '../../../../core/database/sync_metadata_mapper.dart';
import '../../domain/entities/learning_resource.dart';
import 'learning_resource_model.dart';

class LearningResourceMapper {
  const LearningResourceMapper._();

  static LearningResource toDomain(LearningResourceModel model) {
    return LearningResource(
      uuid: model.uuid,
      topicUuid: model.topicUuid,
      title: model.title,
      originalFileName: model.originalFileName,
      relativeFilePath: model.relativeFilePath,
      fileSizeBytes: model.fileSizeBytes,
      importedAt: model.importedAt,
      provenance: _parseProvenance(model.provenance),
      syncMetadata:
          model.sync == null ? null : SyncMetadataMapper.toDomain(model.sync!),
    );
  }

  static LearningResourceModel toModel(LearningResource resource) {
    return LearningResourceModel()
      ..uuid = resource.uuid
      ..topicUuid = resource.topicUuid
      ..title = resource.title
      ..originalFileName = resource.originalFileName
      ..relativeFilePath = resource.relativeFilePath
      ..fileSizeBytes = resource.fileSizeBytes
      ..importedAt = resource.importedAt
      ..provenance = resource.provenance.name
      ..sync = resource.syncMetadata == null
          ? null
          : SyncMetadataMapper.toModel(resource.syncMetadata!);
  }

  static LearningResourceProvenance _parseProvenance(String? value) {
    if (value == null) {
      return LearningResourceProvenance.unknownLegacy;
    }

    return LearningResourceProvenance.values.firstWhere(
      (provenance) => provenance.name == value,
      orElse: () => LearningResourceProvenance.unknownLegacy,
    );
  }
}
