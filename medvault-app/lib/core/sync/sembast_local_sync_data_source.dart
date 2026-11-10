import 'package:sembast/sembast.dart';

import 'local_sync_data_source.dart';
import 'sync_metadata.dart';
import 'sync_metadata_factory.dart';
import 'sync_payload_codec.dart';
import 'sync_payload_eligibility.dart';
import 'supabase_sync_remote_data_source.dart';

/// Browser-backed implementation of [LocalSyncDataSource].
///
/// Live records and deletion tombstones are stored separately. The database
/// is supplied by the web dependency-injection layer and uses IndexedDB.
class SembastLocalSyncDataSource implements LocalSyncDataSource {
  SembastLocalSyncDataSource({
    required Database database,
    required SyncMetadataFactory metadataFactory,
  })  : _database = database,
        _metadataFactory = metadataFactory;

  final Database _database;
  final SyncMetadataFactory _metadataFactory;

  static const supportedEntityTypes = <String>{
    'note',
    'citation',
    'bookmark',
    'history',
    'taxonomy',
  };

  static const _entityOrder = <String, int>{
    'taxonomy': 0,
    'citation': 1,
    'note': 2,
    'bookmark': 3,
    'history': 4,
  };

  static const _storeNames = <String, String>{
    'taxonomy': 'sync_taxonomy',
    'citation': 'sync_citations',
    'note': 'sync_notes',
    'bookmark': 'sync_bookmarks',
    'history': 'sync_history',
  };

  static const _tombstoneStoreName = 'sync_tombstones';

  StoreRef<String, Map<String, Object?>> _store(String entityType) {
    final name = _storeNames[entityType];
    if (name == null) {
      throw ArgumentError.value(entityType, 'entityType');
    }
    return StoreRef<String, Map<String, Object?>>(name);
  }

  StoreRef<String, Map<String, Object?>> get _tombstones =>
      StoreRef<String, Map<String, Object?>>(_tombstoneStoreName);

  String _tombstoneKey(String entityType, String entityUuid) =>
      '$entityType::$entityUuid';

  Map<String, Object?> _metadataToMap(SyncMetadata sync) => {
        'remoteId': sync.remoteId,
        'lastModifiedLocal': sync.lastModifiedLocal.toUtc().toIso8601String(),
        'lastSyncedAt': sync.lastSyncedAt?.toUtc().toIso8601String(),
        'serverVersion': sync.serverVersion,
        'isDirty': sync.isDirty,
        'isDeleted': sync.isDeleted,
        'deviceId': sync.deviceId,
        'syncRevision': sync.syncRevision,
      };

  SyncMetadata _metadataFromMap(Map<String, Object?> map) {
    DateTime? date(Object? value) {
      if (value == null) return null;
      if (value is DateTime) return value.toUtc();
      return DateTime.parse(value.toString()).toUtc();
    }

    return SyncMetadata(
      remoteId: map['remoteId'] as String?,
      lastModifiedLocal: date(map['lastModifiedLocal']) ?? DateTime.now().toUtc(),
      lastSyncedAt: date(map['lastSyncedAt']),
      serverVersion: (map['serverVersion'] as num?)?.toInt(),
      isDirty: map['isDirty'] == true,
      isDeleted: map['isDeleted'] == true,
      deviceId: map['deviceId'] as String? ?? '',
      syncRevision: (map['syncRevision'] as num?)?.toInt() ?? 1,
    );
  }

  Map<String, Object?> _recordEnvelope({
    required Map<String, dynamic> payload,
    required SyncMetadata sync,
  }) =>
      {
        'payload': Map<String, Object?>.from(payload),
        'sync': _metadataToMap(sync),
      };

  Map<String, dynamic>? _payloadOf(Map<String, Object?>? envelope) {
    final value = envelope?['payload'];
    if (value is! Map) return null;
    return Map<String, dynamic>.from(value);
  }

