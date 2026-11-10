import '../../domain/entities/question_bank_session.dart';
import 'question_bank_session_model.dart';

class QuestionBankSessionMapper {
  static QuestionBankSessionModel toModel(QuestionBankSession entity) {
    return QuestionBankSessionModel()
      ..uuid = entity.uuid
      ..folderUuid = entity.folderUuid
      ..title = entity.title
      ..originalFileName = entity.originalFileName
      ..relativeFilePath = entity.relativeFilePath
      ..fileSizeBytes = entity.fileSizeBytes
      ..importedAt = entity.importedAt;
  }

  static QuestionBankSession toDomain(QuestionBankSessionModel model) {
    return QuestionBankSession(
      uuid: model.uuid,
      folderUuid: model.folderUuid,
      title: model.title,
      originalFileName: model.originalFileName,
      relativeFilePath: model.relativeFilePath,
      fileSizeBytes: model.fileSizeBytes,
      importedAt: model.importedAt,
    );
  }
}
