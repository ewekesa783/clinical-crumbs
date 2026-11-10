import 'dart:convert';
import 'dart:io';
import 'dart:developer' as developer;

import 'package:crypto/crypto.dart';

import 'starter_content_ledger.dart';
import '../updates/content_version.dart';

import 'package:archive/archive.dart';
import 'package:flutter/services.dart';
import 'package:isar/isar.dart';
import 'package:medvault_shared/medvault_shared.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../../core/storage/learning_resource_file_storage.dart';
import '../../../question_bank/data/models/question_bank_folder_model.dart';
import '../../../question_bank/data/models/question_bank_session_model.dart';
import '../../../question_bank/data/storage/question_bank_file_storage.dart';
import '../topic_packages/prototype_html_lesson_archive_reader.dart';
import '../../../../core/sync/sync_metadata.dart';
import '../models/bookmark_model.dart';
import '../models/citation_model.dart';
import '../models/history_model.dart';
import '../models/learning_resource_model.dart';
import '../models/note_model.dart';
import '../models/taxonomy_node_model.dart';
import '../models/taxonomy_node_mapper.dart';
import '../../domain/entities/taxonomy_node.dart';
import '../../domain/entities/learning_resource.dart';

/// Safely restores the bundled starter PDFs into a clean/default-only library.
///
/// Taxonomy is validated but never inserted or modified by this class.
class StarterLibraryInitializer {
  StarterLibraryInitializer({
    required Isar isar,
    required LearningResourceFileStorage fileStorage,
    QuestionBankFileStorage? questionBankFileStorage,
    required SharedPreferences preferences,
    required SyncMetadata Function() createSyncMetadata,
    required DateTime Function() now,
    Future<Uint8List> Function()? assetLoader,
  })  : _isar = isar,
        _fileStorage = fileStorage,
        _questionBankFileStorage =
            questionBankFileStorage ?? QuestionBankFileStorage(),
        _preferences = preferences,
        _createSyncMetadata = createSyncMetadata,
        _now = now,
        _assetLoader = assetLoader ?? _loadAsset;

  static const assetPath = 'assets/bootstrap/medvault-starter-library.zip';
  static const completionKey = 'medvault_starter_library_bootstrap_v1_complete';

  final Isar _isar;
  final LearningResourceFileStorage _fileStorage;
  final QuestionBankFileStorage _questionBankFileStorage;
  final SharedPreferences _preferences;
  final SyncMetadata Function() _createSyncMetadata;
  final DateTime Function() _now;
  final Future<Uint8List> Function() _assetLoader;

  String? lastFailureReason;

  static Future<Uint8List> _loadAsset() async {
    final data = await rootBundle.load(assetPath);
    return data.buffer.asUint8List(
      data.offsetInBytes,
      data.lengthInBytes,
    );
  }

  /// Returns true only when the starter resources were restored successfully.
  ///
  /// A populated or incompatible library is left untouched and returns false.
  Future<bool> initializeIfEligible() async {
    if (_preferences.getBool(completionKey) == true) {
      return false;
    }

    if (!await _isEmptyOfUserContent()) {
      return false;
    }

    final existingTaxonomy = await _isar.taxonomyNodeModels.where().findAll();

    final Uint8List zipBytes;
    try {
      zipBytes = await _assetLoader();
    } catch (_) {
      return false;
    }

    final _ValidatedBackup backup;
    try {
      backup = _validateArchive(zipBytes);
    } catch (_) {
      return false;
    }

    if (!_taxonomyIsCompatible(existingTaxonomy, backup.nodes)) {
      return false;
    }

    final missingTaxonomyModels = _buildMissingTaxonomyModels(
      existingTaxonomy,
      backup.nodes,
      backup.packUuid,
      backup.packVersion,
    );

    final taxonomyUuids = backup.nodes.map((node) => node.uuid).toSet();

    if (backup.resources.any(
      (resource) => !taxonomyUuids.contains(resource.topicUuid),
    )) {
      return false;
    }

    // Check every destination before writing any file.
    for (final resource in backup.resources) {
      if (resource.isHtmlLesson) continue;

      try {
        final file = await _fileStorage.resolvePdf(
          'learning_resources/pdfs/${resource.uuid}.pdf',
        );
        if (await file.exists()) return false;
      } on Exception {
        // A missing PDF is expected. resolvePdf throws when it is absent.
      }
    }

    // Check Question Bank destinations before writing any starter files.
    // Existing packages are never overwritten.
    for (final session in backup.questionBankSessions) {
      try {
        final file = await _questionBankFileStorage.resolveSessionPackage(
          session.relativeFilePath,
        );
        if (await file.exists()) return false;
      } on FileSystemException {
        // A missing package is expected for a clean initial installation.
      }
    }

    // Restore only after all archive, metadata, taxonomy and eligibility
    // checks have passed. Never overwrite a destination file.
    final createdFiles = <({String path, bool isHtmlLesson})>[];
    final createdQuestionBankFiles = <String>[];
    try {
      for (final resource in backup.resources) {
        final relativePath = resource.isHtmlLesson
            ? await _fileStorage.importHtmlLessonPackageBytes(resource.bytes)
            : await _fileStorage.restorePdf(
                uuid: resource.uuid,
                bytes: resource.bytes,
              );
        createdFiles.add((
          path: relativePath,
          isHtmlLesson: resource.isHtmlLesson,
        ));
        resource.model.relativeFilePath = relativePath;
      }

      for (final session in backup.questionBankSessions) {
        final bytes = backup.questionBankSessionBytesByUuid[session.uuid];
        if (bytes == null) {
          throw StateError(
            'Validated Question Bank package bytes are missing for ${session.uuid}.',
          );
        }

        final relativePath =
            await _questionBankFileStorage.restoreSessionPackage(
          uuid: session.uuid,
          bytes: bytes,
        );
        createdQuestionBankFiles.add(relativePath);
        session.relativeFilePath = relativePath;
      }

      await _isar.writeTxn(() async {
        if (missingTaxonomyModels.isNotEmpty) {
          await _isar.taxonomyNodeModels.putAll(missingTaxonomyModels);
        }
        await _isar.learningResourceModels.putAll(
          backup.resources.map((resource) => resource.model).toList(),
        );
        if (backup.questionBankFolders.isNotEmpty) {
          await _isar.questionBankFolderModels.putAll(
            backup.questionBankFolders,
          );
        }
        if (backup.questionBankSessions.isNotEmpty) {
          await _isar.questionBankSessionModels.putAll(
            backup.questionBankSessions,
          );
        }
      });
    } catch (_) {
      for (final relativePath in createdQuestionBankFiles.reversed) {
        try {
          await _questionBankFileStorage.deleteSessionPackage(relativePath);
        } catch (_) {
          // Preserve the original failure; never delete files we didn't create.
        }
      }
      for (final created in createdFiles.reversed) {
        try {
          if (created.isHtmlLesson) {
            await _fileStorage.deleteHtmlLessonPackage(created.path);
          } else {
            await _fileStorage.deletePdf(created.path);
          }
        } catch (_) {
          // Preserve the original failure; never delete files we didn't create.
        }
      }
      return false;
    }

    // Record starter UUIDs so intentional deletions can be preserved across
    // subsequent content releases.
    try {
      await StarterContentLedger(_preferences).registerBundledResources(
        backup.resources.map((resource) => resource.uuid),
      );
      await StarterContentLedger(_preferences)
          .registerBundledResourceIdentities(
        Map<String, String>.fromEntries(
          backup.resources.map(
            (resource) => MapEntry(
              resource.uuid,
              StarterContentLedger.resourceIdentity(
                title: resource.model.title,
                topicUuid: resource.topicUuid,
              ),
            ),
          ),
        ),
      );
    } catch (_) {
      // Do not undo a completed installation if the ledger write fails.
    }

    // The records themselves also prevent a retry if writing this preference
    // fails. Never roll back a completed database transaction for this marker.
    if (backup.contentVersion != null) {
      try {
        await StarterContentLedger(_preferences)
            .recordInstalledContentVersion(backup.contentVersion!);
      } catch (_) {
        // Installed records remain authoritative if the version marker fails.
      }
    }

    try {
      await _preferences.setBool(completionKey, true);
    } catch (_) {
      // A later launch will see the restored resources and safely skip.
    }

    return true;
  }

