import 'dart:io';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:path_provider/path_provider.dart';

import '../../../../core/utils/uuid_generator.dart';

/// Stores manually imported Question Bank HTML sessions separately from
/// ordinary Library learning resources.
///
/// Persist relative paths rather than absolute device-specific paths.
class QuestionBankFileStorage {
  QuestionBankFileStorage({
    UuidGenerator? uuidGenerator,
    Future<Directory> Function()? documentsDirectoryProvider,
    Future<Directory> Function()? temporaryDirectoryProvider,
  })  : _uuidGenerator = uuidGenerator ?? UuidGenerator(),
        _documentsDirectoryProvider =
            documentsDirectoryProvider ?? getApplicationDocumentsDirectory,
        _temporaryDirectoryProvider =
            temporaryDirectoryProvider ?? getTemporaryDirectory;

  static const String _managedDirectoryName = 'question_bank';
  static const String _sessionDirectoryName = 'sessions';

  final UuidGenerator _uuidGenerator;
  final Future<Directory> Function() _documentsDirectoryProvider;
  final Future<Directory> Function() _temporaryDirectoryProvider;

  Future<Directory> _sessionDirectory() async {
    final documentsDirectory = await _documentsDirectoryProvider();
    final directory = Directory(
      '${documentsDirectory.path}/$_managedDirectoryName/$_sessionDirectoryName',
    );

    await directory.create(recursive: true);
    return directory;
  }

  /// Saves a validated HTML session ZIP package in managed storage.
  ///
  /// Package validation must happen before this method is called.
  Future<String> importSessionPackageBytes(Uint8List bytes) async {
    if (bytes.isEmpty) {
      throw ArgumentError.value(
        bytes,
        'bytes',
        'Question Bank session package cannot be empty.',
      );
    }

    final directory = await _sessionDirectory();
    final fileName = '${_uuidGenerator.call()}.zip';
    final destination = File('${directory.path}/$fileName');

    await destination.writeAsBytes(bytes, flush: true);

    return '$_managedDirectoryName/$_sessionDirectoryName/$fileName';
  }

  /// Restores a validated starter package using its original session UUID.
  ///
  /// Unlike a manual import, this preserves the UUID referenced by the
  /// starter archive's session metadata.
  Future<String> restoreSessionPackage({
    required String uuid,
    required Uint8List bytes,
  }) async {
    if (!RegExp(
      r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
      r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    ).hasMatch(uuid)) {
      throw ArgumentError.value(uuid, 'uuid', 'Invalid session UUID.');
    }

    if (bytes.isEmpty) {
      throw ArgumentError.value(
        bytes,
        'bytes',
        'Question Bank session package cannot be empty.',
      );
    }

    final directory = await _sessionDirectory();
    final fileName = '$uuid.zip';
    final destination = File('${directory.path}/$fileName');

    if (await destination.exists()) {
      throw FileSystemException(
        'The Question Bank session package already exists.',
        destination.path,
      );
    }

    await destination.writeAsBytes(bytes, flush: true);

    return '$_managedDirectoryName/$_sessionDirectoryName/$fileName';
  }

  /// Copies a validated session ZIP package into managed storage.
  ///
  /// The original source file is left untouched.
  Future<String> importSessionPackage(String sourceFilePath) async {
    final source = File(sourceFilePath);

    if (!await source.exists()) {
      throw FileSystemException(
        'The selected Question Bank session package does not exist.',
        sourceFilePath,
      );
    }

    final directory = await _sessionDirectory();
    final fileName = '${_uuidGenerator.call()}.zip';
    final destination = File('${directory.path}/$fileName');

    await source.copy(destination.path);

    return '$_managedDirectoryName/$_sessionDirectoryName/$fileName';
  }

