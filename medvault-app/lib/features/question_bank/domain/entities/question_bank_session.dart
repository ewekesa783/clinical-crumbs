/// Metadata for a manually imported interactive question session.
class QuestionBankSession {
  const QuestionBankSession({
    required this.uuid,
    required this.folderUuid,
    required this.title,
    required this.originalFileName,
    required this.relativeFilePath,
    required this.fileSizeBytes,
    required this.importedAt,
  });

  final String uuid;
  final String folderUuid;
  final String title;
  final String originalFileName;
  final String relativeFilePath;
  final int fileSizeBytes;
  final DateTime importedAt;
}
