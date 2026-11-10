import 'package:medvault_shared/medvault_shared.dart';
import 'library_import_export_contracts.dart';

class CurriculumPackExporter {
  CurriculumPackExporter({
    required dynamic isar,
    String Function()? generatePackUuid,
  });

  Future<CurriculumPack> exportPack() async {
    throw const CurriculumPackExportException(
      'Curriculum-pack export is not available in the browser yet.',
    );
  }
}