  /// Adds newly bundled content to an existing library without overwriting
  /// existing resources or restoring resources recorded as intentionally
  /// deleted.
  Future<bool> updateBundledContent() async {
    final Uint8List zipBytes;
    try {
      zipBytes = await _assetLoader();
    } catch (_) {
      return false;
    }

    return updateContentFromArchive(zipBytes);
  }

  /// Validates and safely installs a versioned content archive.
  ///
  /// This shares the same installation path as bundled updates and is intended
  /// for explicit, user-initiated remote updates.
  Future<bool> updateContentFromArchive(
    Uint8List zipBytes, {
    Map<String, dynamic>? expectedManifest,
  }) async {
    lastFailureReason = null;
    final _ValidatedBackup backup;
    try {
      backup = _validateArchive(zipBytes);
    } catch (error, stackTrace) {
      lastFailureReason = 'The downloaded archive is invalid: $error';
      developer.log('Rejected: archive validation failed: $error',
          name: 'ContentUpdate', error: error, stackTrace: stackTrace);
      return false;
    }

    if (expectedManifest != null) {
      final actualManifest = backup.contentManifest;
      if (actualManifest == null ||
          jsonEncode(_canonicalizeJson(actualManifest)) !=
              jsonEncode(_canonicalizeJson(expectedManifest))) {
        lastFailureReason =
            'The archive contents do not match the published release manifest.';
        developer.log(
            'Rejected: archive manifest differs from published manifest',
            name: 'ContentUpdate');
        return false;
      }
    }

    final ledger = StarterContentLedger(_preferences);
    // Snapshot ownership before inspecting the incoming release. Incoming
    // UUIDs must not become trusted until the update has been accepted.
    final knownResourceUuids = ledger.knownResourceUuids;
    final deletedUuids = ledger.deletedResourceUuids;
    final deletedResourceIdentities = ledger.deletedResourceIdentities;
    final installedContentVersion = ledger.installedContentVersion;
    if (backup.contentVersion != null &&
        installedContentVersion != null &&
        backup.contentVersion! <= installedContentVersion) {
      lastFailureReason =
          'The downloaded release is not newer than the installed content.';
      developer.log(
          'Rejected: archive content version is not newer than installed version',
          name: 'ContentUpdate');
      return false;
    }

    final existingTaxonomy = await _isar.taxonomyNodeModels.where().findAll();
    if (!_taxonomyIsCompatibleForUpdate(existingTaxonomy, backup.nodes)) {
      lastFailureReason =
          'The release taxonomy conflicts with existing library data.';
      developer.log('Rejected: incoming taxonomy is incompatible',
          name: 'ContentUpdate');
      return false;
    }

    final missingTaxonomyModels = _buildMissingTaxonomyModels(
      existingTaxonomy,
      backup.nodes,
      backup.packUuid,
      backup.packVersion,
    );

    final availableTopicUuids = {
      ...existingTaxonomy.map((node) => node.uuid),
      ...backup.nodes.map((node) => node.uuid),
    };
    if (backup.resources.any(
      (resource) => !availableTopicUuids.contains(resource.topicUuid),
    )) {
      lastFailureReason =
          'A resource in this release refers to a topic that is missing from the release and your library.';
      developer.log(
          'Rejected: an incoming resource references a missing topic UUID',
          name: 'ContentUpdate');
      return false;
    }

    final existingResources =
        await _isar.learningResourceModels.where().findAll();
    final existingResourcesByUuid = {
      for (final resource in existingResources) resource.uuid: resource,
    };

    final toReplace =
        <({_ValidatedResource incoming, LearningResourceModel existing})>[];
    final candidates = <_ValidatedResource>[];
    final matchedExistingUuids = <String>{};

    for (final resource in backup.resources) {
      final identity = StarterContentLedger.resourceIdentity(
        title: resource.model.title,
        topicUuid: resource.topicUuid,
      );
      final titleIdentity = StarterContentLedger.resourceTitleIdentity(
        title: resource.model.title,
      );

      if (deletedUuids.contains(resource.uuid) ||
          deletedResourceIdentities.contains(identity) ||
          deletedResourceIdentities.contains(titleIdentity)) {
        continue;
      }

      final existingWithSameUuid = existingResourcesByUuid[resource.uuid];
      if (existingWithSameUuid != null) {
        if (knownResourceUuids.contains(resource.uuid)) {
          toReplace.add((
            incoming: resource,
            existing: existingWithSameUuid,
          ));
          matchedExistingUuids.add(existingWithSameUuid.uuid);
        }
        // Never claim an existing local resource by UUID alone.
        continue;
      }

      final normalizedTitle = resource.model.title.trim().toLowerCase();
      LearningResourceModel? titleMatch;

      for (final existing in existingResources) {
        if (matchedExistingUuids.contains(existing.uuid)) continue;

        if (existing.title.trim().toLowerCase() == normalizedTitle) {
          titleMatch = existing;
          break;
        }
      }

      if (titleMatch != null) {
        toReplace.add((incoming: resource, existing: titleMatch));
        matchedExistingUuids.add(titleMatch.uuid);
      } else {
        candidates.add(resource);
      }
    }

    // Never overwrite an orphaned PDF whose database record is missing.
    final toInstall = <_ValidatedResource>[];
    for (final resource in candidates) {
      if (!resource.isHtmlLesson) {
        final relativePath = 'learning_resources/pdfs/${resource.uuid}.pdf';
        try {
          final file = await _fileStorage.resolvePdf(relativePath);
          if (await file.exists()) continue;
        } on Exception {
          // No managed destination exists, so installation can proceed.
        }
      }
      toInstall.add(resource);
    }

    // Reconcile Question Bank content without removing local papers.
    // Local UUIDs remain the durable identities used by saved progress.
    final existingQuestionBankFolders =
        await _isar.questionBankFolderModels.where().findAll();
    final existingQuestionBankSessions =
        await _isar.questionBankSessionModels.where().findAll();

    final existingFoldersByUuid = {
      for (final folder in existingQuestionBankFolders) folder.uuid: folder,
    };
    final existingSessionsByUuid = {
      for (final session in existingQuestionBankSessions) session.uuid: session,
    };

    final matchedExistingSessionUuids = <String>{};
    final matchedQuestionBankSessions = <({
      QuestionBankSessionModel incoming,
      QuestionBankSessionModel existing
    })>[];
    final newQuestionBankSessions = <QuestionBankSessionModel>[];

    for (final incoming in backup.questionBankSessions) {
      QuestionBankSessionModel? existing =
          existingSessionsByUuid[incoming.uuid];

      if (existing == null) {
        final titleKey = _normalizeQuestionBankIdentity(incoming.title);
        final candidates = existingQuestionBankSessions
            .where(
              (session) =>
                  _normalizeQuestionBankIdentity(session.title) == titleKey,
            )
            .toList();

        if (candidates.length > 1) {
          lastFailureReason =
              'A Question Bank paper title matches multiple installed papers. No changes were made.';
          return false;
        }

        if (candidates.length == 1) {
          existing = candidates.single;
        }
      }

      if (existing == null) {
        newQuestionBankSessions.add(incoming);
        continue;
      }

      if (!matchedExistingSessionUuids.add(existing.uuid)) {
        lastFailureReason =
            'Multiple incoming Question Bank papers match the same installed paper. No changes were made.';
        return false;
      }

      matchedQuestionBankSessions.add((
        incoming: incoming,
        existing: existing,
      ));
    }

    final incomingFoldersByUuid = {
      for (final folder in backup.questionBankFolders) folder.uuid: folder,
    };
    final incomingFolderToLocalUuid = <String, String>{};
    final claimedExistingFolderUuids = <String>{};
    final resolvingFolderUuids = <String>{};
    final newQuestionBankFolders = <QuestionBankFolderModel>[];
    final updatedQuestionBankFolders = <QuestionBankFolderModel>[];

    QuestionBankFolderModel? resolveIncomingFolder(String incomingUuid) {
      final alreadyMapped = incomingFolderToLocalUuid[incomingUuid];
      if (alreadyMapped != null) {
        return existingFoldersByUuid[alreadyMapped] ??
            newQuestionBankFolders.firstWhere(
              (folder) => folder.uuid == alreadyMapped,
            );
      }

      if (!resolvingFolderUuids.add(incomingUuid)) {
        throw StateError(
            'A cycle was found while reconciling Question Bank folders.');
      }

      final incoming = incomingFoldersByUuid[incomingUuid];
      if (incoming == null) {
        throw StateError('An incoming Question Bank folder is missing.');
      }

      final mappedParentUuid = incoming.parentUuid == null
          ? null
          : resolveIncomingFolder(incoming.parentUuid!)!.uuid;

      QuestionBankFolderModel? existing = existingFoldersByUuid[incoming.uuid];

      if (existing == null) {
        final sameName = existingQuestionBankFolders
            .where(
              (folder) =>
                  folder.parentUuid == mappedParentUuid &&
                  _normalizeQuestionBankIdentity(folder.name) ==
                      _normalizeQuestionBankIdentity(incoming.name),
            )
            .toList();

        if (sameName.length > 1) {
          throw StateError(
            'The Question Bank folder "${incoming.name}" matches multiple installed folders under the same parent.',
          );
        }

        if (sameName.length == 1) {
          existing = sameName.single;
        }
      }

      // A renamed folder with a changed UUID can still be identified using
      // matched papers anywhere in its incoming descendant hierarchy.
      if (existing == null) {
        final evidencedFolderUuids = <String>{};

        for (final match in matchedQuestionBankSessions) {
          var incomingAncestorUuid = match.incoming.folderUuid;
          final visitedIncomingUuids = <String>{};

          while (visitedIncomingUuids.add(incomingAncestorUuid)) {
            if (incomingAncestorUuid == incomingUuid) {
              break;
            }

            final ancestor = incomingFoldersByUuid[incomingAncestorUuid];
            if (ancestor?.parentUuid == null) {
              incomingAncestorUuid = '';
              break;
            }

            incomingAncestorUuid = ancestor!.parentUuid!;
          }

          if (incomingAncestorUuid != incomingUuid) {
            continue;
          }

          var existingAncestorUuid = match.existing.folderUuid;
          final visitedExistingUuids = <String>{};

          while (visitedExistingUuids.add(existingAncestorUuid)) {
            final candidate = existingFoldersByUuid[existingAncestorUuid];

            if (candidate == null) {
              break;
            }

            if (candidate.parentUuid == mappedParentUuid) {
              evidencedFolderUuids.add(candidate.uuid);
              break;
            }

            if (candidate.parentUuid == null) {
              break;
            }

            existingAncestorUuid = candidate.parentUuid!;
          }
        }

        if (evidencedFolderUuids.length > 1) {
          throw StateError(
            'The renamed Question Bank folder "${incoming.name}" has conflicting paper matches.',
          );
        }

        if (evidencedFolderUuids.length == 1) {
          existing = existingFoldersByUuid[evidencedFolderUuids.single];
        }
      }

      if (existing != null) {
        if (!claimedExistingFolderUuids.add(existing.uuid)) {
          throw StateError(
            'Multiple incoming Question Bank folders match the same installed folder.',
          );
        }

        incomingFolderToLocalUuid[incomingUuid] = existing.uuid;

        final unchanged = existing.parentUuid == mappedParentUuid &&
            existing.name == incoming.name &&
            existing.sortOrder == incoming.sortOrder &&
            existing.createdAt == incoming.createdAt &&
            existing.updatedAt == incoming.updatedAt;

        if (!unchanged) {
          updatedQuestionBankFolders.add(
            QuestionBankFolderModel()
              ..id = existing.id
              ..uuid = existing.uuid
              ..parentUuid = mappedParentUuid
              ..name = incoming.name
              ..sortOrder = incoming.sortOrder
              ..createdAt = incoming.createdAt
              ..updatedAt = incoming.updatedAt,
          );
        }
      } else {
        final created = QuestionBankFolderModel()
          ..uuid = incoming.uuid
          ..parentUuid = mappedParentUuid
          ..name = incoming.name
          ..sortOrder = incoming.sortOrder
          ..createdAt = incoming.createdAt
          ..updatedAt = incoming.updatedAt;

        newQuestionBankFolders.add(created);
        incomingFolderToLocalUuid[incomingUuid] = created.uuid;
      }

      resolvingFolderUuids.remove(incomingUuid);
      return existing ??
          newQuestionBankFolders.firstWhere(
            (folder) => folder.uuid == incomingFolderToLocalUuid[incomingUuid],
          );
    }

    try {
      for (final folder in backup.questionBankFolders) {
        resolveIncomingFolder(folder.uuid);
      }
    } catch (error) {
      lastFailureReason =
          'Question Bank folders could not be reconciled safely: $error';
      return false;
    }

    for (final match in matchedQuestionBankSessions) {
      if (!incomingFolderToLocalUuid.containsKey(match.incoming.folderUuid)) {
        lastFailureReason =
            'An updated Question Bank paper refers to a folder that could not be reconciled.';
        return false;
      }
    }

    for (final session in newQuestionBankSessions) {
      if (!incomingFolderToLocalUuid.containsKey(session.folderUuid)) {
        lastFailureReason =
            'A new Question Bank paper refers to a folder that could not be reconciled.';
        return false;
      }
    }

    final existingSessionPaths = {
      for (final session in existingQuestionBankSessions)
        session.relativeFilePath: session.uuid,
    };

    for (final session in newQuestionBankSessions) {
      final pathOwner = existingSessionPaths[session.relativeFilePath];
      if (pathOwner != null && pathOwner != session.uuid) {
        lastFailureReason =
            'A Question Bank package path is already assigned to another installed paper.';
        return false;
      }
    }

    final createdPaths = <String>[];
    final replacedPdfs = <({String path, Uint8List bytes})>[];
    final createdQuestionBankPaths = <String>[];
    final retiredQuestionBankPaths = <String>[];
    final oldMetadata = <({
      LearningResourceModel model,
      String topicUuid,
      String title,
      String originalFileName,
      String relativeFilePath,
      int fileSizeBytes,
      DateTime importedAt,
      String? provenance
    })>[];
    try {
      for (final resource in toInstall) {
        final relativePath = resource.isHtmlLesson
            ? await _fileStorage.importHtmlLessonPackageBytes(resource.bytes)
            : await _fileStorage.restorePdf(
                uuid: resource.uuid,
                bytes: resource.bytes,
              );
        createdPaths.add(relativePath);
        resource.model.relativeFilePath = relativePath;
      }

      for (final replacement in toReplace) {
        final incoming = replacement.incoming;
        final existing = replacement.existing;

        // Changed UUIDs are genuine replacements. Prepare the incoming
        // resource under its own UUID without modifying the old record.
        if (incoming.uuid != existing.uuid) {
          final newPath = incoming.isHtmlLesson
              ? await _fileStorage.importHtmlLessonPackageBytes(
                  incoming.bytes,
                )
              : await _fileStorage.restorePdf(
                  uuid: incoming.uuid,
                  bytes: incoming.bytes,
                );

          createdPaths.add(newPath);
          incoming.model.relativeFilePath = newPath;
          continue;
        }

        // Same-UUID updates retain their existing behavior.
        final oldPath = existing.relativeFilePath;

        oldMetadata.add((
          model: existing,
          topicUuid: existing.topicUuid,
          title: existing.title,
          originalFileName: existing.originalFileName,
          relativeFilePath: existing.relativeFilePath,
          fileSizeBytes: existing.fileSizeBytes,
          importedAt: existing.importedAt,
          provenance: existing.provenance,
        ));

        final oldIsHtmlLesson = _isHtmlLessonPath(oldPath);

        if (incoming.isHtmlLesson) {
          if (oldIsHtmlLesson) {
            final oldFile =
                await _fileStorage.resolveHtmlLessonPackage(oldPath);
            final oldBytes = await oldFile.readAsBytes();
            if (!_bytesEqual(oldBytes, incoming.bytes)) {
              final newPath = await _fileStorage.importHtmlLessonPackageBytes(
                incoming.bytes,
              );
              createdPaths.add(newPath);
              existing.relativeFilePath = newPath;
            }
          } else {
            final newPath = await _fileStorage.importHtmlLessonPackageBytes(
              incoming.bytes,
            );
            createdPaths.add(newPath);
            existing.relativeFilePath = newPath;
          }
        } else if (oldIsHtmlLesson) {
          final newPath = await _fileStorage.restorePdf(
            uuid: existing.uuid,
            bytes: incoming.bytes,
          );
          createdPaths.add(newPath);
          existing.relativeFilePath = newPath;
        } else {
          final oldFile = await _fileStorage.resolvePdf(oldPath);
          final oldBytes = Uint8List.fromList(await oldFile.readAsBytes());
          if (!_bytesEqual(oldBytes, incoming.bytes)) {
            replacedPdfs.add((path: oldPath, bytes: oldBytes));
            await _fileStorage.replaceManagedPdf(
              relativeFilePath: oldPath,
              bytes: incoming.bytes,
            );
          }
        }

        existing
          ..topicUuid = incoming.topicUuid
          ..title = incoming.model.title
          ..originalFileName = incoming.model.originalFileName
          ..fileSizeBytes = incoming.bytes.length
          ..provenance = LearningResourceProvenance.published.name;
      }

      final updatedQuestionBankSessions = <QuestionBankSessionModel>[];

      for (final match in matchedQuestionBankSessions) {
        final incoming = match.incoming;
        final existing = match.existing;
        final incomingBytes =
            backup.questionBankSessionBytesByUuid[incoming.uuid];

        if (incomingBytes == null) {
          throw StateError(
            'Validated Question Bank package bytes are missing for ${incoming.uuid}.',
          );
        }

        var packageChanged = true;
        try {
          final oldBytes =
              await _questionBankFileStorage.readSessionPackageBytes(
            existing.relativeFilePath,
          );
          packageChanged = !_bytesEqual(oldBytes, incomingBytes);
        } catch (_) {
          // A missing or unreadable old package is repaired from the release.
        }

        var relativePath = existing.relativeFilePath;
        if (packageChanged) {
          relativePath =
              await _questionBankFileStorage.importSessionPackageBytes(
            incomingBytes,
          );
          createdQuestionBankPaths.add(relativePath);
          retiredQuestionBankPaths.add(existing.relativeFilePath);
        }

        updatedQuestionBankSessions.add(
          QuestionBankSessionModel()
            ..id = existing.id
            ..uuid = existing.uuid
            ..folderUuid = incomingFolderToLocalUuid[incoming.folderUuid]!
            ..title = incoming.title
            ..originalFileName = incoming.originalFileName
            ..relativeFilePath = relativePath
            ..fileSizeBytes = incoming.fileSizeBytes
            ..importedAt = existing.importedAt,
        );
      }

      for (final session in newQuestionBankSessions) {
        session.folderUuid = incomingFolderToLocalUuid[session.folderUuid]!;
        final bytes = backup.questionBankSessionBytesByUuid[session.uuid];
        if (bytes == null) {
          throw StateError(
            'Validated Question Bank package bytes are missing for ${session.uuid}.',
          );
        }

        final relativePath =
            await _questionBankFileStorage.restoreSessionPackage(
          uuid: session.uuid,
          bytes: bytes,
        );
        createdQuestionBankPaths.add(relativePath);
        session.relativeFilePath = relativePath;
      }

      await _isar.writeTxn(() async {
        if (missingTaxonomyModels.isNotEmpty) {
          await _isar.taxonomyNodeModels.putAll(missingTaxonomyModels);
        }
        if (toInstall.isNotEmpty) {
          await _isar.learningResourceModels.putAll(
            toInstall.map((resource) => resource.model).toList(),
          );
        }

        for (final replacement in toReplace) {
          final incoming = replacement.incoming;
          final existing = replacement.existing;

          if (incoming.uuid == existing.uuid) {
            await _isar.learningResourceModels.put(existing);
            continue;
          }

          final oldUuid = existing.uuid;
          final newUuid = incoming.uuid;

          // Move all bookmarks without changing their IDs or user metadata.
          final oldBookmarks = await _isar.bookmarkModels
              .filter()
              .noteUuidEqualTo(oldUuid)
              .findAll();
          for (final bookmark in oldBookmarks) {
            bookmark.noteUuid = newUuid;
          }
          if (oldBookmarks.isNotEmpty) {
            await _isar.bookmarkModels.putAll(oldBookmarks);
          }

          // Preserve the most recently viewed history entry and its progress.
          final oldHistory = await _isar.historyModels.getByNoteUuid(oldUuid);
          final newHistory = await _isar.historyModels.getByNoteUuid(newUuid);

          if (oldHistory != null && newHistory == null) {
            oldHistory.noteUuid = newUuid;
            await _isar.historyModels.put(oldHistory);
          } else if (oldHistory != null && newHistory != null) {
            if (oldHistory.viewedAt.isAfter(newHistory.viewedAt)) {
              await _isar.historyModels.delete(newHistory.id);
              oldHistory.noteUuid = newUuid;
              await _isar.historyModels.put(oldHistory);
            } else {
              await _isar.historyModels.delete(oldHistory.id);
            }
          }

          // Remove the old resource record and install the incoming UUID.
          await _isar.learningResourceModels.delete(existing.id);
          await _isar.learningResourceModels.put(incoming.model);
        }

        if (updatedQuestionBankFolders.isNotEmpty) {
          await _isar.questionBankFolderModels.putAll(
            updatedQuestionBankFolders,
          );
        }
        if (newQuestionBankFolders.isNotEmpty) {
          await _isar.questionBankFolderModels.putAll(
            newQuestionBankFolders,
          );
        }
        if (updatedQuestionBankSessions.isNotEmpty) {
          await _isar.questionBankSessionModels.putAll(
            updatedQuestionBankSessions,
          );
        }
        if (newQuestionBankSessions.isNotEmpty) {
          await _isar.questionBankSessionModels.putAll(
            newQuestionBankSessions,
          );
        }
      });
    } catch (error, stackTrace) {
      lastFailureReason =
          'The library could not save the updated content: $error';
      developer.log('Content installation failed: $error',
          name: 'ContentUpdate', error: error, stackTrace: stackTrace);
      for (final relativePath in createdQuestionBankPaths.reversed) {
        try {
          await _questionBankFileStorage.deleteSessionPackage(relativePath);
        } catch (_) {
          // Preserve the original failure and continue other rollbacks.
        }
      }

      // Restore any PDF bytes changed before the database transaction failed.
      for (final replacement in replacedPdfs.reversed) {
        try {
          await _fileStorage.replaceManagedPdf(
            relativeFilePath: replacement.path,
            bytes: replacement.bytes,
          );
        } catch (_) {
          // Keep attempting other rollbacks.
        }
      }

      // Restore in-memory metadata and persisted records if they were changed.
      for (final previous in oldMetadata) {
        previous.model
          ..topicUuid = previous.topicUuid
          ..title = previous.title
          ..originalFileName = previous.originalFileName
          ..relativeFilePath = previous.relativeFilePath
          ..fileSizeBytes = previous.fileSizeBytes
          ..importedAt = previous.importedAt
          ..provenance = previous.provenance;
      }
      try {
        if (oldMetadata.isNotEmpty) {
          await _isar.writeTxn(() async {
            await _isar.learningResourceModels.putAll(
              oldMetadata.map((previous) => previous.model).toList(),
            );
          });
        }
      } catch (_) {
        // Preserve the original update failure.
      }

      for (final path in createdPaths.reversed) {
        try {
          if (path.startsWith('learning_resources/html_lessons/')) {
            await _fileStorage.deleteHtmlLessonPackage(path);
          } else {
            await _fileStorage.deletePdf(path);
          }
        } catch (_) {
          // Never delete pre-existing files during rollback.
        }
      }
      return false;
    }

    // Retire replaced Question Bank packages only after the records commit.
    for (final relativePath in retiredQuestionBankPaths) {
      try {
        await _questionBankFileStorage.deleteSessionPackage(relativePath);
      } catch (_) {
        // The new package is already committed; an orphan can be cleaned later.
      }
    }

    // Retire old managed files only after the replacement records commit.
    for (final replacement in toReplace) {
      final incoming = replacement.incoming;
      final existing = replacement.existing;

      final previousPath = incoming.uuid != existing.uuid
          ? existing.relativeFilePath
          : oldMetadata
              .firstWhere(
                (previous) => previous.model.uuid == existing.uuid,
              )
              .relativeFilePath;

      final currentPath = incoming.uuid != existing.uuid
          ? incoming.model.relativeFilePath
          : existing.relativeFilePath;

      if (currentPath == previousPath) continue;

      try {
        if (_isHtmlLessonPath(previousPath)) {
          await _fileStorage.deleteHtmlLessonPackage(previousPath);
        } else {
          await _fileStorage.deletePdf(previousPath);
        }
      } catch (_) {
        // The replacement remains usable; orphan cleanup can happen later.
      }
    }

    try {
      // Retire replaced UUIDs; only the incoming UUID remains registered.
      final retiredUuids = <String>{};
      final identitiesByUuid = <String, String>{};

      for (final resource in toInstall) {
        if (deletedUuids.contains(resource.uuid)) continue;
        identitiesByUuid[resource.uuid] = StarterContentLedger.resourceIdentity(
          title: resource.model.title,
          topicUuid: resource.topicUuid,
        );
      }

      for (final replacement in toReplace) {
        final incoming = replacement.incoming;
        final existing = replacement.existing;
        final identity = StarterContentLedger.resourceIdentity(
          title: incoming.model.title,
          topicUuid: incoming.topicUuid,
        );

        if (incoming.uuid != existing.uuid) {
          retiredUuids.add(existing.uuid);
        }

        if (!deletedUuids.contains(incoming.uuid)) {
          identitiesByUuid[incoming.uuid] = identity;
        }
      }

      if (retiredUuids.isNotEmpty) {
        await ledger.retireReplacedBundledResources(retiredUuids);
      }
      await ledger.registerBundledResourceIdentities(identitiesByUuid);
    } catch (_) {
      // Content is installed; do not undo it if ledger persistence fails.
    }

    if (backup.contentVersion != null) {
      try {
        await ledger.recordInstalledContentVersion(backup.contentVersion!);
      } catch (_) {
        // Do not undo installed content if only the version marker fails.
      }
    }

    return true;
  }

