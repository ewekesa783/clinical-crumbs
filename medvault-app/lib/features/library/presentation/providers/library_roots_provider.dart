import 'package:riverpod_annotation/riverpod_annotation.dart';

import '../../../../core/di/providers.dart';
import '../../domain/entities/taxonomy_node.dart';

part 'library_roots_provider.g.dart';

/// Loads the root nodes of the Library taxonomy.
///
/// Root nodes are represented by a null [TaxonomyNode.parentUuid].
@riverpod
Future<List<TaxonomyNode>> libraryRoots(LibraryRootsRef ref) async {
  final repository = await ref.watch(taxonomyRepositoryProvider.future);
  final nodes = (await repository.getAll())
      .where((node) => node.parentUuid == null)
      .toList();

  nodes.sort((a, b) => a.sortOrder.compareTo(b.sortOrder));
  return nodes;
}

/// Loads the complete taxonomy for library-wide filtering.
@riverpod
Future<List<TaxonomyNode>> libraryTaxonomyNodes(
  LibraryTaxonomyNodesRef ref,
) async {
  final repository = await ref.watch(taxonomyRepositoryProvider.future);
  final nodes = await repository.getAll();

  nodes.sort((a, b) {
    final depthComparison = a.depth.compareTo(b.depth);
    if (depthComparison != 0) return depthComparison;

    final pathComparison = a.path.compareTo(b.path);
    if (pathComparison != 0) return pathComparison;

    return a.sortOrder.compareTo(b.sortOrder);
  });

  return nodes;
}