  SyncMetadata? _syncOf(Map<String, Object?>? envelope) {
    final value = envelope?['sync'];
    if (value is! Map) return null;
    return _metadataFromMap(Map<String, Object?>.from(value));
  }

  PendingSyncRecord _pendingRecord({
    required String entityType,
    required String entityUuid,
    required Map<String, dynamic> payload,
    required SyncMetadata sync,
  }) =>
      PendingSyncRecord(
        entityType: entityType,
        entityUuid: entityUuid,
        payload: payload,
        deviceUuid: sync.deviceId,
        clientRevision: sync.syncRevision,
        expectedServerVersion: sync.serverVersion,
      );

  @override
  Future<List<PendingSyncRecord>> getPendingRecords() async {
    final result = <PendingSyncRecord>[];

    for (final entityType in _entityOrder.keys) {
      final snapshots = await _store(entityType).find(_database);

      final entries = <PendingSyncRecord>[];
      for (final snapshot in snapshots) {
        final envelope = snapshot.value;
        final payload = _payloadOf(envelope);
        final sync = _syncOf(envelope);
        if (payload == null || sync == null || !sync.isDirty || sync.isDeleted) {
          continue;
        }

        final uuid = payload['uuid'];
        if (uuid is! String || uuid.isEmpty) continue;

        if (entityType == 'taxonomy') {
          final node = SyncPayloadCodec.decodeTaxonomyNode(
            payload,
            sync: sync,
          );
          if (!SyncPayloadEligibility.shouldUploadTaxonomyNode(node)) {
            continue;
          }
        }

        entries.add(_pendingRecord(
          entityType: entityType,
          entityUuid: uuid,
          payload: payload,
          sync: sync,
        ));
      }

      if (entityType == 'taxonomy') {
        entries.sort((a, b) {
          final aDepth = (a.payload['depth'] as num?)?.toInt() ?? 0;
          final bDepth = (b.payload['depth'] as num?)?.toInt() ?? 0;
          final depthOrder = aDepth.compareTo(bDepth);
          return depthOrder != 0
              ? depthOrder
              : a.entityUuid.compareTo(b.entityUuid);
        });
      }

      result.addAll(entries);
    }

    return List.unmodifiable(result);
  }

  @override
  Future<List<PendingSyncTombstone>> getPendingTombstones() async {
    final snapshots = await _tombstones.find(_database);
    final result = <PendingSyncTombstone>[];

    for (final snapshot in snapshots) {
      final value = snapshot.value;
      final entityType = value['entityType'];
      final entityUuid = value['entityUuid'];
      final rawSync = value['sync'];

      if (entityType is! String ||
          entityUuid is! String ||
          rawSync is! Map ||
          !supportedEntityTypes.contains(entityType)) {
        continue;
      }

      final sync = _metadataFromMap(Map<String, Object?>.from(rawSync));
      if (!sync.isDirty || !sync.isDeleted) continue;

      result.add(PendingSyncTombstone(
        entityType: entityType,
        entityUuid: entityUuid,
        deviceUuid: sync.deviceId,
        clientRevision: sync.syncRevision,
        expectedServerVersion: sync.serverVersion,
      ));
    }

    return List.unmodifiable(result);
  }

