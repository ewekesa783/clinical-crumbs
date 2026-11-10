import 'package:isar/isar.dart';

import '../../domain/entities/question_bank_session.dart';
import '../../domain/repositories/question_bank_session_repository.dart';
import '../models/question_bank_session_mapper.dart';
import '../models/question_bank_session_model.dart';

class IsarQuestionBankSessionRepository
    implements QuestionBankSessionRepository {
  IsarQuestionBankSessionRepository(this._isar);

  final Isar _isar;

  @override
  Future<void> save(QuestionBankSession session) async {
    final model = QuestionBankSessionMapper.toModel(session);
    final existing = await _isar.questionBankSessionModels
        .where()
        .uuidEqualTo(session.uuid)
        .findFirst();

    if (existing != null) model.id = existing.id;

    await _isar.writeTxn(() async {
      await _isar.questionBankSessionModels.put(model);
    });
  }

  @override
  Future<QuestionBankSession?> getByUuid(String uuid) async {
    final model = await _isar.questionBankSessionModels
        .where()
        .uuidEqualTo(uuid)
        .findFirst();

    return model == null ? null : QuestionBankSessionMapper.toDomain(model);
  }

  @override
  Future<List<QuestionBankSession>> getByFolderUuid(String folderUuid) async {
    final models = await _isar.questionBankSessionModels
        .where()
        .folderUuidEqualTo(folderUuid)
        .sortByTitle()
        .findAll();

    return models.map(QuestionBankSessionMapper.toDomain).toList();
  }

  @override
  Future<List<QuestionBankSession>> getAll() async {
    final models = await _isar.questionBankSessionModels.where().findAll();
    return models.map(QuestionBankSessionMapper.toDomain).toList();
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _isar.writeTxn(() async {
      final model = await _isar.questionBankSessionModels
          .where()
          .uuidEqualTo(uuid)
          .findFirst();

      if (model != null) {
        await _isar.questionBankSessionModels.delete(model.id);
      }
    });
  }
}
