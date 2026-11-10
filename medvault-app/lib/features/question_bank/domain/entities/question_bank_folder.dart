/// A user-created folder in the independent Question Bank hierarchy.
class QuestionBankFolder {
  const QuestionBankFolder({
    required this.uuid,
    required this.name,
    required this.sortOrder,
    required this.createdAt,
    required this.updatedAt,
    this.parentUuid,
  });

  final String uuid;
  final String? parentUuid;
  final String name;
  final int sortOrder;
  final DateTime createdAt;
  final DateTime updatedAt;
}
