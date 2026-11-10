import 'dart:typed_data';

import 'package:riverpod_annotation/riverpod_annotation.dart';

import '../../../../core/di/providers.dart';
import '../../../library/data/topic_packages/prototype_html_lesson_archive_reader.dart';
import '../../../library/data/topic_packages/prototype_lesson_archive_reader.dart';

part 'question_bank_session_reader_provider.g.dart';

class QuestionBankSessionReaderData {
  const QuestionBankSessionReaderData({
    required this.title,
    this.html,
    this.lesson,
    this.assets = const {},
  });

  final String title;
  final String? html;
  final Map<String, dynamic>? lesson;
  final Map<String, Uint8List> assets;
}

@riverpod
Future<QuestionBankSessionReaderData> questionBankSessionReader(
  QuestionBankSessionReaderRef ref,
  String sessionUuid,
) async {
  final repository =
      await ref.watch(questionBankSessionRepositoryProvider.future);
  final session = await repository.getByUuid(sessionUuid);

  if (session == null) {
    throw StateError(
      'No Question Bank session found for uuid "$sessionUuid".',
    );
  }

  final storage = ref.watch(questionBankFileStorageProvider);
  final bytes = await storage.readSessionPackageBytes(
    session.relativeFilePath,
  );

  try {
    final archive = const PrototypeLessonArchiveReader().read(bytes);

    return QuestionBankSessionReaderData(
      title: session.title,
      lesson: archive.lesson,
      assets: archive.assets,
    );
  } on FormatException catch (error) {
    if (error.message !=
        'The ZIP must contain lesson.json or one lesson JSON under content/.') {
      rethrow;
    }
  }

  final htmlArchive = const PrototypeHtmlLessonArchiveReader().read(bytes);

  return QuestionBankSessionReaderData(
    title: session.title,
    html: htmlArchive.html,
  );
}
