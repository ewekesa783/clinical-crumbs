import 'package:medvault_shared/medvault_shared.dart';
import 'library_import_export_contracts.dart';

class CurriculumPackImporter {
  CurriculumPackImporter({
    required dynamic isar,
    required Function createSyncMetadata,
    required DateTime Function() now,
  });

  Future<CurriculumPackImportResult> importPack(CurriculumPack pack) async {
    throw const CurriculumPackImportException(
      'Curriculum-pack import is not available in the browser yet.',
    );
  }
}
