import 'package:supabase_flutter/supabase_flutter.dart';

/// A record as stored by the account-owned Supabase sync service.
class RemoteSyncRecord {
  const RemoteSyncRecord({
    required this.id,
    required this.entityType,
    required this.entityUuid,
    required this.payload,
    required this.deviceUuid,
    required this.clientRevision,
    required this.serverVersion,
    required this.isDeleted,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String entityType;
  final String entityUuid;
  final Map<String, dynamic> payload;
  final String deviceUuid;
  final int clientRevision;
  final int serverVersion;
  final bool isDeleted;
  final DateTime createdAt;
  final DateTime updatedAt;

  factory RemoteSyncRecord.fromJson(Map<String, dynamic> json) {
    return RemoteSyncRecord(
      id: json['id'] as String,
      entityType: json['entity_type'] as String,
      entityUuid: json['entity_uuid'] as String,
      payload: Map<String, dynamic>.from(json['payload'] as Map),
      deviceUuid: json['device_uuid'] as String,
      clientRevision: (json['client_revision'] as num).toInt(),
      serverVersion: (json['server_version'] as num).toInt(),
      isDeleted: json['is_deleted'] as bool,
      createdAt: DateTime.parse(json['created_at'] as String),
      updatedAt: DateTime.parse(json['updated_at'] as String),
    );
  }
}

/// Injectable boundary around the Supabase operations used by sync.
abstract interface class SyncRemoteTransport {
  bool get isAuthenticated;

  Future<Object?> writeSyncRecord(Map<String, dynamic> parameters);

  Future<List<Map<String, dynamic>>> fetchRecordsPage({
    required int offset,
    required int pageSize,
  });
}

/// Production transport backed by the configured Supabase client.
class SupabaseSyncRemoteTransport implements SyncRemoteTransport {
  SupabaseSyncRemoteTransport(this._client);

  final SupabaseClient _client;

  @override
  bool get isAuthenticated => _client.auth.currentSession != null;

  @override
  Future<Object?> writeSyncRecord(Map<String, dynamic> parameters) {
    return _client.rpc(
      'write_sync_record',
      params: parameters,
    );
  }

  @override
  Future<List<Map<String, dynamic>>> fetchRecordsPage({
    required int offset,
    required int pageSize,
  }) async {
    final response = await _client
        .from('user_sync_records')
        .select(
          'id, entity_type, entity_uuid, payload, device_uuid, '
          'client_revision, server_version, is_deleted, created_at, updated_at',
        )
        .order('updated_at')
        .order('id')
        .range(offset, offset + pageSize - 1);

    return response
        .map((row) => Map<String, dynamic>.from(row))
        .toList(growable: false);
  }
}

/// Supabase transport for account-owned personal records.
///
/// This class does not modify local Isar records or resolve conflicts.
class SupabaseSyncRemoteDataSource {
  SupabaseSyncRemoteDataSource(SupabaseClient client)
      : this.withTransport(SupabaseSyncRemoteTransport(client));

  /// Allows the transport to be replaced with a deterministic test fake.
  SupabaseSyncRemoteDataSource.withTransport(this._transport);

  final SyncRemoteTransport _transport;

  static const supportedEntityTypes = {
    'note',
    'citation',
    'bookmark',
    'history',
    'taxonomy',
  };

  void _requireAuthentication() {
    if (!_transport.isAuthenticated) {
      throw StateError(
        'Authentication is required for record synchronization.',
      );
    }
  }

  /// Creates or updates a remote record through the protected RPC.
  ///
  /// Returns null when the expected server version is stale or the record
  /// no longer exists. A null result must be treated as a conflict.
  Future<RemoteSyncRecord?> writeRecord({
    required String entityType,
    required String entityUuid,
    required Map<String, dynamic> payload,
    required String deviceUuid,
    required int clientRevision,
    required int? expectedServerVersion,
    required bool isDeleted,
  }) async {
    _requireAuthentication();

    if (!supportedEntityTypes.contains(entityType)) {
      throw ArgumentError.value(
        entityType,
        'entityType',
        'Unsupported sync entity.',
      );
    }
    if (entityUuid.trim().isEmpty || deviceUuid.trim().isEmpty) {
      throw ArgumentError('Entity UUID and device UUID are required.');
    }
    if (clientRevision < 1) {
      throw ArgumentError.value(clientRevision, 'clientRevision');
    }
    if (expectedServerVersion != null && expectedServerVersion < 1) {
      throw ArgumentError.value(
        expectedServerVersion,
        'expectedServerVersion',
      );
    }

    final response = await _transport.writeSyncRecord({
      'p_entity_type': entityType,
      'p_entity_uuid': entityUuid,
      'p_payload': payload,
      'p_device_uuid': deviceUuid,
      'p_client_revision': clientRevision,
      'p_expected_server_version': expectedServerVersion,
      'p_is_deleted': isDeleted,
    });

    final rows = response as List;
    if (rows.isEmpty) return null;

    return RemoteSyncRecord.fromJson(
      Map<String, dynamic>.from(rows.first as Map),
    );
  }

  /// Retrieves one ordered page of the authenticated user's remote records.
  ///
  /// The caller advances [offset] until a page contains fewer than
  /// [pageSize] records.
  Future<List<RemoteSyncRecord>> fetchRecordsPage({
    int offset = 0,
    int pageSize = 200,
  }) async {
    _requireAuthentication();

    if (offset < 0 || pageSize < 1 || pageSize > 1000) {
      throw ArgumentError('Invalid remote sync pagination parameters.');
    }

    final rows = await _transport.fetchRecordsPage(
      offset: offset,
      pageSize: pageSize,
    );

    return rows.map(RemoteSyncRecord.fromJson).toList(growable: false);
  }
}