  /// Resolves a managed Question Bank session ZIP package.
  ///
  /// Paths outside the dedicated Question Bank directory are rejected.
  Future<File> resolveSessionPackage(String relativeFilePath) async {
    final segments = relativeFilePath.split(RegExp(r'[/\\]'));

    if (segments.length != 3 ||
        segments[0] != _managedDirectoryName ||
        segments[1] != _sessionDirectoryName ||
        !RegExp(
          r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
          r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.zip$',
        ).hasMatch(segments[2])) {
      throw ArgumentError.value(
        relativeFilePath,
        'relativeFilePath',
        'Expected a path inside managed Question Bank session storage.',
      );
    }

    final directory = await _sessionDirectory();
    final file = File('${directory.path}/${segments[2]}');

    if (!await file.exists()) {
      throw FileSystemException(
        'The stored Question Bank session package could not be found.',
        file.path,
      );
    }

    return file;
  }

  /// Deletes a managed Question Bank session package.
  Future<void> deleteSessionPackage(String relativeFilePath) async {
    final file = await resolveSessionPackage(relativeFilePath);
    await file.delete();
  }

  /// Reads the original stored Question Bank session ZIP package.
  Future<Uint8List> readSessionPackageBytes(String relativeFilePath) async {
    final file = await resolveSessionPackage(relativeFilePath);
    return file.readAsBytes();
  }

  /// Extracts a stored session ZIP into temporary storage.
  ///
  /// All archive entry paths are validated before any files are written.
  /// The original ZIP package remains unchanged.
  Future<File> prepareSessionFile(String relativeFilePath) async {
    final package = await resolveSessionPackage(relativeFilePath);
    final segments = relativeFilePath.split(RegExp(r'[/\\]'));
    final packageId = segments[2].substring(0, segments[2].length - 4);

    final archiveIdPattern = RegExp(
      r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
      r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    );

    if (!archiveIdPattern.hasMatch(packageId)) {
      throw ArgumentError.value(
        relativeFilePath,
        'relativeFilePath',
        'Expected a session package with a UUID filename.',
      );
    }

    final Archive archive;
    try {
      archive = ZipDecoder().decodeBytes(await package.readAsBytes());
    } catch (_) {
      throw const FormatException(
        'The Question Bank session ZIP could not be decoded.',
      );
    }

    final entries = <String, ArchiveFile>{};

    for (final entry in archive.files) {
      var name = entry.name;

      if (!entry.isFile && name.endsWith('/')) {
        name = name.substring(0, name.length - 1);
      }

      if (name.startsWith('/') ||
          name.contains('\\') ||
          RegExp(r'^[A-Za-z]:').hasMatch(name) ||
          name.split('/').any(
                (part) => part.isEmpty || part == '.' || part == '..',
              )) {
        throw const FormatException('Invalid ZIP entry path.');
      }

      if (!entry.isFile) continue;

      if (entries.containsKey(name)) {
        throw const FormatException('Duplicate ZIP entry.');
      }

      entries[name] = entry;
    }

    final htmlName = entries.containsKey('index.html')
        ? 'index.html'
        : 'preview/index.html';

    if (!entries.containsKey(htmlName)) {
      throw const FormatException(
        'The session ZIP must contain index.html or preview/index.html.',
      );
    }

    final temporaryDirectory = await _temporaryDirectoryProvider();
    final cacheRoot = Directory(
      '${temporaryDirectory.path}/clinical_crumbs_question_bank_sessions',
    );

    await cacheRoot.create(recursive: true);

    final extractionDirectory = Directory('${cacheRoot.path}/$packageId');

    if (await extractionDirectory.exists()) {
      await extractionDirectory.delete(recursive: true);
    }

    await extractionDirectory.create(recursive: true);

    try {
      for (final entry in entries.entries) {
        final destination = File(
          '${extractionDirectory.path}/${entry.key}',
        );

        await destination.parent.create(recursive: true);
        await destination.writeAsBytes(
          entry.value.content as List<int>,
          flush: true,
        );
      }
    } catch (_) {
      if (await extractionDirectory.exists()) {
        await extractionDirectory.delete(recursive: true);
      }
      rethrow;
    }

    return File('${extractionDirectory.path}/$htmlName');
  }
}
