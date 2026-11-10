import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../backend/supabase_client_provider.dart';
import '../di/providers.dart';
import 'sync_coordinator.dart';
import 'supabase_sync_remote_data_source.dart';

final syncCoordinatorProvider = FutureProvider<SyncCoordinator?>((ref) async {
  final client = await ref.watch(supabaseClientProvider.future);
  if (client == null) return null;

  final local = await ref.watch(isarLocalSyncDataSourceProvider.future);

  return SyncCoordinator(
    local: local,
    remote: SupabaseSyncRemoteDataSource(client),
  );
});
