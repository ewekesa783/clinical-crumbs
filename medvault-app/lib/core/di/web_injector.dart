import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../database/web_database.dart';
import '../content/r2_published_content_catalog.dart';
import '../content/published_content_repository_overlays.dart';
import '../database/sembast_web_repositories.dart';
import '../storage/device_identity_repository.dart';
import '../storage/shared_preferences_device_identity_repository.dart';
import '../sync/local_sync_data_source.dart';
import '../sync/sembast_local_sync_data_source.dart';
import '../sync/sync_metadata_factory.dart';
import '../time/clock.dart';
import '../utils/uuid_generator.dart';
import '../../features/library/domain/repositories/taxonomy_repository.dart';
import '../../features/library/domain/repositories/note_repository.dart';
import '../../features/library/domain/repositories/citation_repository.dart';
import '../../features/library/domain/repositories/bookmark_repository.dart';
import '../../features/library/domain/repositories/history_repository.dart';
import '../../features/library/domain/repositories/learning_resource_repository.dart';
import '../../features/library/domain/services/library_service.dart';
import '../../features/library/domain/services/taxonomy_navigation_service.dart';

/// Native Isar is unavailable in the browser.
final appDatabaseProvider = FutureProvider<dynamic>((ref) async {
  throw UnsupportedError('Isar database operations are unavailable on web.');
});

final clockProvider = Provider<Clock>((ref) => const SystemClock());

final deviceIdentityRepositoryProvider =
    FutureProvider<DeviceIdentityRepository>((ref) async {
  final uuid = UuidGenerator();
  return SharedPreferencesDeviceIdentityRepository(
    generateUuid: uuid.call,
  );
});

final syncMetadataFactoryProvider =
    FutureProvider<SyncMetadataFactory>((ref) async {
  final identityRepository =
      await ref.watch(deviceIdentityRepositoryProvider.future);
  final identity = await identityRepository.getOrCreate();

  return SyncMetadataFactory(
    deviceIdentity: identity,
    clock: ref.watch(clockProvider),
  );
});

final webRepositoriesProvider =
    FutureProvider<SembastWebRepositories>((ref) async {
  final database = await WebDatabase.open();
  final metadataFactory = await ref.watch(syncMetadataFactoryProvider.future);

  return SembastWebRepositories(
    database: database,
    metadataFactory: metadataFactory,
  );
});

final taxonomyRepositoryProvider = FutureProvider<TaxonomyRepository>(
  (ref) async {
    final repositories = await ref.watch(webRepositoriesProvider.future);
    final catalog = await ref.watch(r2PublishedContentCatalogProvider.future);
    return PublishedOverlayTaxonomyRepository(
      local: repositories.taxonomy,
      catalog: catalog,
    );
  },
);

final noteRepositoryProvider = FutureProvider<NoteRepository>(
  (ref) async => (await ref.watch(webRepositoriesProvider.future)).notes,
);

final citationRepositoryProvider = FutureProvider<CitationRepository>(
  (ref) async => (await ref.watch(webRepositoriesProvider.future)).citations,
);

final bookmarkRepositoryProvider = FutureProvider<BookmarkRepository>(
  (ref) async => (await ref.watch(webRepositoriesProvider.future)).bookmarks,
);

final historyRepositoryProvider = FutureProvider<HistoryRepository>(
  (ref) async => (await ref.watch(webRepositoriesProvider.future)).history,
);

final learningResourceRepositoryProvider =
    FutureProvider<LearningResourceRepository>((ref) async {
  final repositories = await ref.watch(webRepositoriesProvider.future);
  final catalog = await ref.watch(r2PublishedContentCatalogProvider.future);
  return PublishedOverlayLearningResourceRepository(
    local: repositories.learningResources,
    catalog: catalog,
  );
});

final taxonomyNavigationServiceProvider =
    FutureProvider<TaxonomyNavigationService>((ref) async {
  final repository = await ref.watch(taxonomyRepositoryProvider.future);
  return TaxonomyNavigationService(taxonomyRepository: repository);
});

final libraryServiceProvider = FutureProvider<LibraryService>((ref) async {
  final taxonomy = await ref.watch(taxonomyRepositoryProvider.future);
  final notes = await ref.watch(noteRepositoryProvider.future);
  final citations = await ref.watch(citationRepositoryProvider.future);
  final bookmarks = await ref.watch(bookmarkRepositoryProvider.future);
  final history = await ref.watch(historyRepositoryProvider.future);
  final resources = await ref.watch(learningResourceRepositoryProvider.future);
  final metadata = await ref.watch(syncMetadataFactoryProvider.future);
  final clock = ref.watch(clockProvider);
  final uuid = UuidGenerator();

  return LibraryService(
    taxonomyRepository: taxonomy,
    noteRepository: notes,
    citationRepository: citations,
    bookmarkRepository: bookmarks,
    historyRepository: history,
    learningResourceRepository: resources,
    generateUuid: uuid.call,
    createSyncMetadata: metadata.call,
    markSyncModified: metadata.markModified,
    now: clock.now,
  );
});

final isarLocalSyncDataSourceProvider =
    FutureProvider<LocalSyncDataSource>((ref) async {
  final database = await WebDatabase.open();
  final metadata = await ref.watch(syncMetadataFactoryProvider.future);
  return SembastLocalSyncDataSource(
    database: database,
    metadataFactory: metadata,
  );
});

/// Native filesystem operations are intentionally unavailable in the browser.
/// Published resources are loaded through the web content delivery layer.
final learningResourceFileStorageProvider = Provider<dynamic>(
  (ref) => throw UnsupportedError(
    'Native learning-resource file storage is unavailable on the web.',
  ),
);
