import '../../features/library/domain/entities/bookmark.dart';
import '../../features/library/domain/entities/citation.dart';
import '../../features/library/domain/entities/history.dart';
import '../../features/library/domain/entities/note.dart';
import '../../features/library/domain/entities/taxonomy_node.dart';
import 'sync_metadata.dart';

/// Converts personal domain entities to portable JSON payloads.
///
/// Local persistence and synchronization metadata are deliberately excluded.
/// The remote record envelope stores synchronization state separately.
class SyncPayloadCodec {
  const SyncPayloadCodec._();

  static const int schemaVersion = 1;

  static Map<String, dynamic> encodeNote(Note note) => {
        'schemaVersion': schemaVersion,
        'uuid': note.uuid,
        'topicUuid': note.topicUuid,
        'mode': note.mode.name,
        'title': note.title,
        'bodyMarkdown': note.bodyMarkdown,
        'plainTextExtract': note.plainTextExtract,
        'tags': List<String>.of(note.tags),
        'citationOrder': List<String>.of(note.citationOrder),
        'isPinned': note.isPinned,
        'createdAt': note.createdAt.toUtc().toIso8601String(),
        'updatedAt': note.updatedAt.toUtc().toIso8601String(),
      };

  static Note decodeNote(
    Map<String, dynamic> json, {
    required SyncMetadata sync,
  }) {
    _validateSchemaVersion(json);
    return Note(
      uuid: _string(json, 'uuid'),
      topicUuid: _string(json, 'topicUuid'),
      mode: _enumValue(Mode.values, json, 'mode'),
      title: _string(json, 'title'),
      bodyMarkdown: _string(json, 'bodyMarkdown'),
      plainTextExtract: _nullableString(json, 'plainTextExtract'),
      tags: _stringList(json, 'tags'),
      citationOrder: _stringList(json, 'citationOrder'),
      isPinned: _boolean(json, 'isPinned'),
      createdAt: _dateTime(json, 'createdAt'),
      updatedAt: _dateTime(json, 'updatedAt'),
      sync: sync,
    );
  }

  static Map<String, dynamic> encodeCitation(Citation citation) => {
        'schemaVersion': schemaVersion,
        'uuid': citation.uuid,
        'sourceType': citation.sourceType.name,
        'title': citation.title,
        'authors': citation.authors,
        'publicationYear': citation.publicationYear,
        'pageReference': citation.pageReference,
        'url': citation.url,
        'createdAt': citation.createdAt.toUtc().toIso8601String(),
        'updatedAt': citation.updatedAt.toUtc().toIso8601String(),
      };

  static Citation decodeCitation(
    Map<String, dynamic> json, {
    required SyncMetadata sync,
  }) {
    _validateSchemaVersion(json);
    return Citation(
      uuid: _string(json, 'uuid'),
      sourceType: _enumValue(SourceType.values, json, 'sourceType'),
      title: _string(json, 'title'),
      authors: _nullableString(json, 'authors'),
      publicationYear: _nullableInteger(json, 'publicationYear'),
      pageReference: _nullableString(json, 'pageReference'),
      url: _nullableString(json, 'url'),
      createdAt: _dateTime(json, 'createdAt'),
      updatedAt: _dateTime(json, 'updatedAt'),
      sync: sync,
    );
  }

  static Map<String, dynamic> encodeBookmark(Bookmark bookmark) => {
        'schemaVersion': schemaVersion,
        'uuid': bookmark.uuid,
        'noteUuid': bookmark.noteUuid,
        'label': bookmark.label,
        'createdAt': bookmark.createdAt.toUtc().toIso8601String(),
      };

  static Bookmark decodeBookmark(
    Map<String, dynamic> json, {
    required SyncMetadata sync,
  }) {
    _validateSchemaVersion(json);
    return Bookmark(
      uuid: _string(json, 'uuid'),
      noteUuid: _string(json, 'noteUuid'),
      label: _nullableString(json, 'label'),
      createdAt: _dateTime(json, 'createdAt'),
      sync: sync,
    );
  }

