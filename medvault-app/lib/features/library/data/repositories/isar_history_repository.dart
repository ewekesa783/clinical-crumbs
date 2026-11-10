import 'package:isar/isar.dart';

import '../../../../core/database/sync_tombstone_writer.dart';
import '../../../../core/sync/sync_metadata_factory.dart';
import '../../domain/entities/history.dart';
import '../../domain/repositories/history_repository.dart';
import '../models/history_mapper.dart';
import '../models/history_model.dart';

class IsarHistoryRepository implements HistoryRepository {
  IsarHistoryRepository(this._isar, this._metadataFactory);

  final Isar _isar;
  final SyncMetadataFactory _metadataFactory;

  @override
  Future<void> save(History history) async {
    final model = HistoryMapper.toModel(history);

    final existing =
        await _isar.historyModels.where().uuidEqualTo(model.uuid).findFirst();
    if (existing != null) {
      model.id = existing.id;
    }

    await _isar.writeTxn(() async {
      await _isar.historyModels.put(model);
    });
  }

  @override
  Future<void> deleteByNoteUuid(String noteUuid) async {
    await _isar.writeTxn(() async {
      final models =
          await _isar.historyModels.where().noteUuidEqualTo(noteUuid).findAll();

      final tombstoneWriter = SyncTombstoneWriter(
        isar: _isar,
        metadataFactory: _metadataFactory,
      );
      for (final model in models) {
        await tombstoneWriter.writeIfAbsent(
          entityType: SyncTombstoneWriter.history,
          entityUuid: model.uuid,
          currentSync: model.sync,
        );
      }

      await _isar.historyModels.deleteAll(
        models.map((model) => model.id).toList(),
      );
    });
  }

  @override
  Future<void> deleteAll() async {
    await _isar.writeTxn(() async {
      final models = await _isar.historyModels.where().findAll();

      final tombstoneWriter = SyncTombstoneWriter(
        isar: _isar,
        metadataFactory: _metadataFactory,
      );
      for (final model in models) {
        await tombstoneWriter.writeIfAbsent(
          entityType: SyncTombstoneWriter.history,
          entityUuid: model.uuid,
          currentSync: model.sync,
        );
      }

      await _isar.historyModels.deleteAll(
        models.map((model) => model.id).toList(),
      );
    });
  }

  @override
  Future<History?> getByUuid(String uuid) async {
    final model =
        await _isar.historyModels.where().uuidEqualTo(uuid).findFirst();
    if (model == null) return null;
    return HistoryMapper.toDomain(model);
  }

  @override
  Future<List<History>> getAll() async {
    final models = await _isar.historyModels.where().findAll();
    return models.map(HistoryMapper.toDomain).toList();
  }

  @override
  Future<History?> getByNoteUuid(String noteUuid) async {
    final model =
        await _isar.historyModels.where().noteUuidEqualTo(noteUuid).findFirst();
    if (model == null) return null;
    return HistoryMapper.toDomain(model);
  }

  @override
  Future<List<History>> getRecent({int? limit = 10}) async {
    if (limit != null && limit <= 0) return [];

    final models = await _isar.historyModels.where().findAll()
      ..sort((a, b) => b.viewedAt.compareTo(a.viewedAt));

    final selected = limit == null ? models : models.take(limit);
    return selected.map(HistoryMapper.toDomain).toList();
  }
}
