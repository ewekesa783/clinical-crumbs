import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:isar/isar.dart';
import 'package:medvault_app/core/database/sync_tombstone_model.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/sync/sync_metadata_factory.dart';
import 'package:medvault_app/core/time/clock.dart';
import 'package:medvault_app/core/sync/sync_metadata.dart';
import 'package:medvault_app/features/library/data/models/note_model.dart';
import 'package:medvault_app/features/library/data/repositories/isar_note_repository.dart';
import 'package:medvault_app/features/library/domain/entities/note.dart';

SyncMetadata _sync() => SyncMetadata(
      lastModifiedLocal: DateTime.utc(2026, 1, 1),
      isDirty: false,
      isDeleted: false,
      deviceId: 'device-1',
      syncRevision: 1,
    );

void main() {
  late Isar isar;
  late Directory tempDir;
  late IsarNoteRepository repository;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('medvault_isar_test_');
    isar = await Isar.open([NoteModelSchema, SyncTombstoneModelSchema],
        directory: tempDir.path);
    repository = IsarNoteRepository(
      isar,
      SyncMetadataFactory(
        deviceIdentity: const DeviceIdentity(deviceId: 'test-device'),
        clock: const SystemClock(),
      ),
    );
  });

  tearDown(() async {
    await isar.close();
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  test('save then getByUuid returns the inserted note', () async {
    final note = Note(
      uuid: 'note-1',
      topicUuid: 'topic-1',
      mode: Mode.detailedNotes,
      title: 'Heart failure',
      bodyMarkdown: 'body',
      tags: const [],
      citationOrder: const [],
      isPinned: false,
      createdAt: DateTime.utc(2026, 1, 1),
      updatedAt: DateTime.utc(2026, 1, 1),
      sync: _sync(),
    );

    await repository.save(note);
    final fetched = await repository.getByUuid('note-1');

    expect(fetched, isNotNull);
    expect(fetched!.title, 'Heart failure');
  });

  test('getByTopicAndMode resolves the composite unique index', () async {
    final note = Note(
      uuid: 'note-1',
      topicUuid: 'topic-1',
      mode: Mode.quickReview,
      title: 'Heart failure (quick review)',
      bodyMarkdown: 'body',
      tags: const [],
      citationOrder: const [],
      isPinned: false,
      createdAt: DateTime.utc(2026, 1, 1),
      updatedAt: DateTime.utc(2026, 1, 1),
      sync: _sync(),
    );

    await repository.save(note);
    final fetched =
        await repository.getByTopicAndMode('topic-1', Mode.quickReview);

    expect(fetched, isNotNull);
    expect(fetched!.uuid, 'note-1');

    final wrongMode =
        await repository.getByTopicAndMode('topic-1', Mode.detailedNotes);
    expect(wrongMode, isNull);
  });

  Note makeNote({
    required String uuid,
    required String topicUuid,
    required String title,
    String bodyMarkdown = 'Ordinary body text',
    String? plainTextExtract,
    List<String> tags = const [],
    Mode mode = Mode.detailedNotes,
  }) {
    return Note(
      uuid: uuid,
      topicUuid: topicUuid,
      mode: mode,
      title: title,
      bodyMarkdown: bodyMarkdown,
      plainTextExtract: plainTextExtract,
      tags: tags,
      citationOrder: const [],
      isPinned: false,
      createdAt: DateTime.utc(2026, 1, 1),
      updatedAt: DateTime.utc(2026, 1, 1),
      sync: _sync(),
    );
  }

  test('search matches titles, extracts, Markdown, and tags', () async {
    await repository.save(makeNote(
      uuid: 'title-note',
      topicUuid: 'topic-title',
      title: 'Heart Failure',
    ));
    await repository.save(makeNote(
      uuid: 'extract-note',
      topicUuid: 'topic-extract',
      title: 'Respiratory Notes',
      plainTextExtract: 'Management of ACUTE ASTHMA',
    ));
    await repository.save(makeNote(
      uuid: 'body-note',
      topicUuid: 'topic-body',
      title: 'General Notes',
      bodyMarkdown: 'Recognising diabetic ketoacidosis',
    ));
    await repository.save(makeNote(
      uuid: 'tag-note',
      topicUuid: 'topic-tag',
      title: 'Revision Notes',
      tags: const ['Paediatrics', 'Nephrology'],
    ));

    expect(
      (await repository.search('heart')).map((note) => note.uuid),
      contains('title-note'),
    );
    expect(
      (await repository.search('  heart  ')).map((note) => note.uuid),
      contains('title-note'),
    );
    expect(
      (await repository.search('acute asthma')).map((note) => note.uuid),
      contains('extract-note'),
    );
    expect(
      (await repository.search('ketoacidosis')).map((note) => note.uuid),
      contains('body-note'),
    );
    expect(
      (await repository.search('NEPHROLOGY')).map((note) => note.uuid),
      contains('tag-note'),
    );
  });

  test('saving an existing UUID updates the note without duplicating it',
      () async {
    final original = makeNote(
      uuid: 'update-note',
      topicUuid: 'topic-update',
      title: 'Original title',
      bodyMarkdown: 'Original body',
    );
    await repository.save(original);

    final updated = makeNote(
      uuid: 'update-note',
      topicUuid: 'topic-update',
      title: 'Updated title',
      bodyMarkdown: 'Updated body',
    );
    await repository.save(updated);

    final fetched = await repository.getByUuid('update-note');
    final results = await repository.search('Updated title');

    expect(fetched, isNotNull);
    expect(fetched!.title, 'Updated title');
    expect(fetched.bodyMarkdown, 'Updated body');
    expect(results.where((note) => note.uuid == 'update-note').length, 1);
  });

  test('search returns no results for a blank query', () async {
    await repository.save(makeNote(
      uuid: 'note-1',
      topicUuid: 'topic-1',
      title: 'Heart Failure',
    ));

    expect(await repository.search('   '), isEmpty);
  });

  test('deleting a note creates a sync tombstone', () async {
    await repository.save(makeNote(
      uuid: 'deleted-note',
      topicUuid: 'topic-deleted',
      title: 'Note to delete',
    ));

    await repository.deleteByUuid('deleted-note');

    expect(await repository.getByUuid('deleted-note'), isNull);

    final tombstone = isar.syncTombstoneModels
        .getByEntityTypeEntityUuidSync('note', 'deleted-note');

    expect(tombstone, isNotNull);
    expect(tombstone!.entityType, 'note');
    expect(tombstone.entityUuid, 'deleted-note');
    expect(tombstone.sync.isDeleted, isTrue);
    expect(tombstone.sync.isDirty, isTrue);
    expect(tombstone.sync.syncRevision, 2);
    expect(tombstone.sync.deviceId, 'test-device');
  });

  test('deleting a restored note updates its existing tombstone', () async {
    await repository.save(makeNote(
      uuid: 'restored-note',
      topicUuid: 'topic-restored',
      title: 'Note before deletion',
    ));

    await repository.deleteByUuid('restored-note');

    final firstTombstone = isar.syncTombstoneModels
        .getByEntityTypeEntityUuidSync('note', 'restored-note');

    expect(firstTombstone, isNotNull);
    final originalTombstoneId = firstTombstone!.id;

    // Simulate restoration with newer active sync metadata.
    final restoredNote = Note(
      uuid: 'restored-note',
      topicUuid: 'topic-restored',
      mode: Mode.detailedNotes,
      title: 'Restored note',
      bodyMarkdown: 'Restored body',
      tags: const [],
      citationOrder: const [],
      isPinned: false,
      createdAt: DateTime.utc(2026, 1, 1),
      updatedAt: DateTime.utc(2026, 2, 1),
      sync: SyncMetadata(
        lastModifiedLocal: DateTime.utc(2026, 2, 1),
        isDirty: true,
        isDeleted: false,
        deviceId: 'test-device',
        syncRevision: 4,
      ),
    );

    await repository.save(restoredNote);
    await repository.deleteByUuid('restored-note');

    expect(await repository.getByUuid('restored-note'), isNull);

    final updatedTombstone = isar.syncTombstoneModels
        .getByEntityTypeEntityUuidSync('note', 'restored-note');

    expect(updatedTombstone, isNotNull);
    expect(updatedTombstone!.id, originalTombstoneId);
    expect(updatedTombstone.sync.isDeleted, isTrue);
    expect(updatedTombstone.sync.isDirty, isTrue);
    expect(updatedTombstone.sync.syncRevision, 5);
  });
}
