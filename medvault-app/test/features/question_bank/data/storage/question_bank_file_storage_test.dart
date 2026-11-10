import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/features/question_bank/data/storage/question_bank_file_storage.dart';

void main() {
  late Directory tempDir;
  late QuestionBankFileStorage storage;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('question_bank_storage_');
    storage = QuestionBankFileStorage(
      documentsDirectoryProvider: () async => tempDir,
      temporaryDirectoryProvider: () async => tempDir,
    );
  });

  tearDown(() async {
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  test('imports session package bytes into dedicated managed storage',
      () async {
    final bytes = Uint8List.fromList([80, 75, 3, 4, 1, 2, 3]);

    final relativePath = await storage.importSessionPackageBytes(bytes);
    final storedFile = await storage.resolveSessionPackage(relativePath);

    expect(
      relativePath,
      matches(
        RegExp(
          r'^question_bank/sessions/'
          r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-'
          r'[0-9a-f]{4}-[0-9a-f]{12}\.zip$',
        ),
      ),
    );
    expect(await storedFile.readAsBytes(), bytes);
  });

  test('imports source package and preserves the original file', () async {
    final source = File('${tempDir.path}/session.zip');
    await source.writeAsBytes([80, 75, 3, 4, 1, 2]);

    final relativePath = await storage.importSessionPackage(source.path);
    final storedFile = await storage.resolveSessionPackage(relativePath);

    expect(await storedFile.readAsBytes(), await source.readAsBytes());
    expect(await source.exists(), isTrue);
    expect(relativePath, startsWith('question_bank/sessions/'));
  });

  test('generates unique paths for separate sessions', () async {
    final first = await storage.importSessionPackageBytes(
      Uint8List.fromList([1, 2, 3]),
    );
    final second = await storage.importSessionPackageBytes(
      Uint8List.fromList([4, 5, 6]),
    );

    expect(first, isNot(second));
  });

  test('rejects empty session package bytes', () async {
    expect(
      () => storage.importSessionPackageBytes(Uint8List(0)),
      throwsArgumentError,
    );
  });

  test('rejects a missing source package', () async {
    expect(
      () => storage.importSessionPackage(
        '${tempDir.path}/missing.zip',
      ),
      throwsA(isA<FileSystemException>()),
    );
  });

  test('rejects paths outside managed Question Bank storage', () async {
    expect(
      () => storage.resolveSessionPackage('../private.zip'),
      throwsArgumentError,
    );
    expect(
      () => storage.resolveSessionPackage(
        'learning_resources/html_lessons/12345678-1234-1234-1234-123456789abc.zip',
      ),
      throwsArgumentError,
    );
    expect(
      () => storage.resolveSessionPackage(
        'question_bank/sessions/../../private.zip',
      ),
      throwsArgumentError,
    );
    expect(
      () => storage.resolveSessionPackage(
        'question_bank/sessions/not-a-uuid.zip',
      ),
      throwsArgumentError,
    );
  });

  test('deletes a stored session package without deleting its source',
      () async {
    final source = File('${tempDir.path}/session.zip');
    await source.writeAsBytes([80, 75, 3, 4]);

    final relativePath = await storage.importSessionPackage(source.path);
    final storedFile = await storage.resolveSessionPackage(relativePath);

    await storage.deleteSessionPackage(relativePath);

    expect(await storedFile.exists(), isFalse);
    expect(await source.exists(), isTrue);
  });

  test('extracts session HTML and relative assets into temporary storage',
      () async {
    const html = '<html><body><img src="assets/example.svg"></body></html>';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

    final archive = Archive()
      ..addFile(ArchiveFile(
          'index.html', utf8.encode(html).length, utf8.encode(html)))
      ..addFile(ArchiveFile(
          'assets/example.svg', utf8.encode(svg).length, utf8.encode(svg)));

    final packageBytes = ZipEncoder().encode(archive);
    final relativePath = await storage.importSessionPackageBytes(
      Uint8List.fromList(packageBytes),
    );

    final storedPackage = await storage.resolveSessionPackage(relativePath);
    final htmlFile = await storage.prepareSessionFile(relativePath);
    final assetFile = File(
      '${htmlFile.parent.path}/assets/example.svg',
    );

    expect(await htmlFile.exists(), isTrue);
    expect(await htmlFile.readAsString(), contains('<html>'));
    expect(await assetFile.readAsString(), contains('<svg'));
    expect(await storedPackage.exists(), isTrue);
    expect(await storedPackage.readAsBytes(), packageBytes);
  });

  test('supports preview/index.html packages', () async {
    const html = '<html><body>Question session</body></html>';
    final archive = Archive()
      ..addFile(
        ArchiveFile(
            'preview/index.html', utf8.encode(html).length, utf8.encode(html)),
      );

    final relativePath = await storage.importSessionPackageBytes(
      Uint8List.fromList(ZipEncoder().encode(archive)),
    );

    final htmlFile = await storage.prepareSessionFile(relativePath);

    expect(htmlFile.path, endsWith('/preview/index.html'));
    expect(await htmlFile.readAsString(), contains('Question session'));
  });

  test('rejects unsafe paths inside a session ZIP', () async {
    const html = '<html><body>Questions</body></html>';
    final archive = Archive()
      ..addFile(
        ArchiveFile('index.html', utf8.encode(html).length, utf8.encode(html)),
      )
      ..addFile(ArchiveFile('../outside.txt', 1, [1]));

    final relativePath = await storage.importSessionPackageBytes(
      Uint8List.fromList(ZipEncoder().encode(archive)),
    );

    expect(
      () => storage.prepareSessionFile(relativePath),
      throwsFormatException,
    );

    expect(
      await storage.resolveSessionPackage(relativePath),
      isA<File>(),
    );
  });

  test('rejects ZIP packages without an HTML entry point', () async {
    final archive = Archive()
      ..addFile(ArchiveFile('questions.json', 2, [123, 125]));

    final relativePath = await storage.importSessionPackageBytes(
      Uint8List.fromList(ZipEncoder().encode(archive)),
    );

    expect(
      () => storage.prepareSessionFile(relativePath),
      throwsFormatException,
    );
  });
}