  static Map<String, dynamic> encodeHistory(History history) => {
        'schemaVersion': schemaVersion,
        'uuid': history.uuid,
        'noteUuid': history.noteUuid,
        'viewedAt': history.viewedAt.toUtc().toIso8601String(),
      };

  static History decodeHistory(
    Map<String, dynamic> json, {
    required SyncMetadata sync,
  }) {
    _validateSchemaVersion(json);
    return History(
      uuid: _string(json, 'uuid'),
      noteUuid: _string(json, 'noteUuid'),
      viewedAt: _dateTime(json, 'viewedAt'),
      sync: sync,
    );
  }

  static Map<String, dynamic> encodeTaxonomyNode(TaxonomyNode node) => {
        'schemaVersion': schemaVersion,
        'uuid': node.uuid,
        'parentUuid': node.parentUuid,
        'path': node.path,
        'depth': node.depth,
        'nodeType': node.nodeType.name,
        'title': node.title,
        'slug': node.slug,
        'shortDescription': node.shortDescription,
        'iconKey': node.iconKey,
        'sortOrder': node.sortOrder,
        'curriculumPackUuid': node.curriculumPackUuid,
        'curriculumPackVersion': node.curriculumPackVersion,
        'isUserCreated': node.isUserCreated,
        'createdAt': node.createdAt.toUtc().toIso8601String(),
        'updatedAt': node.updatedAt.toUtc().toIso8601String(),
      };

  static TaxonomyNode decodeTaxonomyNode(
    Map<String, dynamic> json, {
    required SyncMetadata sync,
  }) {
    _validateSchemaVersion(json);
    return TaxonomyNode(
      uuid: _string(json, 'uuid'),
      parentUuid: _nullableString(json, 'parentUuid'),
      path: _string(json, 'path'),
      depth: _integer(json, 'depth'),
      nodeType: _enumValue(NodeType.values, json, 'nodeType'),
      title: _string(json, 'title'),
      slug: _string(json, 'slug'),
      shortDescription: _nullableString(json, 'shortDescription'),
      iconKey: _nullableString(json, 'iconKey'),
      sortOrder: _integer(json, 'sortOrder'),
      // Derived from the notes stored on this device; never synced.
      noteCount: 0,
      curriculumPackUuid: _nullableString(json, 'curriculumPackUuid'),
      curriculumPackVersion: _nullableInteger(json, 'curriculumPackVersion'),
      isUserCreated: _boolean(json, 'isUserCreated'),
      createdAt: _dateTime(json, 'createdAt'),
      updatedAt: _dateTime(json, 'updatedAt'),
      sync: sync,
    );
  }

  static void _validateSchemaVersion(Map<String, dynamic> json) {
    final version = json['schemaVersion'];
    if (version != schemaVersion) {
      throw FormatException(
        'Unsupported sync payload schema version: $version',
      );
    }
  }

  static String _string(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value is String) return value;
    throw FormatException('Expected "$key" to be a string.');
  }

  static String? _nullableString(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value == null || value is String) return value as String?;
    throw FormatException('Expected "$key" to be a string or null.');
  }

  static int _integer(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value is int) return value;
    throw FormatException('Expected "$key" to be an integer.');
  }

  static int? _nullableInteger(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value == null || value is int) return value as int?;
    throw FormatException('Expected "$key" to be an integer or null.');
  }

  static bool _boolean(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value is bool) return value;
    throw FormatException('Expected "$key" to be a boolean.');
  }

  static DateTime _dateTime(Map<String, dynamic> json, String key) {
    final value = _string(json, key);
    try {
      return DateTime.parse(value);
    } on FormatException {
      throw FormatException('Invalid date-time in "$key".');
    }
  }

  static List<String> _stringList(Map<String, dynamic> json, String key) {
    final value = json[key];
    if (value is! List || value.any((item) => item is! String)) {
      throw FormatException('Expected "$key" to be a list of strings.');
    }
    return value.cast<String>().toList();
  }

  static T _enumValue<T extends Enum>(
    List<T> values,
    Map<String, dynamic> json,
    String key,
  ) {
    final name = _string(json, key);
    for (final value in values) {
      if (value.name == name) return value;
    }
    throw FormatException('Unknown "$key" value: $name');
  }
}
