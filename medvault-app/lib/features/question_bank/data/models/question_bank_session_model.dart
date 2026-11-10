import 'package:isar/isar.dart';

part 'question_bank_session_model.g.dart';

/// Isar persistence model for an imported Question Bank session.
@collection
class QuestionBankSessionModel {
  Id id = Isar.autoIncrement;

  @Index(unique: true)
  late String uuid;

  @Index()
  late String folderUuid;

  late String title;

  late String originalFileName;

  @Index(unique: true)
  late String relativeFilePath;

  late int fileSizeBytes;

  late DateTime importedAt;
}
