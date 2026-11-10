import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:isar/isar.dart';

import 'package:medvault_app/core/database/sync_metadata_mapper.dart';
import 'package:medvault_app/core/database/sync_tombstone_model.dart';
import 'package:medvault_app/core/database/sync_tombstone_repository.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/sync/isar_local_sync_data_source.dart';
import 'package:medvault_app/core/sync/sync_metadata.dart';
import 'package:medvault_app/core/sync/sync_metadata_factory.dart';
import 'package:medvault_app/core/time/clock.dart';

import 'package:medvault_app/features/library/data/models/bookmark_mapper.dart';
import 'package:medvault_app/features/library/data/models/bookmark_model.dart';
import 'package:medvault_app/features/library/data/models/citation_mapper.dart';
import 'package:medvault_app/features/library/data/models/citation_model.dart';
import 'package:medvault_app/features/library/data/models/history_mapper.dart';
import 'package:medvault_app/features/library/data/models/history_model.dart';
import 'package:medvault_app/features/library/data/models/note_mapper.dart';
import 'package:medvault_app/features/library/data/models/note_model.dart';
import 'package:medvault_app/features/library/data/models/taxonomy_node_mapper.dart';
import 'package:medvault_app/features/library/data/models/taxonomy_node_model.dart';

import 'package:medvault_app/features/library/domain/entities/bookmark.dart';
import 'package:medvault_app/features/library/domain/entities/citation.dart';
import 'package:medvault_app/features/library/domain/entities/history.dart';
import 'package:medvault_app/features/library/domain/entities/note.dart';
import 'package:medvault_app/features/library/domain/entities/taxonomy_node.dart';

final _date = DateTime.utc(2026, 1, 1);

SyncMetadata _sync({
  bool dirty = true,
  bool deleted = false,
  int revision = 1,
  int? serverVersion,
  String deviceId = 'device-1',
}) {
  return SyncMetadata(
    lastModifiedLocal: _date,
    lastSyncedAt: null,
    serverVersion: serverVersion,
    isDirty: dirty,
    isDeleted: deleted,
    deviceId: deviceId,
    syncRevision: revision,
  );
}

Note _note({
  String uuid = 'note-1',
  SyncMetadata? sync,
}) {
  return Note(
    uuid: uuid,
    topicUuid: 'topic-$uuid',
    mode: Mode.detailedNotes,
    title: 'Test note',
    bodyMarkdown: 'Test content',
    plainTextExtract: 'Test content',
    tags: const ['test'],
    citationOrder: const [],
    isPinned: false,
    createdAt: _date,
    updatedAt: _date,
    sync: sync ?? _sync(),
  );
}

Citation _citation({
  String uuid = 'citation-1',
  SyncMetadata? sync,
}) {
  return Citation(
    uuid: uuid,
    sourceType: SourceType.textbook,
    title: 'Test reference',
    authors: 'Test Author',
    publicationYear: 2025,
    pageReference: '12',
    url: null,
    createdAt: _date,
    updatedAt: _date,
    sync: sync ?? _sync(),
  );
}

Bookmark _bookmark({
  String uuid = 'bookmark-1',
  SyncMetadata? sync,
}) {
  return Bookmark(
    uuid: uuid,
    noteUuid: 'note-1',
    label: 'Important',
    createdAt: _date,
    sync: sync ?? _sync(),
  );
}

History _history({
  String uuid = 'history-1',
  SyncMetadata? sync,
}) {
  return History(
    uuid: uuid,
    noteUuid: 'note-1',
    viewedAt: _date,
    sync: sync ?? _sync(),
  );
}

TaxonomyNode _taxonomy({
  required String uuid,
  required int depth,
  required bool userCreated,
  SyncMetadata? sync,
}) {
  return TaxonomyNode(
    uuid: uuid,
    parentUuid: depth == 1 ? null : 'parent-$uuid',
    path: uuid,
    depth: depth,
    nodeType: NodeType.topic,
    title: uuid,
    slug: uuid,
    sortOrder: 0,
    noteCount: 10,
    isUserCreated: userCreated,
    createdAt: _date,
    updatedAt: _date,
    sync: sync ?? _sync(),
  );
}

