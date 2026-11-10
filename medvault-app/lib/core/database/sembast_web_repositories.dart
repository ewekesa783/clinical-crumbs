import 'package:sembast/sembast.dart';

import '../../features/library/domain/entities/bookmark.dart';
import '../../features/library/domain/entities/citation.dart';
import '../../features/library/domain/entities/history.dart';
import '../../features/library/domain/entities/learning_resource.dart';
import '../../features/library/domain/entities/note.dart';
import '../../features/library/domain/entities/taxonomy_node.dart';
import '../../features/library/domain/repositories/bookmark_repository.dart';
import '../../features/library/domain/repositories/citation_repository.dart';
import '../../features/library/domain/repositories/history_repository.dart';
import '../../features/library/domain/repositories/learning_resource_repository.dart';
import '../../features/library/domain/repositories/note_repository.dart';
import '../../features/library/domain/repositories/taxonomy_repository.dart';
import '../sync/sync_metadata.dart';
import '../sync/sync_metadata_factory.dart';
import '../sync/sync_payload_codec.dart';

/// Sembast-backed implementations of the library repository contracts.
///
/// Domain entities are persisted as portable payloads. Sync metadata is kept
/// beside each payload so the browser repositories can participate in the
/// same synchronization protocol as the native repositories.
class SembastWebRepositories {
  SembastWebRepositories({
    required Database database,
    required SyncMetadataFactory metadataFactory,
  })  : taxonomy = SembastTaxonomyRepository(database, metadataFactory),
        notes = SembastNoteRepository(database, metadataFactory),
        citations = SembastCitationRepository(database, metadataFactory),
        bookmarks = SembastBookmarkRepository(database, metadataFactory),
        history = SembastHistoryRepository(database, metadataFactory),
        learningResources = SembastLearningResourceRepository(database);

  final TaxonomyRepository taxonomy;
  final NoteRepository notes;
  final CitationRepository citations;
  final BookmarkRepository bookmarks;
  final HistoryRepository history;
  final LearningResourceRepository learningResources;
}

const _taxonomyStore = 'library_taxonomy';
const _noteStore = 'library_notes';
const _citationStore = 'library_citations';
const _bookmarkStore = 'library_bookmarks';
const _historyStore = 'library_history';
const _resourceStore = 'library_resources';

StoreRef<String, Map<String, Object?>> _records(String name) =>
    StoreRef<String, Map<String, Object?>>(name);

Map<String, Object?> _envelope(
  Map<String, dynamic> payload,
  SyncMetadata? sync,
) =>
    {
      'payload': Map<String, Object?>.from(payload),
      if (sync != null) 'sync': _syncMap(sync),
    };

Map<String, Object?> _syncMap(SyncMetadata sync) => {
      'remoteId': sync.remoteId,
      'lastModifiedLocal': sync.lastModifiedLocal.toUtc().toIso8601String(),
      'lastSyncedAt': sync.lastSyncedAt?.toUtc().toIso8601String(),
      'serverVersion': sync.serverVersion,
      'isDirty': sync.isDirty,
      'isDeleted': sync.isDeleted,
      'deviceId': sync.deviceId,
      'syncRevision': sync.syncRevision,
    };

SyncMetadata? _syncFromEnvelope(Map<String, Object?>? envelope) {
  final raw = envelope?['sync'];
  if (raw is! Map) return null;

  DateTime? date(Object? value) =>
      value == null ? null : DateTime.parse(value.toString()).toUtc();

  return SyncMetadata(
    remoteId: raw['remoteId'] as String?,
    lastModifiedLocal: date(raw['lastModifiedLocal']) ?? DateTime.now().toUtc(),
    lastSyncedAt: date(raw['lastSyncedAt']),
    serverVersion: (raw['serverVersion'] as num?)?.toInt(),
    isDirty: raw['isDirty'] == true,
    isDeleted: raw['isDeleted'] == true,
    deviceId: raw['deviceId'] as String? ?? '',
    syncRevision: (raw['syncRevision'] as num?)?.toInt() ?? 1,
  );
}

