import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/features/library/data/models/learning_resource_mapper.dart';
import 'package:medvault_app/features/library/domain/entities/learning_resource.dart';

LearningResource _resource({
  LearningResourceProvenance provenance =
      LearningResourceProvenance.unknownLegacy,
}) {
  return LearningResource(
    uuid: 'resource-1',
    topicUuid: 'topic-1',
    title: 'Cardiology',
    originalFileName: 'cardiology.pdf',
    relativeFilePath: 'learning_resources/pdfs/cardiology.pdf',
    fileSizeBytes: 1024,
    importedAt: DateTime.utc(2026, 1, 1),
    provenance: provenance,
  );
}

void main() {
  group('LearningResourceMapper provenance', () {
    for (final provenance in LearningResourceProvenance.values) {
      test('round-trips ${provenance.name}', () {
        final model = LearningResourceMapper.toModel(
          _resource(provenance: provenance),
        );

        expect(model.provenance, provenance.name);
        expect(
          LearningResourceMapper.toDomain(model).provenance,
          provenance,
        );
      });
    }

    test('maps a null model value to unknownLegacy', () {
      final model = LearningResourceMapper.toModel(_resource())
        ..provenance = null;

      expect(
        LearningResourceMapper.toDomain(model).provenance,
        LearningResourceProvenance.unknownLegacy,
      );
    });

    test('maps an unrecognized model value to unknownLegacy', () {
      final model = LearningResourceMapper.toModel(_resource())
        ..provenance = 'unrecognized';

      expect(
        LearningResourceMapper.toDomain(model).provenance,
        LearningResourceProvenance.unknownLegacy,
      );
    });
  });
}