void main() {
  late Isar isar;
  late Directory tempDir;
  late IsarLocalSyncDataSource dataSource;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('clinical_crumbs_sync_');

    isar = await Isar.open(
      [
        NoteModelSchema,
        CitationModelSchema,
        BookmarkModelSchema,
        HistoryModelSchema,
        TaxonomyNodeModelSchema,
        SyncTombstoneModelSchema,
      ],
      directory: tempDir.path,
    );

    final metadataFactory = SyncMetadataFactory(
      deviceIdentity: const DeviceIdentity(deviceId: 'test-device'),
      clock: const SystemClock(),
    );

    dataSource = IsarLocalSyncDataSource(
      isar: isar,
      metadataFactory: metadataFactory,
      tombstoneRepository: SyncTombstoneRepository(isar),
    );
  });

  tearDown(() async {
    await isar.close();
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  test('enumerates dirty records in dependency-aware order', () async {
    await isar.writeTxn(() async {
      await isar.taxonomyNodeModels.putAll([
        TaxonomyNodeMapper.toModel(_taxonomy(
          uuid: 'child-topic',
          depth: 2,
          userCreated: true,
        )),
        TaxonomyNodeMapper.toModel(_taxonomy(
          uuid: 'parent-topic',
          depth: 1,
          userCreated: true,
        )),
        TaxonomyNodeMapper.toModel(_taxonomy(
          uuid: 'published-topic',
          depth: 1,
          userCreated: false,
        )),
      ]);

      await isar.citationModels.put(
        CitationMapper.toModel(_citation()),
      );
      await isar.noteModels.put(
        NoteMapper.toModel(_note()),
      );
      await isar.bookmarkModels.put(
        BookmarkMapper.toModel(_bookmark()),
      );
      await isar.historyModels.put(
        HistoryMapper.toModel(_history()),
      );
    });

    final records = await dataSource.getPendingRecords();

    expect(
      records
          .map((record) => '${record.entityType}:${record.entityUuid}')
          .toList(),
      [
        'taxonomy:parent-topic',
        'taxonomy:child-topic',
        'citation:citation-1',
        'note:note-1',
        'bookmark:bookmark-1',
        'history:history-1',
      ],
    );

    expect(records.every((record) => record.deviceUuid == 'device-1'), isTrue);
    expect(records.every((record) => record.clientRevision == 1), isTrue);

    final taxonomyPayload = records.first.payload;
    expect(taxonomyPayload.containsKey('noteCount'), isFalse);
  });

  test('excludes clean and deleted live records', () async {
    await isar.writeTxn(() async {
      await isar.noteModels.putAll([
        NoteMapper.toModel(_note(uuid: 'dirty-note')),
        NoteMapper.toModel(_note(
          uuid: 'clean-note',
          sync: _sync(dirty: false),
        )),
        NoteMapper.toModel(_note(
          uuid: 'deleted-note',
          sync: _sync(deleted: true),
        )),
      ]);
    });

    final records = await dataSource.getPendingRecords();

    expect(records.map((record) => record.entityUuid), ['dirty-note']);
  });

  test('acknowledges the uploaded revision and stores server metadata',
      () async {
    await isar.writeTxn(() async {
      await isar.noteModels.put(
        NoteMapper.toModel(_note()),
      );
    });

    final acknowledged = await dataSource.acknowledgeRecordUpload(
      entityType: 'note',
      entityUuid: 'note-1',
      uploadedRevision: 1,
      remoteId: 'remote-note-1',
      serverVersion: 1,
    );

    expect(acknowledged, isTrue);

    final stored =
        await isar.noteModels.filter().uuidEqualTo('note-1').findFirst();

    expect(stored, isNotNull);
    expect(stored!.sync.remoteId, 'remote-note-1');
    expect(stored.sync.serverVersion, 1);
    expect(stored.sync.isDirty, isFalse);
    expect(stored.sync.syncRevision, 1);
    expect(stored.sync.lastSyncedAt, isNotNull);
  });

  test('acknowledging an older revision preserves a newer local edit',
      () async {
    await isar.writeTxn(() async {
      await isar.noteModels.put(
        NoteMapper.toModel(_note(
          sync: _sync(revision: 2),
        )),
      );
    });

    final acknowledged = await dataSource.acknowledgeRecordUpload(
      entityType: 'note',
      entityUuid: 'note-1',
      uploadedRevision: 1,
      remoteId: 'remote-note-1',
      serverVersion: 1,
    );

    expect(acknowledged, isTrue);

    final stored =
        await isar.noteModels.filter().uuidEqualTo('note-1').findFirst();

    expect(stored, isNotNull);
    expect(stored!.sync.remoteId, 'remote-note-1');
    expect(stored.sync.serverVersion, 1);
    expect(stored.sync.syncRevision, 2);
    expect(stored.sync.isDirty, isTrue);
  });

  test('does not acknowledge a deleted record', () async {
    await isar.writeTxn(() async {
      await isar.noteModels.put(
        NoteMapper.toModel(_note(
          sync: _sync(deleted: true, revision: 2),
        )),
      );
    });

    final acknowledged = await dataSource.acknowledgeRecordUpload(
      entityType: 'note',
      entityUuid: 'note-1',
      uploadedRevision: 1,
      remoteId: 'remote-note-1',
      serverVersion: 1,
    );

    expect(acknowledged, isFalse);
  });

  test('does not acknowledge published taxonomy nodes', () async {
    await isar.writeTxn(() async {
      await isar.taxonomyNodeModels.put(
        TaxonomyNodeMapper.toModel(_taxonomy(
          uuid: 'published-topic',
          depth: 1,
          userCreated: false,
        )),
      );
    });

    final acknowledged = await dataSource.acknowledgeRecordUpload(
      entityType: 'taxonomy',
      entityUuid: 'published-topic',
      uploadedRevision: 1,
      remoteId: 'remote-topic-1',
      serverVersion: 1,
    );

    expect(acknowledged, isFalse);
  });

  test('returns only supported dirty deletion tombstones', () async {
    await isar.writeTxn(() async {
      final supported = SyncTombstoneModel()
        ..entityType = 'note'
        ..entityUuid = 'deleted-note'
        ..sync = SyncMetadataMapper.toModel(
          _sync(deleted: true, revision: 2, serverVersion: 3),
        );

      final unsupported = SyncTombstoneModel()
        ..entityType = 'learning_resource'
        ..entityUuid = 'deleted-resource'
        ..sync = SyncMetadataMapper.toModel(
          _sync(deleted: true, revision: 2),
        );

      final clean = SyncTombstoneModel()
        ..entityType = 'bookmark'
        ..entityUuid = 'clean-tombstone'
        ..sync = SyncMetadataMapper.toModel(
          _sync(dirty: false, deleted: true),
        );

      await isar.syncTombstoneModels.putAll([
        supported,
        unsupported,
        clean,
      ]);
    });

    final tombstones = await dataSource.getPendingTombstones();

    expect(tombstones, hasLength(1));
    expect(tombstones.single.entityType, 'note');
    expect(tombstones.single.entityUuid, 'deleted-note');
    expect(tombstones.single.deviceUuid, 'device-1');
    expect(tombstones.single.clientRevision, 2);
    expect(tombstones.single.expectedServerVersion, 3);
  });

  test('returns false when acknowledging a record that does not exist',
      () async {
    final acknowledged = await dataSource.acknowledgeRecordUpload(
      entityType: 'note',
      entityUuid: 'missing-note',
      uploadedRevision: 1,
      remoteId: 'remote-note',
      serverVersion: 1,
    );

    expect(acknowledged, isFalse);
  });

  test('rejects unsupported entity types', () async {
    expect(
      () => dataSource.acknowledgeRecordUpload(
        entityType: 'learning_resource',
        entityUuid: 'resource-1',
        uploadedRevision: 1,
        remoteId: 'remote-resource',
        serverVersion: 1,
      ),
      throwsArgumentError,
    );
  });
}
