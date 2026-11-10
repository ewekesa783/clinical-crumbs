import '../entities/question_bank_session.dart';

abstract interface class QuestionBankSessionRepository {
  Future<void> save(QuestionBankSession session);

  Future<QuestionBankSession?> getByUuid(String uuid);

  Future<List<QuestionBankSession>> getByFolderUuid(String folderUuid);

  Future<List<QuestionBankSession>> getAll();

  Future<void> deleteByUuid(String uuid);
}
