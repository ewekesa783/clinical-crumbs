import 'package:isar/isar.dart';

part 'question_bank_folder_model.g.dart';

/// Isar persistence model for a manually managed Question Bank folder.
@collection
class QuestionBankFolderModel {
  Id id = Isar.autoIncrement;

  @Index(unique: true)
  late String uuid;

  @Index()
  String? parentUuid;

  late String name;

  late int sortOrder;

  late DateTime createdAt;

  late DateTime updatedAt;
}
