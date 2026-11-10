import 'package:flutter_test/flutter_test.dart';

import 'package:medvault_app/core/sync/sync_metadata.dart';
import 'package:medvault_app/core/sync/sync_payload_codec.dart';
import 'package:medvault_app/features/library/domain/entities/bookmark.dart';
import 'package:medvault_app/features/library/domain/entities/citation.dart';
import 'package:medvault_app/features/library/domain/entities/history.dart';
import 'package:medvault_app/features/library/domain/entities/note.dart';
import 'package:medvault_app/features/library/domain/entities/taxonomy_node.dart';

void main() {
  final timestamp = DateTime.utc(2026, 11, 3, 12, 30);
  final sync = SyncMetadata(
    remoteId: 'remote-1',
    lastModifiedLocal: DateTime.utc(2026, 11, 3),
    lastSyncedAt: null,
    serverVersion: 4,
    isDirty: true,
    isDeleted: false,
    deviceId: 'device-1',
    syncRevision: 7,
  );

  group('SyncPayloadCodec', () {
    test('round-trips notes and keeps sync metadata outside the payload', () {
      final note = Note(
        uuid: 'note-1',
        topicUuid: 'topic-1',
        mode: Mode.visualLearning,
        title: 'Cardiology',
        bodyMarkdown: '# Heart failure',
        plainTextExtract: 'Heart failure',
        tags: ['cardiology', 'heart failure'],
        citationOrder: ['citation-1', 'citation-2'],
        isPinned: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        sync: sync,
      );

      final payload = SyncPayloadCodec.encodeNote(note);
      final decoded = SyncPayloadCodec.decodeNote(payload, sync: sync);

      expect(decoded.uuid, note.uuid);
      expect(decoded.topicUuid, note.topicUuid);
      expect(decoded.mode, note.mode);
      expect(decoded.title, note.title);
      expect(decoded.bodyMarkdown, note.bodyMarkdown);
      expect(decoded.plainTextExtract, note.plainTextExtract);
      expect(decoded.tags, note.tags);
      expect(decoded.citationOrder, note.citationOrder);
      expect(decoded.isPinned, note.isPinned);
      expect(decoded.createdAt, note.createdAt);
      expect(decoded.sync, same(sync));
      expect(payload, isNot(contains('sync')));
      expect(payload, isNot(contains('serverVersion')));
      expect(payload['mode'], 'visualLearning');
    });

    test('round-trips citations including nullable fields', () {
      final citation = Citation(
        uuid: 'citation-1',
        sourceType: SourceType.journalArticle,
        title: 'A clinical study',
        authors: null,
        publicationYear: 2024,
        pageReference: '12-18',
        url: 'https://example.org/article',
        createdAt: timestamp,
        updatedAt: timestamp,
        sync: sync,
      );

      final payload = SyncPayloadCodec.encodeCitation(citation);
      final decoded = SyncPayloadCodec.decodeCitation(payload, sync: sync);

      expect(decoded.uuid, citation.uuid);
      expect(decoded.sourceType, citation.sourceType);
      expect(decoded.title, citation.title);
      expect(decoded.authors, isNull);
      expect(decoded.publicationYear, 2024);
      expect(decoded.pageReference, citation.pageReference);
      expect(decoded.url, citation.url);
      expect(decoded.sync, same(sync));
    });

    test('round-trips bookmarks with nullable labels', () {
      final bookmark = Bookmark(
        uuid: 'bookmark-1',
        noteUuid: 'note-1',
        label: null,
        createdAt: timestamp,
        sync: sync,
      );

      final payload = SyncPayloadCodec.encodeBookmark(bookmark);
      final decoded = SyncPayloadCodec.decodeBookmark(payload, sync: sync);

      expect(decoded.uuid, bookmark.uuid);
      expect(decoded.noteUuid, bookmark.noteUuid);
      expect(decoded.label, isNull);
      expect(decoded.createdAt, bookmark.createdAt);
      expect(decoded.sync, same(sync));
    });

    test('round-trips history entries', () {
      final history = History(
        uuid: 'history-1',
        noteUuid: 'note-1',
        viewedAt: timestamp,
        sync: sync,
      );

      final payload = SyncPayloadCodec.encodeHistory(history);
      final decoded = SyncPayloadCodec.decodeHistory(payload, sync: sync);

      expect(decoded.uuid, history.uuid);
      expect(decoded.noteUuid, history.noteUuid);
      expect(decoded.viewedAt, history.viewedAt);
      expect(decoded.sync, same(sync));
    });

    test('round-trips taxonomy nodes and nullable fields', () {
      final node = TaxonomyNode(
        uuid: 'topic-1',
        parentUuid: 'system-1',
        path: 'subject-1/system-1/topic-1',
        depth: 2,
        nodeType: NodeType.topic,
        title: 'Heart failure',
        slug: 'heart-failure',
        shortDescription: null,
        iconKey: null,
        sortOrder: 3,
        noteCount: 2,
        curriculumPackUuid: 'pack-1',
        curriculumPackVersion: 5,
        isUserCreated: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        sync: sync,
      );

      final payload = SyncPayloadCodec.encodeTaxonomyNode(node);
      final decoded = SyncPayloadCodec.decodeTaxonomyNode(payload, sync: sync);

      expect(decoded.uuid, node.uuid);
      expect(decoded.parentUuid, node.parentUuid);
      expect(decoded.path, node.path);
      expect(decoded.depth, node.depth);
      expect(decoded.nodeType, node.nodeType);
      expect(decoded.title, node.title);
      expect(decoded.slug, node.slug);
      expect(decoded.shortDescription, isNull);
      expect(decoded.iconKey, isNull);
      expect(decoded.sortOrder, node.sortOrder);
      expect(decoded.noteCount, 0);
      expect(payload, isNot(contains('noteCount')));
      expect(decoded.curriculumPackUuid, node.curriculumPackUuid);
      expect(decoded.curriculumPackVersion, node.curriculumPackVersion);
      expect(decoded.isUserCreated, node.isUserCreated);
      expect(decoded.sync, same(sync));
    });

    test('rejects unknown payload schema versions', () {
      expect(
        () => SyncPayloadCodec.decodeHistory(
          {'schemaVersion': 99},
          sync: sync,
        ),
        throwsA(isA<FormatException>()),
      );
    });

    test('rejects unknown enum values instead of silently changing them', () {
      expect(
        () => SyncPayloadCodec.decodeNote(
          {
            'schemaVersion': 1,
            'uuid': 'note-1',
            'topicUuid': 'topic-1',
            'mode': 'unknownMode',
            'title': 'Title',
            'bodyMarkdown': '',
            'plainTextExtract': null,
            'tags': [],
            'citationOrder': [],
            'isPinned': false,
            'createdAt': timestamp.toIso8601String(),
            'updatedAt': timestamp.toIso8601String(),
          },
          sync: sync,
        ),
        throwsA(isA<FormatException>()),
      );
    });

    test('rejects malformed list fields', () {
      expect(
        () => SyncPayloadCodec.decodeNote(
          {
            'schemaVersion': 1,
            'uuid': 'note-1',
            'topicUuid': 'topic-1',
            'mode': 'detailedNotes',
            'title': 'Title',
            'bodyMarkdown': '',
            'plainTextExtract': null,
            'tags': ['valid', 42],
            'citationOrder': [],
            'isPinned': false,
            'createdAt': timestamp.toIso8601String(),
            'updatedAt': timestamp.toIso8601String(),
          },
          sync: sync,
        ),
        throwsA(isA<FormatException>()),
      );
    });
  });
}