Map<String, dynamic> _payload(Map<String, Object?> envelope) {
  final raw = envelope['payload'];
  if (raw is! Map) throw const FormatException('Invalid stored entity.');
  return Map<String, dynamic>.from(raw);
}

class SembastTaxonomyRepository implements TaxonomyRepository {
  SembastTaxonomyRepository(this._db, this._metadata);
  final Database _db;
  final SyncMetadataFactory _metadata;

  @override
  Future<void> save(TaxonomyNode entity) async {
    final store = _records(_taxonomyStore);
    final existing = await store.record(entity.uuid).get(_db);
    final oldSync = _syncFromEnvelope(existing);
    final sync = oldSync == null
        ? (entity.sync.isDirty ? entity.sync : _metadata())
        : (entity.sync.syncRevision > oldSync.syncRevision
            ? entity.sync
            : _metadata.markModified(oldSync));
    await store.record(entity.uuid).put(
          _db,
          _envelope(SyncPayloadCodec.encodeTaxonomyNode(entity), sync),
        );
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _records(_taxonomyStore).record(uuid).delete(_db);
  }

  @override
  Future<TaxonomyNode?> getByUuid(String uuid) async {
    final value = await _records(_taxonomyStore).record(uuid).get(_db);
    if (value == null) return null;
    return SyncPayloadCodec.decodeTaxonomyNode(
      _payload(value),
      sync: _syncFromEnvelope(value) ?? _metadata(),
    );
  }

  @override
  Future<List<TaxonomyNode>> getChildren(String parentUuid) async {
    final all = await getAll();
    return all.where((node) => node.parentUuid == parentUuid).toList();
  }

  @override
  Future<List<TaxonomyNode>> getAll() async {
    final snapshots = await _records(_taxonomyStore).find(_db);
    return snapshots.map((item) {
      return SyncPayloadCodec.decodeTaxonomyNode(
        _payload(item.value),
        sync: _syncFromEnvelope(item.value) ?? _metadata(),
      );
    }).toList();
  }
}

class SembastNoteRepository implements NoteRepository {
  SembastNoteRepository(this._db, this._metadata);
  final Database _db;
  final SyncMetadataFactory _metadata;

  @override
  Future<void> save(Note entity) async {
    final store = _records(_noteStore);
    final existing = await store.record(entity.uuid).get(_db);
    final oldSync = _syncFromEnvelope(existing);
    final sync = oldSync == null
        ? (entity.sync.isDirty ? entity.sync : _metadata())
        : (entity.sync.syncRevision > oldSync.syncRevision
            ? entity.sync
            : _metadata.markModified(oldSync));
    await store.record(entity.uuid).put(
          _db,
          _envelope(SyncPayloadCodec.encodeNote(entity), sync),
        );
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _records(_noteStore).record(uuid).delete(_db);
  }

  @override
  Future<Note?> getByUuid(String uuid) async {
    final value = await _records(_noteStore).record(uuid).get(_db);
    if (value == null) return null;
    return SyncPayloadCodec.decodeNote(
      _payload(value),
      sync: _syncFromEnvelope(value) ?? _metadata(),
    );
  }

  @override
  Future<Note?> getByTopicAndMode(String topicUuid, Mode mode) async {
    final all = await getAll();
    for (final note in all) {
      if (note.topicUuid == topicUuid && note.mode == mode) return note;
    }
    return null;
  }

  @override
  Future<List<Note>> getAll() async {
    final snapshots = await _records(_noteStore).find(_db);
    return snapshots.map((item) {
      return SyncPayloadCodec.decodeNote(
        _payload(item.value),
        sync: _syncFromEnvelope(item.value) ?? _metadata(),
      );
    }).toList();
  }

  @override
  Future<List<Note>> search(String query) async {
    final needle = query.trim().toLowerCase();
    if (needle.isEmpty) return getAll();
    final all = await getAll();
    return all.where((note) {
      return note.title.toLowerCase().contains(needle) ||
          note.bodyMarkdown.toLowerCase().contains(needle) ||
          note.tags.any((tag) => tag.toLowerCase().contains(needle));
    }).toList();
  }
}

