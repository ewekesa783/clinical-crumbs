
import 'package:flutter/foundation.dart';

import 'package:riverpod_annotation/riverpod_annotation.dart';

import '../../data/topic_packages/prototype_html_lesson_archive_reader.dart';
import '../../data/topic_packages/prototype_lesson_archive_reader.dart';
import '../../domain/entities/learning_resource.dart';

import '../../../../core/di/providers.dart';
import '../../../../core/content/r2_published_content_catalog.dart';
import '../../../home/presentation/providers/home_dashboard_provider.dart';
import '../../../home/presentation/providers/recent_history_provider.dart';

part 'learning_resource_reader_provider.g.dart';

class LearningResourceReaderData {
  const LearningResourceReaderData({
    required this.title,
    required this.format,
    required this.filePath,
    this.html,
    this.lesson,
    this.pdfBytes,
    this.assets = const {},
  });

  final String title;
  final LearningResourceFormat format;
  final String filePath;
  final String? html;
  final Map<String, dynamic>? lesson;
  final Uint8List? pdfBytes;
  final Map<String, Uint8List> assets;
}

@riverpod
Future<LearningResourceReaderData> learningResourceReader(
  LearningResourceReaderRef ref,
  String resourceUuid,
) async {
  final repository = await ref.watch(learningResourceRepositoryProvider.future);
  final resource = await repository.getByUuid(resourceUuid);

  if (resource == null) {
    throw StateError('No learning resource found for uuid "$resourceUuid".');
  }

  final libraryService = await ref.watch(libraryServiceProvider.future);
  await libraryService.recordResourceViewed(resourceUuid);
  ref.invalidate(homeDashboardProvider);
  ref.invalidate(recentHistoryProvider);

  if (resource.provenance == LearningResourceProvenance.published) {
    // Native builds prefer the installed local copy. The browser has no
    // native file storage and continues to read published content from R2.
    if (!kIsWeb) {
      final storage = ref.watch(learningResourceFileStorageProvider);

      if (resource.format == LearningResourceFormat.htmlLesson) {
        final file = await storage.tryResolveHtmlLessonPackage(
          resource.relativeFilePath,
        );

        if (file != null) {
          final localBytes = Uint8List.fromList(await file.readAsBytes());

          try {
            final archive =
                const PrototypeLessonArchiveReader().read(localBytes);
            return LearningResourceReaderData(
              title: resource.title,
              format: resource.format,
              filePath: file.path,
              lesson: archive.lesson,
              assets: archive.assets,
            );
          } on FormatException catch (error) {
            if (error.message !=
                'The ZIP must contain lesson.json or one lesson JSON under content/.') {
              rethrow;
            }
          }

          final htmlArchive =
              const PrototypeHtmlLessonArchiveReader().read(localBytes);

          return LearningResourceReaderData(
            title: resource.title,
            format: resource.format,
            filePath: file.path,
            html: htmlArchive.html,
          );
        }
      } else if (resource.format == LearningResourceFormat.pdf) {
        final file = await storage.tryResolvePdf(resource.relativeFilePath);

        if (file != null) {
          final localBytes = Uint8List.fromList(await file.readAsBytes());

          if (localBytes.length < 5 ||
              localBytes[0] != 0x25 ||
              localBytes[1] != 0x50 ||
              localBytes[2] != 0x44 ||
              localBytes[3] != 0x46 ||
              localBytes[4] != 0x2d) {
            throw const FormatException(
              'The locally installed resource is not a valid PDF.',
            );
          }

          return LearningResourceReaderData(
            title: resource.title,
            format: resource.format,
            filePath: file.path,
            pdfBytes: localBytes,
          );
        }
      }
    }

    final catalog = await ref.watch(r2PublishedContentCatalogProvider.future);
    final bytes = Uint8List.fromList(
      await catalog.fetchResourceBytes(resourceUuid),
    );

    if (resource.format == LearningResourceFormat.pdf) {
      if (bytes.length < 5 ||
          bytes[0] != 0x25 ||
          bytes[1] != 0x50 ||
          bytes[2] != 0x44 ||
          bytes[3] != 0x46 ||
          bytes[4] != 0x2d) {
        final header = bytes
            .take(12)
            .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
            .join(' ');

        throw FormatException(
          'The published resource is not a valid PDF. '
          'Received ${bytes.length} bytes; header: $header',
        );
      }

      return LearningResourceReaderData(
        title: resource.title,
        format: resource.format,
        filePath: resource.relativeFilePath,
        pdfBytes: bytes,
      );
    }

    try {
      final archive = const PrototypeLessonArchiveReader().read(bytes);
      return LearningResourceReaderData(
        title: resource.title,
        format: resource.format,
        filePath: resource.relativeFilePath,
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

    return LearningResourceReaderData(
      title: resource.title,
      format: resource.format,
      filePath: resource.relativeFilePath,
      html: htmlArchive.html,
    );
  }

  final storage = ref.watch(learningResourceFileStorageProvider);

  if (resource.format == LearningResourceFormat.htmlLesson) {
    final file = await storage.resolveHtmlLessonPackage(
      resource.relativeFilePath,
    );
    final bytes = await file.readAsBytes();

    try {
      final archive = const PrototypeLessonArchiveReader().read(bytes);
      return LearningResourceReaderData(
        title: resource.title,
        format: resource.format,
        filePath: file.path,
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

    return LearningResourceReaderData(
      title: resource.title,
      format: resource.format,
      filePath: file.path,
      html: htmlArchive.html,
    );
  }

  final file = await storage.resolvePdf(resource.relativeFilePath);

  return LearningResourceReaderData(
    title: resource.title,
    format: resource.format,
    filePath: file.path,
  );
}
