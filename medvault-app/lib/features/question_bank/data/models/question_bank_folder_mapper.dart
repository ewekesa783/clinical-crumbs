import '../../domain/entities/question_bank_folder.dart';
import 'question_bank_folder_model.dart';

class QuestionBankFolderMapper {
  static QuestionBankFolderModel toModel(QuestionBankFolder entity) {
    return QuestionBankFolderModel()
      ..uuid = entity.uuid
      ..parentUuid = entity.parentUuid
      ..name = entity.name
      ..sortOrder = entity.sortOrder
      ..createdAt = entity.createdAt
      ..updatedAt = entity.updatedAt;
  }

  static QuestionBankFolder toDomain(QuestionBankFolderModel model) {
    return QuestionBankFolder(
      uuid: model.uuid,
      parentUuid: model.parentUuid,
      name: model.name,
      sortOrder: model.sortOrder,
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    );
  }
}