class SembastCitationRepository implements CitationRepository {
  SembastCitationRepository(this._db, this._metadata);
  final Database _db;
  final SyncMetadataFactory _metadata;

  @override
  Future<void> save(Citation entity) async {
    final store = _records(_citationStore);
    final existing = await store.record(entity.uuid).get(_db);
    final oldSync = _syncFromEnvelope(existing);
    final sync = oldSync == null
        ? (entity.sync.isDirty ? entity.sync : _metadata())
        : (entity.sync.syncRevision > oldSync.syncRevision
            ? entity.sync
            : _metadata.markModified(oldSync));
    await store.record(entity.uuid).put(
          _db,
          _envelope(SyncPayloadCodec.encodeCitation(entity), sync),
        );
  }

  @override
  Future<Citation?> getByUuid(String uuid) async {
    final value = await _records(_citationStore).record(uuid).get(_db);
    if (value == null) return null;
    return SyncPayloadCodec.decodeCitation(
      _payload(value),
      sync: _syncFromEnvelope(value) ?? _metadata(),
    );
  }

  @override
  Future<List<Citation>> getAll() async {
    final snapshots = await _records(_citationStore).find(_db);
    return snapshots.map((item) {
      return SyncPayloadCodec.decodeCitation(
        _payload(item.value),
        sync: _syncFromEnvelope(item.value) ?? _metadata(),
      );
    }).toList();
  }

  @override
  Future<List<Citation>> getByUuids(List<String> uuids) async {
    final result = <Citation>[];
    for (final uuid in uuids) {
      final entity = await getByUuid(uuid);
      if (entity != null) result.add(entity);
    }
    return result;
  }
}

class SembastBookmarkRepository implements BookmarkRepository {
  SembastBookmarkRepository(this._db, this._metadata);
  final Database _db;
  final SyncMetadataFactory _metadata;

  @override
  Future<void> save(Bookmark entity) async {
    final store = _records(_bookmarkStore);
    final existing = await store.record(entity.uuid).get(_db);
    final oldSync = _syncFromEnvelope(existing);
    final sync = oldSync == null
        ? (entity.sync.isDirty ? entity.sync : _metadata())
        : (entity.sync.syncRevision > oldSync.syncRevision
            ? entity.sync
            : _metadata.markModified(oldSync));
    await store.record(entity.uuid).put(
          _db,
          _envelope(SyncPayloadCodec.encodeBookmark(entity), sync),
        );
  }

  @override
  Future<void> deleteByNoteUuid(String noteUuid) async {
    final all = await _records(_bookmarkStore).find(_db);
    for (final item in all) {
      if (_payload(item.value)['noteUuid'] == noteUuid) {
        await _records(_bookmarkStore).record(item.key).delete(_db);
      }
    }
  }

  @override
  Future<void> deleteAll() async {
    await _records(_bookmarkStore).delete(_db);
  }

  @override
  Future<Bookmark?> getByUuid(String uuid) async {
    final value = await _records(_bookmarkStore).record(uuid).get(_db);
    if (value == null) return null;
    return SyncPayloadCodec.decodeBookmark(
      _payload(value),
      sync: _syncFromEnvelope(value) ?? _metadata(),
    );
  }

  @override
  Future<List<Bookmark>> getAll() async {
    final snapshots = await _records(_bookmarkStore).find(_db);
    return snapshots.map((item) {
      return SyncPayloadCodec.decodeBookmark(
        _payload(item.value),
        sync: _syncFromEnvelope(item.value) ?? _metadata(),
      );
    }).toList();
  }

  @override
  Future<List<Bookmark>> getByNoteUuid(String noteUuid) async {
    final all = await getAll();
    return all.where((item) => item.noteUuid == noteUuid).toList();
  }

  @override
  Future<List<Bookmark>> getRecent({int limit = 10}) async {
    final all = await getAll();
    all.sort((a, b) => b.createdAt.compareTo(a.createdAt));
    return all.take(limit).toList();
  }
}

class SembastHistoryRepository implements HistoryRepository {
  SembastHistoryRepository(this._db, this._metadata);
  final Database _db;
  final SyncMetadataFactory _metadata;

