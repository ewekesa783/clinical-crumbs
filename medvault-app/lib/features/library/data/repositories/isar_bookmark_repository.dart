import 'package:isar/isar.dart';

import '../../../../core/database/sync_tombstone_writer.dart';
import '../../../../core/sync/sync_metadata_factory.dart';
import '../../domain/entities/bookmark.dart';
import '../../domain/repositories/bookmark_repository.dart';
import '../models/bookmark_mapper.dart';
import '../models/bookmark_model.dart';

class IsarBookmarkRepository implements BookmarkRepository {
  IsarBookmarkRepository(this._isar, this._metadataFactory);

  final Isar _isar;
  final SyncMetadataFactory _metadataFactory;

  @override
  Future<void> save(Bookmark bookmark) async {
    final model = BookmarkMapper.toModel(bookmark);

    final existing =
        await _isar.bookmarkModels.where().uuidEqualTo(model.uuid).findFirst();
    if (existing != null) {
      model.id = existing.id;
    }

    await _isar.writeTxn(() async {
      await _isar.bookmarkModels.put(model);
    });
  }

  @override
  Future<void> deleteByNoteUuid(String noteUuid) async {
    await _isar.writeTxn(() async {
      final models = await _isar.bookmarkModels
          .where()
          .noteUuidEqualTo(noteUuid)
          .findAll();

      final tombstoneWriter = SyncTombstoneWriter(
        isar: _isar,
        metadataFactory: _metadataFactory,
      );
      for (final model in models) {
        await tombstoneWriter.writeIfAbsent(
          entityType: SyncTombstoneWriter.bookmark,
          entityUuid: model.uuid,
          currentSync: model.sync,
        );
      }

      await _isar.bookmarkModels.deleteAll(
        models.map((model) => model.id).toList(),
      );
    });
  }

  @override
  Future<void> deleteAll() async {
    await _isar.writeTxn(() async {
      final models = await _isar.bookmarkModels.where().findAll();

      final tombstoneWriter = SyncTombstoneWriter(
        isar: _isar,
        metadataFactory: _metadataFactory,
      );
      for (final model in models) {
        await tombstoneWriter.writeIfAbsent(
          entityType: SyncTombstoneWriter.bookmark,
          entityUuid: model.uuid,
          currentSync: model.sync,
        );
      }

      await _isar.bookmarkModels.deleteAll(
        models.map((model) => model.id).toList(),
      );
    });
  }

  @override
  Future<Bookmark?> getByUuid(String uuid) async {
    final model =
        await _isar.bookmarkModels.where().uuidEqualTo(uuid).findFirst();
    if (model == null) return null;
    return BookmarkMapper.toDomain(model);
  }

  @override
  Future<List<Bookmark>> getAll() async {
    final models = await _isar.bookmarkModels.where().findAll();
    return models.map(BookmarkMapper.toDomain).toList();
  }

  @override
  Future<List<Bookmark>> getByNoteUuid(String noteUuid) async {
    final models =
        await _isar.bookmarkModels.where().noteUuidEqualTo(noteUuid).findAll();
    return models.map(BookmarkMapper.toDomain).toList();
  }

  @override
  Future<List<Bookmark>> getRecent({int limit = 10}) async {
    if (limit <= 0) return [];

    final models = await _isar.bookmarkModels.where().findAll()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));

    return models.take(limit).map(BookmarkMapper.toDomain).toList();
  }
}
