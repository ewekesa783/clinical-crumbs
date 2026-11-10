import 'package:isar/isar.dart';

import '../../features/library/data/models/bookmark_mapper.dart';
import '../../features/library/data/models/bookmark_model.dart';
import '../../features/library/data/models/citation_mapper.dart';
import '../../features/library/data/models/citation_model.dart';
import '../../features/library/data/models/history_mapper.dart';
import '../../features/library/data/models/history_model.dart';
import '../../features/library/data/models/note_mapper.dart';
import '../../features/library/data/models/note_model.dart';
import '../../features/library/data/models/taxonomy_node_mapper.dart';
import '../../features/library/data/models/taxonomy_node_model.dart';
import '../database/sync_metadata_mapper.dart';
import '../database/sync_tombstone_model.dart';
import 'supabase_sync_remote_data_source.dart';
import '../database/sync_tombstone_repository.dart';
import 'local_sync_data_source.dart';
import 'sync_metadata.dart';
import 'sync_metadata_factory.dart';
import 'sync_payload_codec.dart';
import 'sync_payload_eligibility.dart';

/// Reads pending local changes and safely acknowledges remote uploads.
///
/// Local Isar remains the source of truth. Acknowledgements are applied
/// transactionally and never overwrite a newer local revision.
class IsarLocalSyncDataSource implements LocalSyncDataSource {
  const IsarLocalSyncDataSource({
    required Isar isar,
    required SyncMetadataFactory metadataFactory,
    required SyncTombstoneRepository tombstoneRepository,
  })  : _isar = isar,
        _metadataFactory = metadataFactory,
        _tombstoneRepository = tombstoneRepository;

  final Isar _isar;
  final SyncMetadataFactory _metadataFactory;
  final SyncTombstoneRepository _tombstoneRepository;

  static const supportedEntityTypes = {
    'note',
    'citation',
    'bookmark',
    'history',
    'taxonomy',
  };

  /// Returns live dirty records in dependency-aware upload order.
  ///
  /// Taxonomy is parent-first, followed by citations, notes, bookmarks
  /// and history. Derived taxonomy note counts are excluded by the codec.
  Future<List<PendingSyncRecord>> getPendingRecords() async {
    final records = <PendingSyncRecord>[];

    final taxonomyModels = await _isar.taxonomyNodeModels.where().findAll();
    final taxonomyNodes = taxonomyModels
        .map(TaxonomyNodeMapper.toDomain)
        .where(SyncPayloadEligibility.shouldUploadTaxonomyNode)
        .toList()
      ..sort((a, b) {
        final depthOrder = a.depth.compareTo(b.depth);
        if (depthOrder != 0) return depthOrder;
        return a.uuid.compareTo(b.uuid);
      });

    for (final node in taxonomyNodes) {
      records.add(_record(
        entityType: 'taxonomy',
        entityUuid: node.uuid,
        payload: SyncPayloadCodec.encodeTaxonomyNode(node),
        sync: node.sync,
      ));
    }

    final citations = await _isar.citationModels.where().findAll();
    for (final model in citations) {
      final citation = CitationMapper.toDomain(model);
      if (_isPendingLiveRecord(citation.sync)) {
        records.add(_record(
          entityType: 'citation',
          entityUuid: citation.uuid,
          payload: SyncPayloadCodec.encodeCitation(citation),
          sync: citation.sync,
        ));
      }
    }

    final notes = await _isar.noteModels.where().findAll();
    for (final model in notes) {
      final note = NoteMapper.toDomain(model);
      if (_isPendingLiveRecord(note.sync)) {
        records.add(_record(
          entityType: 'note',
          entityUuid: note.uuid,
          payload: SyncPayloadCodec.encodeNote(note),
          sync: note.sync,
        ));
      }
    }

    final bookmarks = await _isar.bookmarkModels.where().findAll();
    for (final model in bookmarks) {
      final bookmark = BookmarkMapper.toDomain(model);
      if (_isPendingLiveRecord(bookmark.sync)) {
        records.add(_record(
          entityType: 'bookmark',
          entityUuid: bookmark.uuid,
          payload: SyncPayloadCodec.encodeBookmark(bookmark),
          sync: bookmark.sync,
        ));
      }
    }

    final historyEntries = await _isar.historyModels.where().findAll();
    for (final model in historyEntries) {
      final history = HistoryMapper.toDomain(model);
      if (_isPendingLiveRecord(history.sync)) {
        records.add(_record(
          entityType: 'history',
          entityUuid: history.uuid,
          payload: SyncPayloadCodec.encodeHistory(history),
          sync: history.sync,
        ));
      }
    }

    return List.unmodifiable(records);
  }

