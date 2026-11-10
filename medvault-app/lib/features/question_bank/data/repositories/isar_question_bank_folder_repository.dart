import 'package:isar/isar.dart';

import '../../domain/entities/question_bank_folder.dart';
import '../../domain/repositories/question_bank_folder_repository.dart';
import '../models/question_bank_folder_mapper.dart';
import '../models/question_bank_folder_model.dart';

class IsarQuestionBankFolderRepository
    implements QuestionBankFolderRepository {
  IsarQuestionBankFolderRepository(this._isar);

  final Isar _isar;

  @override
  Future<void> save(QuestionBankFolder folder) async {
    final model = QuestionBankFolderMapper.toModel(folder);
    final existing = await _isar.questionBankFolderModels
        .where()
        .uuidEqualTo(folder.uuid)
        .findFirst();

    if (existing != null) model.id = existing.id;

    await _isar.writeTxn(() async {
      await _isar.questionBankFolderModels.put(model);
    });
  }

  @override
  Future<QuestionBankFolder?> getByUuid(String uuid) async {
    final model = await _isar.questionBankFolderModels
        .where()
        .uuidEqualTo(uuid)
        .findFirst();

    return model == null ? null : QuestionBankFolderMapper.toDomain(model);
  }

  @override
  Future<List<QuestionBankFolder>> getChildren(String? parentUuid) async {
    final models = await _isar.questionBankFolderModels.where().findAll();
    final children = models
        .where((model) => model.parentUuid == parentUuid)
        .toList()
      ..sort((a, b) {
        final order = a.sortOrder.compareTo(b.sortOrder);
        return order != 0 ? order : a.name.toLowerCase().compareTo(
              b.name.toLowerCase(),
            );
      });

    return children.map(QuestionBankFolderMapper.toDomain).toList();
  }

  @override
  Future<List<QuestionBankFolder>> getAll() async {
    final models = await _isar.questionBankFolderModels.where().findAll();
    return models.map(QuestionBankFolderMapper.toDomain).toList();
  }

  @override
  Future<void> deleteByUuid(String uuid) async {
    await _isar.writeTxn(() async {
      final model = await _isar.questionBankFolderModels
          .where()
          .uuidEqualTo(uuid)
          .findFirst();

      if (model != null) {
        await _isar.questionBankFolderModels.delete(model.id);
      }
    });
  }
}
