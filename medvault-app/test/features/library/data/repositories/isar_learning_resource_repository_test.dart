import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:isar/isar.dart';
import 'package:medvault_app/core/database/sync_tombstone_model.dart';
import 'package:medvault_app/core/database/sync_tombstone_writer.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/sync/sync_metadata_factory.dart';
import 'package:medvault_app/core/time/clock.dart';
import 'package:medvault_app/features/library/data/models/learning_resource_model.dart';
import 'package:medvault_app/features/library/data/repositories/isar_learning_resource_repository.dart';
import 'package:medvault_app/features/library/domain/entities/learning_resource.dart';

void main() {
  late Isar isar;
  late Directory tempDir;
  late IsarLearningResourceRepository repository;
  late SyncMetadataFactory metadataFactory;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('medvault_resource_test_');
    isar = await Isar.open(
      [LearningResourceModelSchema, SyncTombstoneModelSchema],
      directory: tempDir.path,
    );
    metadataFactory = SyncMetadataFactory(
      deviceIdentity: DeviceIdentity(deviceId: 'test-device'),
      clock: _FixedClock(DateTime.utc(2026, 10, 30, 12)),
    );
    repository = IsarLearningResourceRepository(isar, metadataFactory);
  });

  tearDown(() async {
    await isar.close();
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  LearningResource makeResource({
    required String uuid,
    required String topicUuid,
    required String title,
    String relativeFilePath = 'pdfs/resource.pdf',
    int fileSizeBytes = 1024,
    DateTime? importedAt,
    LearningResourceProvenance provenance =
        LearningResourceProvenance.unknownLegacy,
  }) {
    return LearningResource(
      uuid: uuid,
      topicUuid: topicUuid,
      title: title,
      originalFileName: '$title.pdf',
      relativeFilePath: relativeFilePath,
      fileSizeBytes: fileSizeBytes,
      importedAt: importedAt ?? DateTime.utc(2026, 1, 1),
      provenance: provenance,
    );
  }

  test('save and getByUuid persist resource metadata', () async {
    await repository.save(makeResource(
      uuid: 'resource-1',
      topicUuid: 'topic-1',
      title: 'Cardiology diagrams',
    ));

    final fetched = await repository.getByUuid('resource-1');

    expect(fetched, isNotNull);
    expect(fetched!.title, 'Cardiology diagrams');
    expect(fetched.topicUuid, 'topic-1');
    expect(fetched.originalFileName, 'Cardiology diagrams.pdf');
    expect(fetched.relativeFilePath, 'pdfs/resource.pdf');
    expect(fetched.fileSizeBytes, 1024);
  });

  test('getByTopicUuid returns only matching resources sorted by title',
      () async {
    await repository.save(makeResource(
      uuid: 'resource-z',
      topicUuid: 'topic-1',
      title: 'Zoology diagrams',
      relativeFilePath: 'pdfs/z.pdf',
    ));
    await repository.save(makeResource(
      uuid: 'resource-other',
      topicUuid: 'topic-2',
      title: 'Other topic resource',
      relativeFilePath: 'pdfs/other.pdf',
    ));
    await repository.save(makeResource(
      uuid: 'resource-a',
      topicUuid: 'topic-1',
      title: 'Anatomy diagrams',
      relativeFilePath: 'pdfs/a.pdf',
    ));

    final resources = await repository.getByTopicUuid('topic-1');

    expect(
      resources.map((resource) => resource.uuid).toList(),
      ['resource-a', 'resource-z'],
    );
  });

  test('saving an existing UUID updates metadata without duplicating it',
      () async {
    await repository.save(makeResource(
      uuid: 'resource-1',
      topicUuid: 'topic-1',
      title: 'Original title',
    ));

    await repository.save(makeResource(
      uuid: 'resource-1',
      topicUuid: 'topic-1',
      title: 'Updated title',
      relativeFilePath: 'pdfs/updated.pdf',
      fileSizeBytes: 2048,
      importedAt: DateTime.utc(2026, 1, 2),
    ));

    final fetched = await repository.getByUuid('resource-1');
    final resources = await repository.getByTopicUuid('topic-1');

    expect(fetched, isNotNull);
    expect(fetched!.title, 'Updated title');
    expect(fetched.relativeFilePath, 'pdfs/updated.pdf');
    expect(fetched.fileSizeBytes, 2048);
    expect(resources, hasLength(1));
  });

  test('saving an unknownLegacy update preserves known provenance', () async {
    await repository.save(
      LearningResource(
        uuid: 'resource-1',
        topicUuid: 'topic-1',
        title: 'Original title',
        originalFileName: 'Original title.pdf',
        relativeFilePath: 'pdfs/resource.pdf',
        fileSizeBytes: 1024,
        importedAt: DateTime.utc(2026, 1, 1),
        provenance: LearningResourceProvenance.published,
      ),
    );

    await repository.save(makeResource(
      uuid: 'resource-1',
      topicUuid: 'topic-1',
      title: 'Updated title',
    ));

    final fetched = await repository.getByUuid('resource-1');
    expect(fetched, isNotNull);
    expect(fetched!.title, 'Updated title');
    expect(fetched.provenance, LearningResourceProvenance.published);
  });

  test('saving an explicitly personal resource stores personal provenance',
      () async {
    await repository.save(
      LearningResource(
        uuid: 'resource-personal',
        topicUuid: 'topic-1',
        title: 'Personal notes',
        originalFileName: 'Personal notes.pdf',
        relativeFilePath: 'pdfs/personal.pdf',
        fileSizeBytes: 512,
        importedAt: DateTime.utc(2026, 1, 2),
        provenance: LearningResourceProvenance.personal,
      ),
    );

    final fetched = await repository.getByUuid('resource-personal');
    expect(fetched, isNotNull);
    expect(fetched!.provenance, LearningResourceProvenance.personal);
    expect(fetched.syncMetadata, isNotNull);
    expect(fetched.syncMetadata!.syncRevision, 1);
    expect(fetched.syncMetadata!.isDirty, isTrue);
  });

  test('deleting a personal resource writes a tombstone', () async {
    await repository.save(makeResource(
      uuid: 'personal-delete',
      topicUuid: 'topic-1',
      title: 'Personal resource',
      provenance: LearningResourceProvenance.personal,
    ));

    await repository.deleteByUuid('personal-delete');

    expect(await repository.getByUuid('personal-delete'), isNull);
    final tombstones = await isar.syncTombstoneModels.where().findAll();
    expect(tombstones, hasLength(1));
    expect(tombstones.single.entityType, SyncTombstoneWriter.learningResource);
    expect(tombstones.single.entityUuid, 'personal-delete');
    expect(tombstones.single.sync.isDeleted, isTrue);
    expect(tombstones.single.sync.syncRevision, 2);
  });

  test('deleting a legacy resource does not write a personal tombstone',
      () async {
    await repository.save(makeResource(
      uuid: 'legacy-delete',
      topicUuid: 'topic-1',
      title: 'Legacy resource',
    ));

    await repository.deleteByUuid('legacy-delete');

    expect(await isar.syncTombstoneModels.where().findAll(), isEmpty);
  });

  test('deleteByUuid removes metadata', () async {
    await repository.save(makeResource(
      uuid: 'resource-1',
      topicUuid: 'topic-1',
      title: 'Learning resource',
    ));

    await repository.deleteByUuid('resource-1');

    expect(await repository.getByUuid('resource-1'), isNull);
    expect(await repository.getByTopicUuid('topic-1'), isEmpty);
  });
}

class _FixedClock implements Clock {
  const _FixedClock(this.value);

  final DateTime value;

  @override
  DateTime now() => value;
}
