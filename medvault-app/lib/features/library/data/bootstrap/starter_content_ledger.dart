import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../updates/content_version.dart';

/// Tracks bundled starter resources and intentional user deletions.
///
/// UUIDs are stable across app versions. User-imported resources must not be
/// recorded as starter-resource deletions.
class StarterContentLedger {
  StarterContentLedger(this._preferences);

  static const storageKey = 'clinical_crumbs_starter_content_ledger_v1';

  final SharedPreferences _preferences;

  Map<String, dynamic> _read() {
    final encoded = _preferences.getString(storageKey);
    if (encoded == null || encoded.isEmpty) {
      return <String, dynamic>{
        'knownResourceUuids': <String>[],
        'deletedResourceUuids': <String>[],
        'knownResourceIdentities': <String, String>{},
        'deletedResourceIdentities': <String>[],
        'installedContentVersion': null,
      };
    }

    try {
      final decoded = jsonDecode(encoded);
      if (decoded is! Map) throw const FormatException();

      final known = decoded['knownResourceUuids'];
      final deleted = decoded['deletedResourceUuids'];
      if (known is! List ||
          deleted is! List ||
          known.any((value) => value is! String) ||
          deleted.any((value) => value is! String)) {
        throw const FormatException();
      }

      return <String, dynamic>{
        'knownResourceUuids': known.cast<String>(),
        'deletedResourceUuids': deleted.cast<String>(),
        'knownResourceIdentities': decoded['knownResourceIdentities'] is Map
            ? Map<String, String>.from(
                decoded['knownResourceIdentities'] as Map)
            : <String, String>{},
        'deletedResourceIdentities': decoded['deletedResourceIdentities']
                is List
            ? List<String>.from(decoded['deletedResourceIdentities'] as List)
            : <String>[],
        'installedContentVersion':
            ContentVersion.tryParse(decoded['installedContentVersion']),
      };
    } on FormatException {
      // Do not silently discard an unreadable ledger. Treat it as empty;
      // the updater still avoids overwriting existing files and records.
      return <String, dynamic>{
        'knownResourceUuids': <String>[],
        'deletedResourceUuids': <String>[],
        'knownResourceIdentities': <String, String>{},
        'deletedResourceIdentities': <String>[],
        'installedContentVersion': null,
      };
    }
  }

  Set<String> get knownResourceUuids =>
      Set<String>.from(_read()['knownResourceUuids'] as List<String>);

  Set<String> get deletedResourceUuids =>
      Set<String>.from(_read()['deletedResourceUuids'] as List<String>);

  ContentVersion? get installedContentVersion =>
      _read()['installedContentVersion'] as ContentVersion?;

  /// Builds a stable identity from a lesson title and its topic UUID.
  static String resourceIdentity({
    required String title,
    required String topicUuid,
  }) {
    final normalizedTitle = title.trim().toLowerCase().replaceAll(
          RegExp(r'\s+'),
          ' ',
        );
    return jsonEncode(<String>[topicUuid, normalizedTitle]);
  }

  /// Builds a namespaced identity independent of a lesson's topic UUID.
  static String resourceTitleIdentity({required String title}) {
    final normalizedTitle = title.trim().toLowerCase().replaceAll(
          RegExp(r'\\s+'),
          ' ',
        );
    return jsonEncode(<String>['__title__', normalizedTitle]);
  }

  Map<String, String> get knownResourceIdentities => Map<String, String>.from(
        _read()['knownResourceIdentities'] as Map<String, String>,
      );

  Set<String> get deletedResourceIdentities => Set<String>.from(
        _read()['deletedResourceIdentities'] as List<String>,
      );

  Future<void> recordInstalledContentVersion(ContentVersion version) async {
    final data = _read();
    await _write(
      knownResourceUuids:
          Set<String>.from(data['knownResourceUuids'] as List<String>),
      deletedResourceUuids:
          Set<String>.from(data['deletedResourceUuids'] as List<String>),
      knownResourceIdentities:
          Map<String, String>.from(data['knownResourceIdentities'] as Map),
      deletedResourceIdentities:
          Set<String>.from(data['deletedResourceIdentities'] as List<String>),
      installedContentVersion: version,
    );
  }

  Future<void> registerBundledResources(Iterable<String> uuids) async {
    final data = _read();
    final known = Set<String>.from(data['knownResourceUuids'] as List<String>)
      ..addAll(uuids);

    await _write(
      knownResourceUuids: known,
      deletedResourceUuids:
          Set<String>.from(data['deletedResourceUuids'] as List<String>),
      knownResourceIdentities:
          Map<String, String>.from(data['knownResourceIdentities'] as Map),
      deletedResourceIdentities:
          Set<String>.from(data['deletedResourceIdentities'] as List<String>),
      installedContentVersion: data['installedContentVersion'] as ContentVersion?,
    );
  }