  @override
  Future<SyncApplyResult> applyRemoteRecords(
    List<RemoteSyncRecord> remoteRecords,
  ) async {
    var applied = 0;
    var unchanged = 0;
    var conflicts = 0;
    var ignored = 0;

    final ordered = List<RemoteSyncRecord>.of(remoteRecords)
      ..sort((a, b) {
        final aOrder = _entityOrder[a.entityType] ?? 99;
        final bOrder = _entityOrder[b.entityType] ?? 99;
        if (aOrder != bOrder) return aOrder.compareTo(bOrder);

        if (a.entityType == 'taxonomy' && b.entityType == 'taxonomy') {
          final aDepth = (a.payload['depth'] as num?)?.toInt() ?? 0;
          final bDepth = (b.payload['depth'] as num?)?.toInt() ?? 0;
          final depthOrder = aDepth.compareTo(bDepth);
          if (depthOrder != 0) return depthOrder;
        }
        return a.updatedAt.compareTo(b.updatedAt);
      });

    await _database.transaction((txn) async {
      for (final remote in ordered) {
        if (!supportedEntityTypes.contains(remote.entityType) ||
            remote.entityUuid.trim().isEmpty ||
            remote.serverVersion < 1 ||
            remote.clientRevision < 1) {
          ignored++;
          continue;
        }

        final entityType = remote.entityType;
        final store = _store(entityType);
        final tombstoneKey = _tombstoneKey(entityType, remote.entityUuid);
        final tombstone = await _tombstones.record(tombstoneKey).get(txn);
        final rawTombstoneSync = tombstone?['sync'];
        final tombstoneSync = rawTombstoneSync is Map
            ? _metadataFromMap(Map<String, Object?>.from(rawTombstoneSync))
            : null;

        final record = await store.record(remote.entityUuid).get(txn);
        final localSync = _syncOf(record);

        final remoteSync = SyncMetadata(
          remoteId: remote.id,
          lastModifiedLocal: remote.updatedAt.toUtc(),
          lastSyncedAt: DateTime.now().toUtc(),
          serverVersion: remote.serverVersion,
          isDirty: false,
          isDeleted: remote.isDeleted,
          deviceId: remote.deviceUuid,
          syncRevision: remote.clientRevision,
        );

        if (remote.isDeleted) {
          if (entityType == 'taxonomy' && record != null) {
            final payload = _payloadOf(record);
            if (payload?['isUserCreated'] != true) {
              ignored++;
              continue;
            }
          }

          if (localSync != null && localSync.isDirty) {
            conflicts++;
            continue;
          }

          if (localSync != null &&
              (localSync.serverVersion ?? 0) >= remote.serverVersion) {
            unchanged++;
            continue;
          }

          if (tombstoneSync != null && tombstoneSync.isDirty) {
            conflicts++;
            continue;
          }

          if (tombstoneSync != null &&
              (tombstoneSync.serverVersion ?? 0) >= remote.serverVersion) {
            unchanged++;
            continue;
          }

          if (record != null) {
            await store.record(remote.entityUuid).delete(txn);
          }

          await _tombstones.record(tombstoneKey).put(txn, {
            'entityType': entityType,
            'entityUuid': remote.entityUuid,
            'sync': _metadataToMap(remoteSync),
          });
          applied++;
          continue;
        }

        if (remote.payload['uuid'] != remote.entityUuid) {
          ignored++;
          continue;
        }

        if (tombstoneSync != null) {
          if (tombstoneSync.isDirty) {
            if (tombstoneSync.serverVersion == remote.serverVersion) {
              unchanged++;
            } else {
              conflicts++;
            }
            continue;
          }
          if ((tombstoneSync.serverVersion ?? 0) >= remote.serverVersion) {
            unchanged++;
            continue;
          }
          await _tombstones.record(tombstoneKey).delete(txn);
        }

        if (localSync != null) {
          if (localSync.isDirty) {
            if (localSync.serverVersion == remote.serverVersion) {
              unchanged++;
            } else {
              conflicts++;
            }
            continue;
          }
          if ((localSync.serverVersion ?? 0) >= remote.serverVersion) {
            unchanged++;
            continue;
          }
        }

        switch (entityType) {
          case 'taxonomy':
            final node = SyncPayloadCodec.decodeTaxonomyNode(
              remote.payload,
              sync: remoteSync,
            );
            if (!node.isUserCreated) {
              ignored++;
              continue;
            }
            if (node.parentUuid != null) {
              final parent = await _store('taxonomy')
                  .record(node.parentUuid!)
                  .get(txn);
              if (parent == null) {
                conflicts++;
                continue;
              }
            }
            await store.record(remote.entityUuid).put(
              txn,
              _recordEnvelope(
                payload: remote.payload,
                sync: remoteSync,
              ),
            );
            applied++;

          case 'citation':
            SyncPayloadCodec.decodeCitation(remote.payload, sync: remoteSync);
            await store.record(remote.entityUuid).put(
              txn,
              _recordEnvelope(payload: remote.payload, sync: remoteSync),
            );
            applied++;

          case 'note':
            final entity = SyncPayloadCodec.decodeNote(
              remote.payload,
              sync: remoteSync,
            );
            final notes = await store.find(txn);
            final duplicate = notes.any((item) {
              if (item.key == remote.entityUuid) return false;
              final payload = _payloadOf(item.value);
              return payload?['topicUuid'] == entity.topicUuid &&
                  payload?['mode'] == entity.mode.name;
            });
            if (duplicate) {
              conflicts++;
              continue;
            }
            await store.record(remote.entityUuid).put(
              txn,
              _recordEnvelope(payload: remote.payload, sync: remoteSync),
            );
            applied++;

          case 'bookmark':
            SyncPayloadCodec.decodeBookmark(remote.payload, sync: remoteSync);
            await store.record(remote.entityUuid).put(
              txn,
              _recordEnvelope(payload: remote.payload, sync: remoteSync),
            );
            applied++;

          case 'history':
            final entity = SyncPayloadCodec.decodeHistory(
              remote.payload,
              sync: remoteSync,
            );
            final entries = await store.find(txn);
            final duplicate = entries.any((item) {
              if (item.key == remote.entityUuid) return false;
              return _payloadOf(item.value)?['noteUuid'] == entity.noteUuid;
            });
            if (duplicate) {
              conflicts++;
              continue;
            }
            await store.record(remote.entityUuid).put(
              txn,
              _recordEnvelope(payload: remote.payload, sync: remoteSync),
            );
            applied++;

        }
      }
    });

    return SyncApplyResult(
      applied: applied,
      unchanged: unchanged,
      conflicts: conflicts,
      ignored: ignored,
    );
  }

