import 'library_import_export_contracts.dart';

class FullLibraryBackupExporter {
  FullLibraryBackupExporter({
    required dynamic isar,
    required dynamic fileStorage,
    String Function()? generatePackUuid,
    dynamic preferences,
    DateTime Function()? clock,
  });

  Future<dynamic> exportZip() async {
    throw const FullLibraryBackupExportException(
      'Full-library backup export is not available in the browser.',
    );
  }
}