  String _normalizeQuestionBankIdentity(String value) {
    return value.trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' ');
  }

  bool _bytesEqual(List<int> left, List<int> right) {
    if (left.length != right.length) return false;
    for (var i = 0; i < left.length; i++) {
      if (left[i] != right[i]) return false;
    }
    return true;
  }

  bool _taxonomyIsCompatibleForUpdate(
    List<TaxonomyNodeModel> existing,
    List<CurriculumPackTaxonomyNode> bundled,
  ) {
    final bundledByUuid = {for (final node in bundled) node.uuid: node};

    for (final local in existing) {
      final source = bundledByUuid[local.uuid];
      if (source == null) continue;

      if (local.isUserCreated ||
          local.parentUuid != source.parentUuid ||
          local.nodeType.name != source.nodeType ||
          local.title != source.title ||
          local.slug != source.slug ||
          local.shortDescription != source.shortDescription ||
          local.iconKey != source.iconKey ||
          local.sortOrder != source.sortOrder) {
        return false;
      }
    }

    return true;
  }

  Future<bool> _isEmptyOfUserContent() async {
    return await _isar.noteModels.count() == 0 &&
        await _isar.citationModels.count() == 0 &&
        await _isar.bookmarkModels.count() == 0 &&
        await _isar.historyModels.count() == 0 &&
        await _isar.learningResourceModels.count() == 0 &&
        await _isar.questionBankFolderModels.count() == 0 &&
        await _isar.questionBankSessionModels.count() == 0;
  }

  bool _taxonomyIsCompatible(
    List<TaxonomyNodeModel> existing,
    List<CurriculumPackTaxonomyNode> bundled,
  ) {
    final byUuid = {
      for (final node in bundled) node.uuid: node,
    };

    for (final local in existing) {
      final source = byUuid[local.uuid];
      if (source == null ||
          local.isUserCreated ||
          local.parentUuid != source.parentUuid ||
          local.nodeType.name != source.nodeType ||
          local.title != source.title ||
          local.slug != source.slug ||
          local.shortDescription != source.shortDescription ||
          local.iconKey != source.iconKey ||
          local.sortOrder != source.sortOrder) {
        return false;
      }
    }

    return true;
  }

  List<TaxonomyNodeModel> _buildMissingTaxonomyModels(
    List<TaxonomyNodeModel> existing,
    List<CurriculumPackTaxonomyNode> bundled,
    String packUuid,
    int packVersion,
  ) {
    final bundledByUuid = {for (final node in bundled) node.uuid: node};
    final existingByUuid = {for (final node in existing) node.uuid: node};
    final pathCache = <String, String>{};
    final depthCache = <String, int>{};

    String pathFor(String uuid) {
      final cached = pathCache[uuid];
      if (cached != null) return cached;

      final local = existingByUuid[uuid];
      if (local != null) {
        pathCache[uuid] = local.path;
        return local.path;
      }

      final source = bundledByUuid[uuid]!;
      final parentUuid = source.parentUuid;
      final path = parentUuid == null
          ? source.uuid
          : '${pathFor(parentUuid)}/${source.uuid}';
      pathCache[uuid] = path;
      return path;
    }

    int depthFor(String uuid) {
      final cached = depthCache[uuid];
      if (cached != null) return cached;

      final local = existingByUuid[uuid];
      if (local != null) {
        depthCache[uuid] = local.depth;
        return local.depth;
      }

      final source = bundledByUuid[uuid]!;
      final parentUuid = source.parentUuid;
      final depth = parentUuid == null ? 0 : depthFor(parentUuid) + 1;
      depthCache[uuid] = depth;
      return depth;
    }

    final timestamp = _now();
    final missing = <TaxonomyNodeModel>[];

    for (final source in bundled) {
      if (existingByUuid.containsKey(source.uuid)) continue;

      final node = TaxonomyNode(
        uuid: source.uuid,
        parentUuid: source.parentUuid,
        path: pathFor(source.uuid),
        depth: depthFor(source.uuid),
        nodeType: NodeType.values.byName(source.nodeType),
        title: source.title,
        slug: source.slug,
        shortDescription: source.shortDescription,
        iconKey: source.iconKey,
        sortOrder: source.sortOrder,
        noteCount: 0,
        curriculumPackUuid: packUuid,
        curriculumPackVersion: packVersion,
        isUserCreated: false,
        createdAt: timestamp,
        updatedAt: timestamp,
        sync: _createSyncMetadata(),
      );
      missing.add(TaxonomyNodeMapper.toModel(node));
    }

    return missing;
  }

  dynamic _canonicalizeJson(dynamic value) {
    if (value is Map) {
      final keys = value.keys.cast<String>().toList()..sort();
      return <String, dynamic>{
        for (final key in keys) key: _canonicalizeJson(value[key]),
      };
    }
    if (value is List) {
      return value.map(_canonicalizeJson).toList();
    }
    return value;
  }

  ContentVersion _validateContentManifest({
    required Map<String, ArchiveFile> files,
    required Map<String, dynamic> packJson,
    required String packUuid,
    required int packVersion,
    required List<_ValidatedResource> resources,
  }) {
    final manifestFile = files['content-manifest.json']!;
    final decoded = jsonDecode(
      utf8.decode(manifestFile.content as List<int>),
    );
    if (decoded is! Map) {
      throw const FormatException('Invalid content manifest.');
    }
    final manifest = Map<String, dynamic>.from(decoded);

    final schemaVersion = manifest['schemaVersion'];
    final contentVersion = manifest['contentVersion'];
    final parsedContentVersion = ContentVersion.tryParse(contentVersion);
    if (schemaVersion != 1 ||
        parsedContentVersion == null ||
        manifest['sourcePackUuid'] != packUuid ||
        manifest['sourcePackVersion'] != packVersion) {
      throw const FormatException('Invalid content manifest version or pack.');
    }

    final rawTaxonomy = packJson['taxonomyNodes'];
    final manifestTaxonomy = manifest['taxonomy'];
    final manifestResources = manifest['resources'];
    if (rawTaxonomy is! List ||
        manifestTaxonomy is! List ||
        manifestResources is! List) {
      throw const FormatException('Invalid manifest content lists.');
    }

    final taxonomyChecksums = <String, String>{};
    for (final value in rawTaxonomy) {
      if (value is! Map) {
        throw const FormatException('Invalid packaged taxonomy node.');
      }
      final node = Map<String, dynamic>.from(value);
      final uuid = node['uuid'];
      if (uuid is! String || taxonomyChecksums.containsKey(uuid)) {
        throw const FormatException('Missing or duplicate taxonomy UUID.');
      }
      taxonomyChecksums[uuid] = sha256
          .convert(utf8.encode(jsonEncode(_canonicalizeJson(node))))
          .toString();
    }

    final declaredTaxonomy = <String, String>{};
    for (final value in manifestTaxonomy) {
      if (value is! Map) {
        throw const FormatException('Invalid manifest taxonomy entry.');
      }
      final entry = Map<String, dynamic>.from(value);
      final uuid = entry['uuid'];
      final checksum = entry['sha256'];
      if (uuid is! String ||
          checksum is! String ||
          !RegExp(r'^[0-9a-f]{64}$').hasMatch(checksum) ||
          declaredTaxonomy.containsKey(uuid)) {
        throw const FormatException(
            'Invalid or duplicate manifest taxonomy entry.');
      }
      declaredTaxonomy[uuid] = checksum;
    }

    if (declaredTaxonomy.length != taxonomyChecksums.length ||
        taxonomyChecksums.entries.any(
          (entry) => declaredTaxonomy[entry.key] != entry.value,
        )) {
      throw const FormatException('Taxonomy manifest checksum mismatch.');
    }

    final resourcesByUuid = <String, _ValidatedResource>{
      for (final resource in resources) resource.uuid: resource,
    };
    final declaredResources = <String, Map<String, dynamic>>{};

    for (final value in manifestResources) {
      if (value is! Map) {
        throw const FormatException('Invalid manifest resource entry.');
      }
      final entry = Map<String, dynamic>.from(value);
      final uuid = entry['uuid'];
      final topicUuid = entry['topicUuid'];
      final title = entry['title'];
      final archivePath = entry['archivePath'];
      final fileSize = entry['fileSizeBytes'];
      final checksum = entry['sha256'];

      if (uuid is! String ||
          topicUuid is! String ||
          title is! String ||
          archivePath is! String ||
          fileSize is! int ||
          checksum is! String ||
          !RegExp(r'^[0-9a-f]{64}$').hasMatch(checksum) ||
          declaredResources.containsKey(uuid)) {
        throw const FormatException(
            'Invalid or duplicate manifest resource entry.');
      }
      declaredResources[uuid] = entry;
    }

    if (declaredResources.length != resourcesByUuid.length) {
      throw const FormatException('Resource manifest entry count mismatch.');
    }

    for (final resource in resources) {
      final entry = declaredResources[resource.uuid];
      final actualChecksum = sha256.convert(resource.bytes).toString();
      if (entry == null ||
          entry['topicUuid'] != resource.topicUuid ||
          entry['title'] != resource.model.title ||
          entry['archivePath'] != resource.archivePath ||
          entry['fileSizeBytes'] != resource.bytes.length ||
          entry['sha256'] != actualChecksum) {
        throw const FormatException(
            'Resource manifest checksum or metadata mismatch.');
      }
    }

    return parsedContentVersion;
  }

  void _validateQuestionBankSessionArchive(
    Uint8List bytes,
    String archivePath,
  ) {
    final archive = ZipDecoder().decodeBytes(bytes);
    final seenPaths = <String>{};
    var hasEntryPoint = false;

    for (final entry in archive.files) {
      if (!entry.isFile) continue;

      final name = entry.name;
      if (name.startsWith('/') ||
          name.contains(r'\') ||
          name.split('/').any(
                (segment) =>
                    segment.isEmpty || segment == '.' || segment == '..',
              ) ||
          !seenPaths.add(name)) {
        throw FormatException(
          'Invalid or duplicate file in Question Bank package: $archivePath',
        );
      }

      final normalized = name.toLowerCase();
      if (normalized == 'index.html' || normalized == 'preview/index.html') {
        hasEntryPoint = true;
      }
    }

    if (!hasEntryPoint) {
      throw FormatException(
        'Question Bank package has no supported HTML entry point: $archivePath',
      );
    }
  }

  _ValidatedBackup _validateArchive(Uint8List bytes) {
    final archive = ZipDecoder().decodeBytes(bytes);
    final files = <String, ArchiveFile>{};

    for (final entry in archive.files) {
      if (!entry.isFile ||
          entry.name.startsWith('/') ||
          entry.name.contains(r'\') ||
          entry.name.split('/').any(
                (segment) =>
                    segment.isEmpty || segment == '.' || segment == '..',
              ) ||
          files.containsKey(entry.name)) {
        throw const FormatException('Invalid or duplicate ZIP entry.');
      }
      files[entry.name] = entry;
    }

    const requiredPaths = {
      'curriculum-pack.json',
      'resources/metadata.json',
    };

    if (!files.keys.toSet().containsAll(requiredPaths)) {
      throw const FormatException(
          'Required starter archive files are missing.');
    }

    Map<String, dynamic> decodeObject(String path) {
      final decoded = jsonDecode(
        utf8.decode(files[path]!.content as List<int>),
      );
      if (decoded is! Map) {
        throw FormatException('$path must contain a JSON object.');
      }
      return Map<String, dynamic>.from(decoded);
    }

    final packJson = decodeObject('curriculum-pack.json');
    final pack = CurriculumPack.fromJson(packJson);
    if (!const CurriculumPackValidator().validate(pack).isValid ||
        pack.notes.isNotEmpty ||
        pack.citations.isNotEmpty) {
      throw const FormatException('Invalid starter curriculum pack.');
    }

    final metadataFile = files['resources/metadata.json']!;
    final decodedMetadata = jsonDecode(
      utf8.decode(metadataFile.content as List<int>),
    );
    if (decodedMetadata is! List) {
      throw const FormatException('Invalid starter resource metadata.');
    }

    final resources = <_ValidatedResource>[];
    final seenUuids = <String>{};
    final seenPaths = <String>{};

    for (final value in decodedMetadata) {
      if (value is! Map) {
        throw const FormatException('Invalid resource metadata entry.');
      }
      final item = Map<String, dynamic>.from(value);

      final uuid = item['uuid'];
      final topicUuid = item['topicUuid'];
      final title = item['title'];
      final fileName = item['originalFileName'];
      final fileSize = item['fileSizeBytes'];
      final importedAtValue = item['importedAt'];
      final archivePath = item['archivePath'];

      if (uuid is! String ||
          !RegExp(
            r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
            r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
          ).hasMatch(uuid) ||
          topicUuid is! String ||
          title is! String ||
          title.trim().isEmpty ||
          fileName is! String ||
          fileName.trim().isEmpty ||
          fileName.contains('/') ||
          fileName.contains(r'\') ||
          fileSize is! int ||
          fileSize < 5 ||
          importedAtValue is! String ||
          (archivePath != 'resources/pdfs/$uuid.pdf' &&
              archivePath != 'resources/html_lessons/$uuid.zip') ||
          !seenUuids.add(uuid.toLowerCase()) ||
          !seenPaths.add(archivePath)) {
        throw const FormatException('Invalid or duplicate resource metadata.');
      }

      final isHtmlLesson = archivePath == 'resources/html_lessons/$uuid.zip';
      final archiveFile = files[archivePath];
      if (archiveFile == null) {
        throw FormatException(
          isHtmlLesson
              ? 'An HTML lesson package is missing.'
              : 'A resource PDF is missing.',
        );
      }

      final resourceBytes = Uint8List.fromList(
        archiveFile.content as List<int>,
      );
      if (resourceBytes.length != fileSize || resourceBytes.length < 5) {
        throw const FormatException('Invalid resource bytes or file size.');
      }

      if (isHtmlLesson) {
        const PrototypeHtmlLessonArchiveReader().read(resourceBytes);
      } else if (resourceBytes[0] != 0x25 ||
          resourceBytes[1] != 0x50 ||
          resourceBytes[2] != 0x44 ||
          resourceBytes[3] != 0x46 ||
          resourceBytes[4] != 0x2D) {
        throw const FormatException('Invalid PDF bytes or file size.');
      }

      final importedAt = DateTime.tryParse(importedAtValue);
      if (importedAt == null) {
        throw const FormatException('Invalid resource timestamp.');
      }

      final model = LearningResourceModel()
        ..uuid = uuid
        ..topicUuid = topicUuid
        ..title = title
        ..originalFileName = fileName
        ..relativeFilePath = ''
        ..fileSizeBytes = fileSize
        ..importedAt = importedAt
        ..provenance = LearningResourceProvenance.published.name;

      resources.add(
        _ValidatedResource(
          uuid: uuid,
          topicUuid: topicUuid,
          bytes: resourceBytes,
          archivePath: archivePath,
          isHtmlLesson: isHtmlLesson,
          model: model,
        ),
      );
    }

    final questionBankFolders = <QuestionBankFolderModel>[];
    final questionBankSessions = <QuestionBankSessionModel>[];
    final questionBankSessionBytesByUuid = <String, Uint8List>{};
    final questionBankArchivePaths = <String>{};

    const foldersPath = 'question-bank/folders.json';
    const sessionsPath = 'question-bank/sessions.json';
    final hasFolders = files.containsKey(foldersPath);
    final hasSessions = files.containsKey(sessionsPath);

    if (hasFolders != hasSessions) {
      throw const FormatException(
        'Question Bank folders and sessions metadata must be provided together.',
      );
    }

    if (hasFolders) {
      final decodedFolders = jsonDecode(
        utf8.decode(files[foldersPath]!.content as List<int>),
      );
      final decodedSessions = jsonDecode(
        utf8.decode(files[sessionsPath]!.content as List<int>),
      );

      if (decodedFolders is! List || decodedSessions is! List) {
        throw const FormatException('Invalid Question Bank metadata.');
      }

      final folderUuids = <String>{};
      final folderParents = <String, String?>{};

      for (final value in decodedFolders) {
        if (value is! Map) {
          throw const FormatException('Invalid Question Bank folder entry.');
        }

        final item = Map<String, dynamic>.from(value);
        final uuid = item['uuid'];
        final parentUuid = item['parentUuid'];
        final name = item['name'];
        final sortOrder = item['sortOrder'];
        final createdAtValue = item['createdAt'];
        final updatedAtValue = item['updatedAt'];

        if (uuid is! String ||
            !RegExp(
              r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
              r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
            ).hasMatch(uuid) ||
            (parentUuid != null &&
                (parentUuid is! String ||
                    !RegExp(
                      r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
                      r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
                    ).hasMatch(parentUuid))) ||
            name is! String ||
            name.trim().isEmpty ||
            sortOrder is! int ||
            createdAtValue is! String ||
            updatedAtValue is! String ||
            DateTime.tryParse(createdAtValue) == null ||
            DateTime.tryParse(updatedAtValue) == null ||
            !folderUuids.add(uuid.toLowerCase())) {
          throw const FormatException(
            'Invalid or duplicate Question Bank folder metadata.',
          );
        }

        folderParents[uuid.toLowerCase()] = parentUuid?.toLowerCase();

        questionBankFolders.add(
          QuestionBankFolderModel()
            ..uuid = uuid
            ..parentUuid = parentUuid as String?
            ..name = name
            ..sortOrder = sortOrder
            ..createdAt = DateTime.parse(createdAtValue)
            ..updatedAt = DateTime.parse(updatedAtValue),
        );
      }

      for (final entry in folderParents.entries) {
        final parent = entry.value;
        if (parent != null && !folderUuids.contains(parent)) {
          throw const FormatException(
            'Question Bank folder references a missing parent.',
          );
        }

        final visited = <String>{};
        String? current = entry.key;
        while (current != null) {
          if (!visited.add(current)) {
            throw const FormatException(
              'Question Bank folder hierarchy contains a cycle.',
            );
          }
          current = folderParents[current];
        }
      }

      final sessionUuids = <String>{};
      final sessionPaths = <String>{};

      for (final value in decodedSessions) {
        if (value is! Map) {
          throw const FormatException('Invalid Question Bank session entry.');
        }

        final item = Map<String, dynamic>.from(value);
        final uuid = item['uuid'];
        final folderUuid = item['folderUuid'];
        final title = item['title'];
        final originalFileName = item['originalFileName'];
        final fileSizeBytes = item['fileSizeBytes'];
        final importedAtValue = item['importedAt'];
        final archivePath = item['archivePath'];

        if (uuid is! String ||
            !RegExp(
              r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
              r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
            ).hasMatch(uuid) ||
            folderUuid is! String ||
            !folderUuids.contains(folderUuid.toLowerCase()) ||
            title is! String ||
            title.trim().isEmpty ||
            originalFileName is! String ||
            originalFileName.trim().isEmpty ||
            originalFileName.contains('/') ||
            originalFileName.contains(r'\') ||
            fileSizeBytes is! int ||
            fileSizeBytes <= 0 ||
            importedAtValue is! String ||
            DateTime.tryParse(importedAtValue) == null ||
            archivePath != 'question-bank/files/$uuid.zip' ||
            !sessionUuids.add(uuid.toLowerCase()) ||
            !sessionPaths.add(archivePath)) {
          throw const FormatException(
            'Invalid or duplicate Question Bank session metadata.',
          );
        }

        final packageFile = files[archivePath];
        if (packageFile == null) {
          throw const FormatException(
            'A Question Bank session package is missing.',
          );
        }

        final packageBytes = Uint8List.fromList(
          packageFile.content as List<int>,
        );
        if (packageBytes.length != fileSizeBytes) {
          throw const FormatException(
            'Question Bank session package size does not match its metadata.',
          );
        }

        _validateQuestionBankSessionArchive(packageBytes, archivePath);

        questionBankSessionBytesByUuid[uuid] = packageBytes;
        questionBankArchivePaths.add(archivePath);

        questionBankSessions.add(
          QuestionBankSessionModel()
            ..uuid = uuid
            ..folderUuid = folderUuid
            ..title = title
            ..originalFileName = originalFileName
            ..relativeFilePath = 'question_bank/sessions/$uuid.zip'
            ..fileSizeBytes = fileSizeBytes
            ..importedAt = DateTime.parse(importedAtValue),
        );
      }
    }

    ContentVersion? contentVersion;
    if (files.containsKey('content-manifest.json')) {
      contentVersion = _validateContentManifest(
        files: files,
        packJson: packJson,
        packUuid: pack.manifest.packUuid,
        packVersion: pack.manifest.version,
        resources: resources,
      );
    }

    final expectedArchivePaths = {
      ...requiredPaths,
      ...seenPaths,
      ...questionBankArchivePaths,
      if (hasFolders) 'question-bank/folders.json',
      if (hasSessions) 'question-bank/sessions.json',
      if (files.containsKey('content-manifest.json')) 'content-manifest.json',
    };
    if (files.keys.toSet().difference(expectedArchivePaths).isNotEmpty ||
        !files.keys.toSet().containsAll(expectedArchivePaths)) {
      throw const FormatException(
          'Unexpected or unreferenced starter archive contents.');
    }

    final manifestFile = files['content-manifest.json'];
    final Map<String, dynamic>? contentManifest;
    if (manifestFile == null) {
      contentManifest = null;
    } else {
      final decodedManifest = jsonDecode(
        utf8.decode(manifestFile.content as List<int>),
      );
      contentManifest = Map<String, dynamic>.from(decodedManifest as Map);
    }

    return _ValidatedBackup(
      nodes: pack.taxonomyNodes,
      resources: resources,
      packUuid: pack.manifest.packUuid,
      packVersion: pack.manifest.version,
      contentVersion: contentVersion,
      contentManifest: contentManifest,
      questionBankFolders: questionBankFolders,
      questionBankSessions: questionBankSessions,
      questionBankSessionBytesByUuid: questionBankSessionBytesByUuid,
    );
  }
}

class _ValidatedBackup {
  const _ValidatedBackup({
    required this.nodes,
    required this.resources,
    required this.packUuid,
    required this.packVersion,
    required this.contentVersion,
    required this.contentManifest,
    required this.questionBankFolders,
    required this.questionBankSessions,
    required this.questionBankSessionBytesByUuid,
  });

  final List<CurriculumPackTaxonomyNode> nodes;
  final List<_ValidatedResource> resources;
  final String packUuid;
  final int packVersion;
  final ContentVersion? contentVersion;
  final Map<String, dynamic>? contentManifest;
  final List<QuestionBankFolderModel> questionBankFolders;
  final List<QuestionBankSessionModel> questionBankSessions;
  final Map<String, Uint8List> questionBankSessionBytesByUuid;
}

class _ValidatedResource {
  const _ValidatedResource({
    required this.uuid,
    required this.topicUuid,
    required this.bytes,
    required this.archivePath,
    required this.isHtmlLesson,
    required this.model,
  });

  final String uuid;
  final String topicUuid;
  final Uint8List bytes;
  final String archivePath;
  final bool isHtmlLesson;
  final LearningResourceModel model;
}

bool _isHtmlLessonPath(String path) {
  final normalized = path.replaceAll(r'\\', '/').toLowerCase();
  return normalized.startsWith('learning_resources/html_lessons/');
}