  /// Returns pending tombstones separately from live record payloads.
  Future<List<PendingSyncTombstone>> getPendingTombstones() async {
    final tombstones = await _tombstoneRepository.getAll();

    final pending = tombstones.where((tombstone) {
      final sync = SyncMetadataMapper.toDomain(tombstone.sync);
      return supportedEntityTypes.contains(tombstone.entityType) &&
          sync.isDirty &&
          sync.isDeleted;
    }).map((tombstone) {
      final sync = SyncMetadataMapper.toDomain(tombstone.sync);
      return PendingSyncTombstone(
        entityType: tombstone.entityType,
        entityUuid: tombstone.entityUuid,
        deviceUuid: sync.deviceId,
        clientRevision: sync.syncRevision,
        expectedServerVersion: sync.serverVersion,
      );
    }).toList();

    return List.unmodifiable(pending);
  }

  /// Applies remote records without overwriting unsynced local changes.
  ///
  /// Taxonomy records are processed parent-first. A local dirty record is
  /// preserved; if the remote version has moved beyond its local baseline,
  /// the record is reported as a conflict for later resolution.
  Future<SyncApplyResult> applyRemoteRecords(
    List<RemoteSyncRecord> remoteRecords,
  ) async {
    var applied = 0;
    var unchanged = 0;
    var conflicts = 0;
    var ignored = 0;

    final ordered = List<RemoteSyncRecord>.of(remoteRecords)
      ..sort((a, b) {
        final aTaxonomy = a.entityType == 'taxonomy';
        final bTaxonomy = b.entityType == 'taxonomy';

        if (aTaxonomy != bTaxonomy) return aTaxonomy ? -1 : 1;

        if (aTaxonomy && bTaxonomy) {
          final aDepth = a.payload['depth'];
          final bDepth = b.payload['depth'];
          final depthOrder = (aDepth is num ? aDepth.toInt() : 0).compareTo(
            bDepth is num ? bDepth.toInt() : 0,
          );
          if (depthOrder != 0) return depthOrder;
        }

        return a.updatedAt.compareTo(b.updatedAt);
      });

    await _isar.writeTxn(() async {
      for (final remote in ordered) {
        if (!supportedEntityTypes.contains(remote.entityType) ||
            remote.entityUuid.trim().isEmpty ||
            remote.serverVersion < 1 ||
            remote.clientRevision < 1) {
          ignored++;
          continue;
        }

        final remoteSync = SyncMetadata(
          remoteId: remote.id,
          lastModifiedLocal: remote.updatedAt,
          lastSyncedAt: DateTime.now().toUtc(),
          serverVersion: remote.serverVersion,
          isDirty: false,
          isDeleted: remote.isDeleted,
          deviceId: remote.deviceUuid,
          syncRevision: remote.clientRevision,
        );

        final tombstones = await _isar.syncTombstoneModels.where().findAll();
        SyncTombstoneModel? existingTombstone;
        for (final item in tombstones) {
          if (item.entityType == remote.entityType &&
              item.entityUuid == remote.entityUuid) {
            existingTombstone = item;
            break;
          }
        }

        if (remote.isDeleted) {
          SyncMetadata? localSync;

          switch (remote.entityType) {
            case 'note':
              final items = await _isar.noteModels.where().findAll();
              for (final item in items) {
                if (item.uuid == remote.entityUuid) {
                  localSync = SyncMetadataMapper.toDomain(item.sync);
                  if (!_canAcceptRemote(localSync, remote)) {
                    if (localSync.isDirty &&
                        localSync.serverVersion != remote.serverVersion) {
                      conflicts++;
                    } else {
                      unchanged++;
                    }
                    break;
                  }
                  await _isar.noteModels.delete(item.id);
                  break;
                }
              }

            case 'citation':
              final items = await _isar.citationModels.where().findAll();
              for (final item in items) {
                if (item.uuid == remote.entityUuid) {
                  localSync = SyncMetadataMapper.toDomain(item.sync);
                  if (!_canAcceptRemote(localSync, remote)) {
                    if (localSync.isDirty &&
                        localSync.serverVersion != remote.serverVersion) {
                      conflicts++;
                    } else {
                      unchanged++;
                    }
                    break;
                  }
                  await _isar.citationModels.delete(item.id);
                  break;
                }
              }

            case 'bookmark':
              final items = await _isar.bookmarkModels.where().findAll();
              for (final item in items) {
                if (item.uuid == remote.entityUuid) {
                  localSync = SyncMetadataMapper.toDomain(item.sync);
                  if (!_canAcceptRemote(localSync, remote)) {
                    if (localSync.isDirty &&
                        localSync.serverVersion != remote.serverVersion) {
                      conflicts++;
                    } else {
                      unchanged++;
                    }
                    break;
                  }
                  await _isar.bookmarkModels.delete(item.id);
                  break;
                }
              }

            case 'history':
              final items = await _isar.historyModels.where().findAll();
              for (final item in items) {
                if (item.uuid == remote.entityUuid) {
                  localSync = SyncMetadataMapper.toDomain(item.sync);
                  if (!_canAcceptRemote(localSync, remote)) {
                    if (localSync.isDirty &&
                        localSync.serverVersion != remote.serverVersion) {
                      conflicts++;
                    } else {
                      unchanged++;
                    }
                    break;
                  }
                  await _isar.historyModels.delete(item.id);
                  break;
                }
              }

            case 'taxonomy':
              final items = await _isar.taxonomyNodeModels.where().findAll();
              for (final item in items) {
                if (item.uuid == remote.entityUuid) {
                  if (!item.isUserCreated) {
                    ignored++;
                    break;
                  }
                  localSync = SyncMetadataMapper.toDomain(item.sync);
                  if (!_canAcceptRemote(localSync, remote)) {
                    if (localSync.isDirty &&
                        localSync.serverVersion != remote.serverVersion) {
                      conflicts++;
                    } else {
                      unchanged++;
                    }
                    break;
                  }
                  await _isar.taxonomyNodeModels.delete(item.id);
                  break;
                }
              }
          }

          // Never let a remote deletion overwrite an unsynced local edit.
          if (localSync != null && localSync.isDirty) {
            conflicts++;
            continue;
          }

          // A clean local record already at or beyond this version is
          // newer than, or already reflects, the incoming deletion.
          if (localSync != null && !_canAcceptRemote(localSync, remote)) {
            unchanged++;
            continue;
          }

          // An unsynced local deletion must also remain untouched.
          if (existingTombstone != null && existingTombstone.sync.isDirty) {
            conflicts++;
            continue;
          }

          if (existingTombstone != null &&
              (existingTombstone.sync.serverVersion ?? 0) >=
                  remote.serverVersion) {
            unchanged++;
            continue;
          }

          final tombstone = existingTombstone ?? SyncTombstoneModel();
          tombstone
            ..entityType = remote.entityType
            ..entityUuid = remote.entityUuid
            ..sync = SyncMetadataMapper.toModel(remoteSync);
          await _isar.syncTombstoneModels.put(tombstone);
          applied++;
          continue;
        }

        final payloadUuid = remote.payload['uuid'];
        if (payloadUuid != remote.entityUuid) {
          ignored++;
          continue;
        }

        if (existingTombstone != null) {
          final tombstoneSync =
              SyncMetadataMapper.toDomain(existingTombstone.sync);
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
          await _isar.syncTombstoneModels.delete(existingTombstone.id);
        }

        switch (remote.entityType) {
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
              final parents = await _isar.taxonomyNodeModels.where().findAll();
              if (!parents.any((item) => item.uuid == node.parentUuid)) {
                conflicts++;
                continue;
              }
            }
            final items = await _isar.taxonomyNodeModels.where().findAll();
            TaxonomyNodeModel? existing;
            for (final item in items) {
              if (item.uuid == node.uuid) {
                existing = item;
                break;
              }
            }
            if (existing != null) {
              final current = SyncMetadataMapper.toDomain(existing.sync);
              if (current.isDirty) {
                if (current.serverVersion == remote.serverVersion) {
                  unchanged++;
                } else {
                  conflicts++;
                }
                continue;
              }
              if ((current.serverVersion ?? 0) >= remote.serverVersion) {
                unchanged++;
                continue;
              }
              if (!existing.isUserCreated) {
                ignored++;
                continue;
              }
            }
            final model = TaxonomyNodeMapper.toModel(node);
            if (existing != null) model.id = existing.id;
            await _isar.taxonomyNodeModels.put(model);
            applied++;

          case 'citation':
            final entity = SyncPayloadCodec.decodeCitation(
              remote.payload,
              sync: remoteSync,
            );
            final items = await _isar.citationModels.where().findAll();
            CitationModel? existing;
            for (final item in items) {
              if (item.uuid == entity.uuid) {
                existing = item;
                break;
              }
            }
            if (existing != null) {
              final current = SyncMetadataMapper.toDomain(existing.sync);
              if (current.isDirty) {
                if (current.serverVersion == remote.serverVersion) {
                  unchanged++;
                } else {
                  conflicts++;
                }
                continue;
              }
              if ((current.serverVersion ?? 0) >= remote.serverVersion) {
                unchanged++;
                continue;
              }
            }
            final model = CitationMapper.toModel(entity);
            if (existing != null) model.id = existing.id;
            await _isar.citationModels.put(model);
            applied++;

          case 'note':
            final entity = SyncPayloadCodec.decodeNote(
              remote.payload,
              sync: remoteSync,
            );
            final items = await _isar.noteModels.where().findAll();
            NoteModel? existing;
            for (final item in items) {
              if (item.uuid == entity.uuid) {
                existing = item;
                break;
              }
            }
            if (existing != null) {
              final current = SyncMetadataMapper.toDomain(existing.sync);
              if (current.isDirty) {
                if (current.serverVersion == remote.serverVersion) {
                  unchanged++;
                } else {
                  conflicts++;
                }
                continue;
              }
              if ((current.serverVersion ?? 0) >= remote.serverVersion) {
                unchanged++;
                continue;
              }
            } else if (items.any((item) =>
                item.topicUuid == entity.topicUuid &&
                item.mode == entity.mode)) {
              conflicts++;
              continue;
            }
            final model = NoteMapper.toModel(entity);
            if (existing != null) model.id = existing.id;
            await _isar.noteModels.put(model);
            applied++;

          case 'bookmark':
            final entity = SyncPayloadCodec.decodeBookmark(
              remote.payload,
              sync: remoteSync,
            );
            final items = await _isar.bookmarkModels.where().findAll();
            BookmarkModel? existing;
            for (final item in items) {
              if (item.uuid == entity.uuid) {
                existing = item;
                break;
              }
            }
            if (existing != null) {
              final current = SyncMetadataMapper.toDomain(existing.sync);
              if (current.isDirty) {
                if (current.serverVersion == remote.serverVersion) {
                  unchanged++;
                } else {
                  conflicts++;
                }
                continue;
              }
              if ((current.serverVersion ?? 0) >= remote.serverVersion) {
                unchanged++;
                continue;
              }
            }
            final model = BookmarkMapper.toModel(entity);
            if (existing != null) model.id = existing.id;
            await _isar.bookmarkModels.put(model);
            applied++;

          case 'history':
            final entity = SyncPayloadCodec.decodeHistory(
              remote.payload,
              sync: remoteSync,
            );
            final items = await _isar.historyModels.where().findAll();
            HistoryModel? existing;
            for (final item in items) {
              if (item.uuid == entity.uuid) {
                existing = item;
                break;
              }
            }
            if (existing != null) {
              final current = SyncMetadataMapper.toDomain(existing.sync);
              if (current.isDirty) {
                if (current.serverVersion == remote.serverVersion) {
                  unchanged++;
                } else {
                  conflicts++;
                }
                continue;
              }
              if ((current.serverVersion ?? 0) >= remote.serverVersion) {
                unchanged++;
                continue;
              }
            } else if (items.any((item) => item.noteUuid == entity.noteUuid)) {
              conflicts++;
              continue;
            }
            final model = HistoryMapper.toModel(entity);
            if (existing != null) model.id = existing.id;
            await _isar.historyModels.put(model);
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

  bool _canAcceptRemote(SyncMetadata local, RemoteSyncRecord remote) {
    if (local.isDirty) return false;
    return (local.serverVersion ?? 0) < remote.serverVersion;
  }

  /// Applies a successful live-record upload acknowledgement.
  ///
  /// Returns false if the record no longer exists, has been deleted, or
  /// its revision cannot safely be acknowledged.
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

    return _isar.writeTxn(() async {
      switch (entityType) {
        case 'note':
          final model = await _isar.noteModels
              .filter()
              .uuidEqualTo(entityUuid)
              .findFirst();
          if (model == null) return false;
          final current = SyncMetadataMapper.toDomain(model.sync);
          if (current.isDeleted || current.syncRevision < uploadedRevision) {
            return false;
          }
          model.sync = SyncMetadataMapper.toModel(
            _metadataFactory.acknowledgeUpload(
              current: current,
              remoteId: remoteId,
              serverVersion: serverVersion,
              uploadedRevision: uploadedRevision,
            ),
          );
          await _isar.noteModels.put(model);
          return true;

        case 'citation':
          final model = await _isar.citationModels
              .filter()
              .uuidEqualTo(entityUuid)
              .findFirst();
          if (model == null) return false;
          final current = SyncMetadataMapper.toDomain(model.sync);
          if (current.isDeleted || current.syncRevision < uploadedRevision) {
            return false;
          }
          model.sync = SyncMetadataMapper.toModel(
            _metadataFactory.acknowledgeUpload(
              current: current,
              remoteId: remoteId,
              serverVersion: serverVersion,
              uploadedRevision: uploadedRevision,
            ),
          );
          await _isar.citationModels.put(model);
          return true;

        case 'bookmark':
          final model = await _isar.bookmarkModels
              .filter()
              .uuidEqualTo(entityUuid)
              .findFirst();
          if (model == null) return false;
          final current = SyncMetadataMapper.toDomain(model.sync);
          if (current.isDeleted || current.syncRevision < uploadedRevision) {
            return false;
          }
          model.sync = SyncMetadataMapper.toModel(
            _metadataFactory.acknowledgeUpload(
              current: current,
              remoteId: remoteId,
              serverVersion: serverVersion,
              uploadedRevision: uploadedRevision,
            ),
          );
          await _isar.bookmarkModels.put(model);
          return true;

        case 'history':
          final model = await _isar.historyModels
              .filter()
              .uuidEqualTo(entityUuid)
              .findFirst();
          if (model == null) return false;
          final current = SyncMetadataMapper.toDomain(model.sync);
          if (current.isDeleted || current.syncRevision < uploadedRevision) {
            return false;
          }
          model.sync = SyncMetadataMapper.toModel(
            _metadataFactory.acknowledgeUpload(
              current: current,
              remoteId: remoteId,
              serverVersion: serverVersion,
              uploadedRevision: uploadedRevision,
            ),
          );
          await _isar.historyModels.put(model);
          return true;

        case 'taxonomy':
          final model = await _isar.taxonomyNodeModels
              .filter()
              .uuidEqualTo(entityUuid)
              .findFirst();
          if (model == null) return false;
          final current = SyncMetadataMapper.toDomain(model.sync);
          if (current.isDeleted ||
              current.syncRevision < uploadedRevision ||
              !model.isUserCreated) {
            return false;
          }
          model.sync = SyncMetadataMapper.toModel(
            _metadataFactory.acknowledgeUpload(
              current: current,
              remoteId: remoteId,
              serverVersion: serverVersion,
              uploadedRevision: uploadedRevision,
            ),
          );
          await _isar.taxonomyNodeModels.put(model);
          return true;
      }

      return false;
    });
  }

  /// Acknowledges an uploaded deletion only if it has not changed
  /// since the upload began.
  Future<bool> acknowledgeTombstoneUpload({
    required String entityType,
    required String entityUuid,
    required int uploadedRevision,
  }) async {
    if (!supportedEntityTypes.contains(entityType)) {
      throw ArgumentError.value(entityType, 'entityType');
    }

    return _tombstoneRepository.acknowledgeIfRevisionMatches(
      entityType: entityType,
      entityUuid: entityUuid,
      syncRevision: uploadedRevision,
    );
  }

  PendingSyncRecord _record({
    required String entityType,
    required String entityUuid,
    required Map<String, dynamic> payload,
    required SyncMetadata sync,
  }) {
    return PendingSyncRecord(
      entityType: entityType,
      entityUuid: entityUuid,
      payload: payload,
      deviceUuid: sync.deviceId,
      clientRevision: sync.syncRevision,
      expectedServerVersion: sync.serverVersion,
    );
  }

  bool _isPendingLiveRecord(SyncMetadata sync) {
    return sync.isDirty && !sync.isDeleted;
  }
}