  @override
  Future<void> save(History entity) async {
    final store = _records(_historyStore);
    final existing = await store.record(entity.uuid).get(_db);
    final oldSync = _syncFromEnvelope(existing);
    final sync = oldSync == null
        ? (entity.sync.isDirty ? entity.sync : _metadata())
        : (entity.sync.syncRevision > oldSync.syncRevision
            ? entity.sync
            : _metadata.markModified(oldSync));
    await store.record(entity.uuid).put(
          _db,
          _envelope(SyncPayloadCodec.encodeHistory(entity), sync),
        );
  }

  @override
  Future<void> deleteByNoteUuid(String noteUuid) async {
    final all = await _records(_historyStore).find(_db);
    for (final item in all) {
      if (_payload(item.value)['noteUuid'] == noteUuid) {
        await _records(_historyStore).record(item.key).delete(_db);
      }
    }
  }

  @override
  Future<void> deleteAll() async {
    await _records(_historyStore).delete(_db);
  }

  @override
  Future<History?> getByUuid(String uuid) async {
    final value = await _records(_historyStore).record(uuid).get(_db);
    if (value == null) return null;
    return SyncPayloadCodec.decodeHistory(
      _payload(value),
      sync: _syncFromEnvelope(value) ?? _metadata(),
    );
  }

  @override
  Future<List<History>> getAll() async {
    final snapshots = await _records(_historyStore).find(_db);
    return snapshots.map((item) {
      return SyncPayloadCodec.decodeHistory(
        _payload(item.value),
        sync: _syncFromEnvelope(item.value) ?? _metadata(),
      );
    }).toList();
  }

  @override
  Future<History?> getByNoteUuid(String noteUuid) async {
    final all = await getAll();
    for (final item in all) {
      if (item.noteUuid == noteUuid) return item;
    }
    return null;
  }

  @override
  Future<List<History>> getRecent({int? limit = 10}) async {
    final all = await getAll();
    all.sort((a, b) => b.viewedAt.compareTo(a.viewedAt));
    return limit == null ? all : all.take(limit).toList();
  }
}

class SembastLearningResourceRepository implements LearningResourceRepository {
  SembastLearningResourceRepository(this._db);
  final Database _db;

  @override
  Future<void> save(LearningResource entity) async {
    await _records(_resourceStore).record(entity.uuid).put(_db, {
      'uuid': entity.uuid,
      'topicUuid': entity.topicUuid,
      'title': entity.title,
      'originalFileName': entity.originalFileName,
      'relativeFilePath': entity.relativeFilePath,
      'fileSizeBytes': entity.fileSizeBytes,
      'importedAt': entity.importedAt.toUtc().toIso8601String(),
      'provenance': entity.provenance.name,
    });
  }

  LearningResource _decode(Map<String, Object?> map) {
    final provenance = LearningResourceProvenance.values.firstWhere(
      (item) => item.name == map['provenance'],
      orElse: () => LearningResourceProvenance.unknownLegacy,
    );
    return LearningResource(
      uuid: map['uuid']! as String,
      topicUuid: map['topicUuid']! as String,
      title: map['title']! as String,
      originalFileName: map['originalFileName']! as String,
      relativeFilePath: map['relativeFilePath']! as String,
      fileSizeBytes: (map['fileSizeBytes'] as num).toInt(),
      importedAt: DateTime.parse(map['importedAt']! as String),
      provenance: provenance,
      syncMetadata: null,
    );
  }

  @override
  Future<LearningResource?> getByUuid(String uuid) async {
    final value = await _records(_resourceStore).record(uuid).get(_db);
    return value == null ? null : _decode(value);
  }

  @override
  Future<List<LearningResource>> getByTopicUuid(String topicUuid) async {
    final all = await getAll();
    return all.where((item) => item.topicUuid == topicUuid).toList();
  }

  @override
  Future<List<LearningResource>> getAll() async {
    final snapshots = await _records(_resourceStore).find(_db);
    return snapshots.map((item) => _decode(item.value)).toList();
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _records(_resourceStore).record(uuid).delete(_db);
  }
}