  @override
  Future<bool> acknowledgeRecordUpload({
    required String entityType,
    required String entityUuid,
    required int uploadedRevision,
    required String remoteId,
    required int serverVersion,
  }) async {
    if (!supportedEntityTypes.contains(entityType)) {
      throw ArgumentError.value(entityType, 'entityType');
    }

    return _database.transaction((txn) async {
      final store = _store(entityType);
      final envelope = await store.record(entityUuid).get(txn);
      final payload = _payloadOf(envelope);
      final current = _syncOf(envelope);

      if (payload == null ||
          current == null ||
          current.isDeleted ||
          current.syncRevision < uploadedRevision) {
        return false;
      }

      final acknowledged = _metadataFactory.acknowledgeUpload(
        current: current,
        remoteId: remoteId,
        serverVersion: serverVersion,
        uploadedRevision: uploadedRevision,
      );

      await store.record(entityUuid).put(
        txn,
        _recordEnvelope(payload: payload, sync: acknowledged),
      );
      return true;
    });
  }

  @override
  Future<bool> acknowledgeTombstoneUpload({
    required String entityType,
    required String entityUuid,
    required int uploadedRevision,
  }) async {
    if (!supportedEntityTypes.contains(entityType)) {
      throw ArgumentError.value(entityType, 'entityType');
    }

    return _database.transaction((txn) async {
      final key = _tombstoneKey(entityType, entityUuid);
      final tombstone = await _tombstones.record(key).get(txn);
      final rawSync = tombstone?['sync'];
      if (rawSync is! Map) return false;

      final current = _metadataFromMap(Map<String, Object?>.from(rawSync));
      if (!current.isDirty ||
          !current.isDeleted ||
          current.syncRevision != uploadedRevision) {
        return false;
      }

      await _tombstones.record(key).delete(txn);
      return true;
    });
  }
}
