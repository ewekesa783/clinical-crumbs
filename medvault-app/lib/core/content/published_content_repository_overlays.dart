import '../../features/library/domain/entities/learning_resource.dart';
import '../../features/library/domain/entities/taxonomy_node.dart';
import '../../features/library/domain/repositories/learning_resource_repository.dart';
import '../../features/library/domain/repositories/taxonomy_repository.dart';
import 'r2_published_content_catalog.dart';

class PublishedOverlayTaxonomyRepository implements TaxonomyRepository {
  const PublishedOverlayTaxonomyRepository({
    required this.local,
    required this.catalog,
  });

  final TaxonomyRepository local;
  final R2PublishedContentCatalog catalog;

  @override
  Future<void> save(TaxonomyNode node) async {
    if (catalog.taxonomyNodes.any((item) => item.uuid == node.uuid)) {
      throw StateError('Published taxonomy records are read-only.');
    }
    await local.save(node);
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    if (catalog.taxonomyNodes.any((item) => item.uuid == uuid)) {
      throw StateError('Published taxonomy records cannot be deleted.');
    }
    await local.deleteByUuid(uuid);
  }

  @override
  Future<TaxonomyNode?> getByUuid(String uuid) async {
    final localNode = await local.getByUuid(uuid);
    if (localNode != null) return localNode;

    for (final node in catalog.taxonomyNodes) {
      if (node.uuid == uuid) return node;
    }
    return null;
  }

  @override
  Future<List<TaxonomyNode>> getChildren(String parentUuid) async {
    final localNodes = await local.getChildren(parentUuid);
    final merged = <String, TaxonomyNode>{
      for (final node in catalog.taxonomyNodes)
        if (node.parentUuid == parentUuid) node.uuid: node,
      for (final node in localNodes) node.uuid: node,
    };
    return merged.values.toList()
      ..sort((a, b) {
        final order = a.sortOrder.compareTo(b.sortOrder);
        return order != 0 ? order : a.title.compareTo(b.title);
      });
  }

  @override
  Future<List<TaxonomyNode>> getAll() async {
    final localNodes = await local.getAll();
    final merged = <String, TaxonomyNode>{
      for (final node in catalog.taxonomyNodes) node.uuid: node,
      for (final node in localNodes) node.uuid: node,
    };
    return merged.values.toList()..sort((a, b) => a.path.compareTo(b.path));
  }
}

class PublishedOverlayLearningResourceRepository
    implements LearningResourceRepository {
  const PublishedOverlayLearningResourceRepository({
    required this.local,
    required this.catalog,
  });

  final LearningResourceRepository local;
  final R2PublishedContentCatalog catalog;

  @override
  Future<void> save(LearningResource resource) async {
    if (catalog.learningResources.any((item) => item.uuid == resource.uuid)) {
      throw StateError('Published learning resources are read-only.');
    }
    await local.save(resource);
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    if (catalog.learningResources.any((item) => item.uuid == uuid)) {
      throw StateError('Published learning resources cannot be deleted.');
    }
    await local.deleteByUuid(uuid);
  }

  @override
  Future<LearningResource?> getByUuid(String uuid) async {
    final localResource = await local.getByUuid(uuid);
    if (localResource != null) return localResource;

    for (final resource in catalog.learningResources) {
      if (resource.uuid == uuid) return resource;
    }
    return null;
  }

  @override
  Future<List<LearningResource>> getByTopicUuid(String topicUuid) async {
    final localResources = await local.getByTopicUuid(topicUuid);
    final merged = <String, LearningResource>{
      for (final resource in catalog.learningResources)
        if (resource.topicUuid == topicUuid) resource.uuid: resource,
      for (final resource in localResources) resource.uuid: resource,
    };
    return merged.values.toList()..sort((a, b) => a.title.compareTo(b.title));
  }

  @override
  Future<List<LearningResource>> getAll() async {
    final localResources = await local.getAll();
    final merged = <String, LearningResource>{
      for (final resource in catalog.learningResources) resource.uuid: resource,
      for (final resource in localResources) resource.uuid: resource,
    };
    return merged.values.toList()..sort((a, b) => a.title.compareTo(b.title));
  }
}
