import 'package:flutter_test/flutter_test.dart';

import 'package:medvault_app/core/sync/supabase_sync_remote_data_source.dart';

class FakeSyncRemoteTransport implements SyncRemoteTransport {
  FakeSyncRemoteTransport({
    this.authenticated = true,
    this.writeResponse,
    this.pageResponse = const [],
  });

  bool authenticated;
  Object? writeResponse;
  List<Map<String, dynamic>> pageResponse;

  Map<String, dynamic>? lastWriteParameters;
  int? lastOffset;
  int? lastPageSize;
  int writeCalls = 0;
  int fetchCalls = 0;

  @override
  bool get isAuthenticated => authenticated;

  @override
  Future<Object?> writeSyncRecord(Map<String, dynamic> parameters) async {
    writeCalls++;
    lastWriteParameters = parameters;
    return writeResponse;
  }

  @override
  Future<List<Map<String, dynamic>>> fetchRecordsPage({
    required int offset,
    required int pageSize,
  }) async {
    fetchCalls++;
    lastOffset = offset;
    lastPageSize = pageSize;
    return pageResponse;
  }
}

Map<String, dynamic> remoteRecord({
  bool isDeleted = false,
  int serverVersion = 1,
}) {
  return {
    'id': 'remote-record-1',
    'entity_type': 'note',
    'entity_uuid': 'local-note-1',
    'payload': {'title': 'Cardiology'},
    'device_uuid': 'device-1',
    'client_revision': 3,
    'server_version': serverVersion,
    'is_deleted': isDeleted,
    'created_at': '2026-11-03T10:00:00.000Z',
    'updated_at': '2026-11-03T10:05:00.000Z',
  };
}

void main() {
  group('SupabaseSyncRemoteDataSource', () {
    test('parses a successful new-record write and its server version',
        () async {
      final transport = FakeSyncRemoteTransport(
        writeResponse: [remoteRecord(serverVersion: 1)],
      );
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      final result = await source.writeRecord(
        entityType: 'note',
        entityUuid: 'local-note-1',
        payload: {'title': 'Cardiology'},
        deviceUuid: 'device-1',
        clientRevision: 1,
        expectedServerVersion: null,
        isDeleted: false,
      );

      expect(result, isNotNull);
      expect(result!.id, 'remote-record-1');
      expect(result.serverVersion, 1);
      expect(result.clientRevision, 3);
      expect(
          transport.lastWriteParameters!['p_expected_server_version'], isNull);
      expect(transport.lastWriteParameters!['p_entity_type'], 'note');
      expect(transport.writeCalls, 1);
    });

    test('sends the expected server version when updating a record', () async {
      final transport = FakeSyncRemoteTransport(
        writeResponse: [remoteRecord(serverVersion: 2)],
      );
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      final result = await source.writeRecord(
        entityType: 'note',
        entityUuid: 'local-note-1',
        payload: {'title': 'Updated cardiology'},
        deviceUuid: 'device-1',
        clientRevision: 4,
        expectedServerVersion: 1,
        isDeleted: false,
      );

      expect(result!.serverVersion, 2);
      expect(transport.lastWriteParameters!['p_expected_server_version'], 1);
      expect(transport.lastWriteParameters!['p_client_revision'], 4);
    });

    test('returns null when the server reports a version conflict', () async {
      final transport = FakeSyncRemoteTransport(writeResponse: []);
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      final result = await source.writeRecord(
        entityType: 'note',
        entityUuid: 'local-note-1',
        payload: {'title': 'Conflicting edit'},
        deviceUuid: 'device-1',
        clientRevision: 5,
        expectedServerVersion: 2,
        isDeleted: false,
      );

      expect(result, isNull);
      expect(transport.writeCalls, 1);
    });

    test('parses remote tombstones', () async {
      final transport = FakeSyncRemoteTransport(
        writeResponse: [remoteRecord(isDeleted: true, serverVersion: 3)],
      );
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      final result = await source.writeRecord(
        entityType: 'note',
        entityUuid: 'local-note-1',
        payload: {'title': 'Cardiology'},
        deviceUuid: 'device-1',
        clientRevision: 6,
        expectedServerVersion: 2,
        isDeleted: true,
      );

      expect(result!.isDeleted, isTrue);
      expect(result.serverVersion, 3);
      expect(transport.lastWriteParameters!['p_is_deleted'], isTrue);
    });

    test('rejects unauthenticated writes and reads', () async {
      final transport = FakeSyncRemoteTransport(authenticated: false);
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      await expectLater(
        source.writeRecord(
          entityType: 'note',
          entityUuid: 'note-1',
          payload: {},
          deviceUuid: 'device-1',
          clientRevision: 1,
          expectedServerVersion: null,
          isDeleted: false,
        ),
        throwsA(isA<StateError>()),
      );

      await expectLater(
        source.fetchRecordsPage(),
        throwsA(isA<StateError>()),
      );

      expect(transport.writeCalls, 0);
      expect(transport.fetchCalls, 0);
    });

    test('rejects unsupported entity types before making a request', () async {
      final transport = FakeSyncRemoteTransport();
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      await expectLater(
        source.writeRecord(
          entityType: 'learning_resource',
          entityUuid: 'resource-1',
          payload: {},
          deviceUuid: 'device-1',
          clientRevision: 1,
          expectedServerVersion: null,
          isDeleted: false,
        ),
        throwsA(isA<ArgumentError>()),
      );

      expect(transport.writeCalls, 0);
    });

    test('fetches and parses a page using the requested pagination', () async {
      final transport = FakeSyncRemoteTransport(
        pageResponse: [
          remoteRecord(),
          {
            ...remoteRecord(),
            'id': 'remote-record-2',
            'entity_uuid': 'local-note-2',
          },
        ],
      );
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      final records = await source.fetchRecordsPage(
        offset: 200,
        pageSize: 100,
      );

      expect(records, hasLength(2));
      expect(records.first.entityUuid, 'local-note-1');
      expect(records.last.entityUuid, 'local-note-2');
      expect(transport.lastOffset, 200);
      expect(transport.lastPageSize, 100);
    });

    test('rejects invalid pagination parameters', () async {
      final transport = FakeSyncRemoteTransport();
      final source = SupabaseSyncRemoteDataSource.withTransport(transport);

      await expectLater(
        source.fetchRecordsPage(offset: -1),
        throwsA(isA<ArgumentError>()),
      );
      await expectLater(
        source.fetchRecordsPage(pageSize: 1001),
        throwsA(isA<ArgumentError>()),
      );

      expect(transport.fetchCalls, 0);
    });
  });
}
