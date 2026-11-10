import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:isar/isar.dart';
import 'package:medvault_app/features/library/data/bootstrap/learning_resource_provenance_migration.dart';
import 'package:medvault_app/features/library/data/bootstrap/starter_content_ledger.dart';
import 'package:medvault_app/features/library/data/models/learning_resource_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  late Isar isar;
  late Directory tempDir;
  late SharedPreferences preferences;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp(
      'medvault_provenance_migration_test_',
    );
    isar = await Isar.open(
      [LearningResourceModelSchema],
      directory: tempDir.path,
    );
    SharedPreferences.setMockInitialValues({});
    preferences = await SharedPreferences.getInstance();
  });

  tearDown(() async {
    await isar.close();
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  LearningResourceModel makeResource({
    required String uuid,
    String? provenance,
  }) {
    return LearningResourceModel()
      ..uuid = uuid
      ..topicUuid = 'topic-1'
      ..title = 'Resource $uuid'
      ..originalFileName = '$uuid.pdf'
      ..relativeFilePath = 'pdfs/$uuid.pdf'
      ..fileSizeBytes = 1024
      ..importedAt = DateTime.utc(2026, 1, 1)
      ..provenance = provenance;
  }

  test('promotes only null-provenance resources confirmed by the ledger',
      () async {
    await isar.writeTxn(() async {
      await isar.learningResourceModels.putAll([
        makeResource(uuid: 'confirmed-null'),
        makeResource(uuid: 'unconfirmed-null'),
        makeResource(uuid: 'confirmed-personal', provenance: 'personal'),
        makeResource(
          uuid: 'confirmed-unknown',
          provenance: 'unknownLegacy',
        ),
        makeResource(uuid: 'confirmed-published', provenance: 'published'),
      ]);
    });

    final ledger = StarterContentLedger(preferences);
    await ledger.registerBundledResources([
      'confirmed-null',
      'confirmed-personal',
      'confirmed-unknown',
      'confirmed-published',
    ]);

    final migration = LearningResourceProvenanceMigration(
      isar: isar,
      ledger: ledger,
    );

    expect(await migration.migrate(), 1);

    final resources = await isar.learningResourceModels.where().findAll();
    final provenanceByUuid = {
      for (final resource in resources) resource.uuid: resource.provenance,
    };

    expect(provenanceByUuid, {
      'confirmed-null': 'published',
      'unconfirmed-null': null,
      'confirmed-personal': 'personal',
      'confirmed-unknown': 'unknownLegacy',
      'confirmed-published': 'published',
    });

    expect(await migration.migrate(), 0);
  });

  test('does nothing when the ledger is empty', () async {
    await isar.writeTxn(() async {
      await isar.learningResourceModels.put(
        makeResource(uuid: 'legacy-null'),
      );
    });

    final migration = LearningResourceProvenanceMigration(
      isar: isar,
      ledger: StarterContentLedger(preferences),
    );

    expect(await migration.migrate(), 0);

    final resource = await isar.learningResourceModels
        .where()
        .uuidEqualTo('legacy-null')
        .findFirst();
    expect(resource, isNotNull);
    expect(resource!.provenance, isNull);
  });

  test('does nothing when the ledger is malformed', () async {
    SharedPreferences.setMockInitialValues({
      StarterContentLedger.storageKey: 'not-valid-json',
    });
    preferences = await SharedPreferences.getInstance();

    await isar.writeTxn(() async {
      await isar.learningResourceModels.put(
        makeResource(uuid: 'legacy-null'),
      );
    });

    final migration = LearningResourceProvenanceMigration(
      isar: isar,
      ledger: StarterContentLedger(preferences),
    );

    expect(await migration.migrate(), 0);

    final resource = await isar.learningResourceModels
        .where()
        .uuidEqualTo('legacy-null')
        .findFirst();
    expect(resource, isNotNull);
    expect(resource!.provenance, isNull);
  });
}
