class CurriculumPackImportResult {
  const CurriculumPackImportResult({
    required this.taxonomyNodesImported,
    required this.citationsImported,
    required this.notesImported,
  });

  final int taxonomyNodesImported;
  final int citationsImported;
  final int notesImported;
}

class CurriculumPackImportException implements Exception {
  const CurriculumPackImportException(this.message);

  final String message;

  @override
  String toString() => 'CurriculumPackImportException: $message';
}

class CurriculumPackExportException implements Exception {
  const CurriculumPackExportException(this.message);

  final String message;

  @override
  String toString() => 'CurriculumPackExportException: $message';
}

class FullLibraryBackupExportException implements Exception {
  const FullLibraryBackupExportException(this.message);

  final String message;

  @override
  String toString() => 'FullLibraryBackupExportException: $message';
}

class SingleTopicJsonImportException implements Exception {
  const SingleTopicJsonImportException(this.message);

  final String message;

  @override
  String toString() => message;
}

class SingleTopicJsonImportResult {
  const SingleTopicJsonImportResult({
    required this.parentTitle,
    required this.childTopicCount,
    required this.noteCount,
  });

  final String parentTitle;
  final int childTopicCount;
  final int noteCount;
}