  Future<void> registerBundledResourceIdentities(
    Map<String, String> identitiesByUuid,
  ) async {
    final data = _read();
    final knownUuids =
        Set<String>.from(data['knownResourceUuids'] as List<String>)
          ..addAll(identitiesByUuid.keys);
    final knownIdentities =
        Map<String, String>.from(data['knownResourceIdentities'] as Map)
          ..addAll(identitiesByUuid);

    await _write(
      knownResourceUuids: knownUuids,
      deletedResourceUuids:
          Set<String>.from(data['deletedResourceUuids'] as List<String>),
      knownResourceIdentities: knownIdentities,
      deletedResourceIdentities:
          Set<String>.from(data['deletedResourceIdentities'] as List<String>),
      installedContentVersion: data['installedContentVersion'] as ContentVersion?,
    );
  }

  Future<bool> recordDeletionIfStarter(
    String uuid, {
    String? title,
    String? topicUuid,
  }) async {
    final data = _read();
    final known = Set<String>.from(data['knownResourceUuids'] as List<String>);
    if (!known.contains(uuid)) return false;

    final deleted =
        Set<String>.from(data['deletedResourceUuids'] as List<String>)
          ..add(uuid);
    final knownIdentities =
        Map<String, String>.from(data['knownResourceIdentities'] as Map);
    final deletedIdentities =
        Set<String>.from(data['deletedResourceIdentities'] as List<String>);

    final identity = knownIdentities[uuid] ??
        (title != null && topicUuid != null
            ? resourceIdentity(title: title, topicUuid: topicUuid)
            : null);
    if (identity != null) {
      knownIdentities[uuid] = identity;
      deletedIdentities.add(identity);
    }

    String? deletionTitle = title;
    if ((deletionTitle == null || deletionTitle.trim().isEmpty) &&
        identity != null) {
      try {
        final decodedIdentity = jsonDecode(identity);
        if (decodedIdentity is List &&
            decodedIdentity.length == 2 &&
            decodedIdentity[1] is String) {
          deletionTitle = decodedIdentity[1] as String;
        }
      } on FormatException {
        // Keep the existing UUID/topic deletion record if this is legacy data.
      }
    }
    if (deletionTitle != null && deletionTitle.trim().isNotEmpty) {
      deletedIdentities.add(
        resourceTitleIdentity(title: deletionTitle),
      );
    }

    await _write(
      knownResourceUuids: known,
      deletedResourceUuids: deleted,
      knownResourceIdentities: knownIdentities,
      deletedResourceIdentities: deletedIdentities,
      installedContentVersion: data['installedContentVersion'] as ContentVersion?,
    );
    return true;
  }

  /// Retires old starter UUIDs after a resource is replaced under a new UUID.
  ///
  /// This is an identity migration, not a user deletion. Do not add these
  /// UUIDs or their identities to either deletion set.
  Future<void> retireReplacedBundledResources(
    Iterable<String> uuids,
  ) async {
    final data = _read();
    final retired = uuids.toSet();
    if (retired.isEmpty) return;

    final knownUuids =
        Set<String>.from(data['knownResourceUuids'] as List<String>)
          ..removeAll(retired);
    final knownIdentities =
        Map<String, String>.from(data['knownResourceIdentities'] as Map)
          ..removeWhere((uuid, _) => retired.contains(uuid));

    await _write(
      knownResourceUuids: knownUuids,
      deletedResourceUuids:
          Set<String>.from(data['deletedResourceUuids'] as List<String>),
      knownResourceIdentities: knownIdentities,
      deletedResourceIdentities:
          Set<String>.from(data['deletedResourceIdentities'] as List<String>),
      installedContentVersion:
          data['installedContentVersion'] as ContentVersion?,
    );
  }

  Future<void> _write({
    required Set<String> knownResourceUuids,
    required Set<String> deletedResourceUuids,
    required Map<String, String> knownResourceIdentities,
    required Set<String> deletedResourceIdentities,
    ContentVersion? installedContentVersion,
  }) async {
    await _preferences.setString(
      storageKey,
      jsonEncode(<String, dynamic>{
        'knownResourceUuids': knownResourceUuids.toList()..sort(),
        'deletedResourceUuids': deletedResourceUuids.toList()..sort(),
        'knownResourceIdentities': knownResourceIdentities,
        'deletedResourceIdentities': deletedResourceIdentities.toList()..sort(),
        if (installedContentVersion != null)
          'installedContentVersion': installedContentVersion.toStorageString(),
      }),
    );
  }
}
