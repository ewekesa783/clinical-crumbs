import '../entities/question_bank_folder.dart';

abstract interface class QuestionBankFolderRepository {
  Future<void> save(QuestionBankFolder folder);

  Future<QuestionBankFolder?> getByUuid(String uuid);

  Future<List<QuestionBankFolder>> getChildren(String? parentUuid);

  Future<List<QuestionBankFolder>> getAll();

  Future<void> deleteByUuid(String uuid);
}
