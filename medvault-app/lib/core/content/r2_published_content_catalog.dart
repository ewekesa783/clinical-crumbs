import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/library/domain/entities/learning_resource.dart';
import '../../features/library/domain/entities/taxonomy_node.dart';
import '../../core/sync/sync_metadata.dart';

class R2PublishedContentCatalog {
  R2PublishedContentCatalog({
    http.Client? client,
    this.baseUrl = 'https://pub-f80975d431f14276b16996ee0ed3ff7c.r2.dev/',
  }) : _client = client ?? http.Client();

  final http.Client _client;
  final String baseUrl;

  bool _loaded = false;
  List<TaxonomyNode> _taxonomyNodes = [];
  List<LearningResource> _learningResources = [];
  final Map<String, String> _archivePaths = {};

  List<TaxonomyNode> get taxonomyNodes => List.unmodifiable(_taxonomyNodes);

  List<LearningResource> get learningResources =>
      List.unmodifiable(_learningResources);

  static final DateTime _epoch = DateTime.utc(1970);

  static SyncMetadata _publishedSyncMetadata() => SyncMetadata(
        lastModifiedLocal: _epoch,
        isDirty: false,
        isDeleted: false,
        deviceId: 'published-content',
        syncRevision: 1,
      );

  Uri _uri(String path) => Uri.parse(baseUrl).resolve(path);

  Future<Map<String, dynamic>> _getJson(String path) async {
    final response = await _client.get(_uri(path));
    if (response.statusCode != 200) {
      throw StateError(
        'Unable to load published content ($path): HTTP ${response.statusCode}.',
      );
    }

    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is! Map<String, dynamic>) {
      throw FormatException('Expected a JSON object at $path.');
    }
    return decoded;
  }

  Future<List<dynamic>> _getJsonList(String path) async {
    final response = await _client.get(_uri(path));
    if (response.statusCode != 200) {
      throw StateError(
        'Unable to load published content ($path): HTTP ${response.statusCode}.',
      );
    }

    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is! List) {
      throw FormatException('Expected a JSON array at $path.');
    }
    return decoded;
  }

  Future<void> load() async {
    if (_loaded) return;

    // Fetch the release descriptor as the published catalogue entry point.
    await _getJson('release.json');

    final pack = await _getJson('curriculum-pack.json');
    final resourceMetadata = await _getJsonList('resources/metadata.json');

    final manifest = pack['manifest'];
    if (manifest is! Map<String, dynamic>) {
      throw const FormatException(
        'The published curriculum pack has no valid manifest.',
      );
    }

    final packUuid = manifest['packUuid']?.toString() ?? '';
    final packVersion = (manifest['version'] as num?)?.toInt() ?? 1;

    final rawNodes = pack['taxonomyNodes'];
    if (rawNodes is! List) {
      throw const FormatException(
        'The published curriculum pack has no taxonomy nodes.',
      );
    }

    final nodeData = <String, Map<String, dynamic>>{};
    for (final value in rawNodes) {
      if (value is! Map) continue;
      final item = Map<String, dynamic>.from(value);
      final uuid = item['uuid']?.toString() ?? '';
      if (uuid.isNotEmpty) nodeData[uuid] = item;
    }

    final builtNodes = <String, TaxonomyNode>{};
    TaxonomyNode buildNode(String uuid, [Set<String>? ancestors]) {
      final existing = builtNodes[uuid];
      if (existing != null) return existing;

      final item = nodeData[uuid];
      if (item == null) {
        throw FormatException('Missing taxonomy parent or node "$uuid".');
      }

      final chain = ancestors ?? <String>{};
      if (!chain.add(uuid)) {
        throw FormatException('Circular taxonomy parent reference at "$uuid".');
      }

      final parentUuid = item['parentUuid']?.toString();
      final parent = parentUuid == null || parentUuid.isEmpty
          ? null
          : buildNode(parentUuid, chain);

      final slug = item['slug']?.toString() ?? uuid;
      final title = item['title']?.toString() ?? slug;
      final typeName = item['nodeType']?.toString() ?? 'custom';
      final nodeType = NodeType.values.firstWhere(
        (value) => value.name == typeName,
        orElse: () => NodeType.custom,
      );

      final node = TaxonomyNode(
        uuid: uuid,
        parentUuid: parentUuid,
        path: parent == null ? slug : '${parent.path}/$slug',
        depth: parent == null ? 0 : parent.depth + 1,
        nodeType: nodeType,
        title: title,
        slug: slug,
        sortOrder: (item['sortOrder'] as num?)?.toInt() ?? 0,
        noteCount: 0,
        curriculumPackUuid: packUuid.isEmpty ? null : packUuid,
        curriculumPackVersion: packVersion,
        isUserCreated: false,
        createdAt: _epoch,
        updatedAt: _epoch,
        sync: _publishedSyncMetadata(),
      );

      builtNodes[uuid] = node;
      return node;
    }

    for (final uuid in nodeData.keys) {
      buildNode(uuid);
    }

    final resources = <LearningResource>[];
    final archivePaths = <String, String>{};

    for (final value in resourceMetadata) {
      if (value is! Map) continue;
      final item = Map<String, dynamic>.from(value);
      final uuid = item['uuid']?.toString() ?? '';
      final topicUuid = item['topicUuid']?.toString() ?? '';
      final archivePath = item['archivePath']?.toString() ?? '';

      if (uuid.isEmpty || topicUuid.isEmpty || archivePath.isEmpty) {
        continue;
      }

      final isHtml = item['format']?.toString() == 'htmlLesson';
      final relativePath = isHtml
          ? 'learning_resources/html_lessons/$uuid'
          : 'learning_resources/pdfs/$uuid.pdf';

      final importedAt =
          DateTime.tryParse(item['importedAt']?.toString() ?? '') ?? _epoch;

      resources.add(
        LearningResource(
          uuid: uuid,
          topicUuid: topicUuid,
          title: item['title']?.toString() ?? 'Untitled resource',
          originalFileName: item['originalFileName']?.toString() ?? '$uuid.pdf',
          relativeFilePath: relativePath,
          fileSizeBytes: (item['fileSizeBytes'] as num?)?.toInt() ?? 0,
          importedAt: importedAt,
          provenance: LearningResourceProvenance.published,
          syncMetadata: _publishedSyncMetadata(),
        ),
      );
      archivePaths[uuid] = archivePath;
    }

    _taxonomyNodes = builtNodes.values.toList()
      ..sort((a, b) {
        final pathOrder = a.path.compareTo(b.path);
        return pathOrder != 0 ? pathOrder : a.sortOrder.compareTo(b.sortOrder);
      });
    _learningResources = resources;
    _archivePaths
      ..clear()
      ..addAll(archivePaths);
    _loaded = true;
  }

  Future<List<int>> fetchResourceBytes(String resourceUuid) async {
    await load();

    final archivePath = _archivePaths[resourceUuid];
    if (archivePath == null) {
      throw StateError(
        'No published file is registered for resource "$resourceUuid".',
      );
    }

    final response = await _client.get(_uri(archivePath));
    if (response.statusCode != 200) {
      throw StateError(
        'Unable to download published resource: HTTP ${response.statusCode}.',
      );
    }
    return response.bodyBytes;
  }

  void dispose() => _client.close();
}

final r2PublishedContentCatalogProvider =
    FutureProvider<R2PublishedContentCatalog>((ref) async {
  final catalog = R2PublishedContentCatalog();
  ref.onDispose(catalog.dispose);
  await catalog.load();
  return catalog;
});
