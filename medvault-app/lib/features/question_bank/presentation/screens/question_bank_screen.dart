
import 'package:flutter/foundation.dart';

import 'package:archive/archive.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/di/providers.dart';
import '../../../../core/utils/uuid_generator.dart';
import '../../../library/data/topic_packages/prototype_html_lesson_archive_reader.dart';
import '../../../library/data/topic_packages/prototype_lesson_archive_reader.dart';
import '../../domain/entities/question_bank_folder.dart';
import '../../domain/entities/question_bank_session.dart';

class QuestionBankScreen extends ConsumerStatefulWidget {
  const QuestionBankScreen({super.key});

  @override
  ConsumerState<QuestionBankScreen> createState() => _QuestionBankScreenState();
}

class _QuestionBankScreenState extends ConsumerState<QuestionBankScreen> {
  late Future<_QuestionBankContents> _contents;
  final List<QuestionBankFolder> _folderPath = [];
  bool _busy = false;

  String? get _currentFolderUuid =>
      _folderPath.isEmpty ? null : _folderPath.last.uuid;

  @override
  void initState() {
    super.initState();
    _contents = _loadContents();
  }

  Future<_QuestionBankContents> _loadContents() async {
    final folders = await ref.read(questionBankFolderRepositoryProvider.future);
    final sessions =
        await ref.read(questionBankSessionRepositoryProvider.future);

    final children = await folders.getChildren(_currentFolderUuid);
    final currentSessions = _currentFolderUuid == null
        ? <QuestionBankSession>[]
        : await sessions.getByFolderUuid(_currentFolderUuid!);

    return _QuestionBankContents(
      folders: children,
      sessions: currentSessions,
    );
  }

  void _refresh() {
    if (!mounted) return;
    setState(() {
      _contents = _loadContents();
    });
  }

  Future<void> _runAction(Future<void> Function() action) async {
    if (_busy) return;

    setState(() => _busy = true);
    try {
      await action();
      if (mounted) _refresh();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Unable to complete the action: $error')),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _nameDialog({
    required String heading,
    String initialName = '',
    String label = 'Name',
  }) async {
    var enteredName = initialName;

    return showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(heading),
        content: TextFormField(
          initialValue: initialName,
          autofocus: true,
          textCapitalization: TextCapitalization.sentences,
          decoration: InputDecoration(
            labelText: label,
            border: const OutlineInputBorder(),
          ),
          onChanged: (value) => enteredName = value,
          onFieldSubmitted: (value) {
            if (value.trim().isNotEmpty) {
              Navigator.of(dialogContext).pop(value.trim());
            }
          },
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () {
              if (enteredName.trim().isNotEmpty) {
                Navigator.of(dialogContext).pop(enteredName.trim());
              }
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  Future<void> _createFolder() async {
    if (!kDebugMode) return;
    final name = await _nameDialog(heading: 'New folder');
    if (!mounted || name == null) return;

    await _runAction(() async {
      final repository =
          await ref.read(questionBankFolderRepositoryProvider.future);
      final existing = await repository.getChildren(_currentFolderUuid);
      final now = ref.read(clockProvider).now();

      await repository.save(
        QuestionBankFolder(
          uuid: UuidGenerator().call(),
          parentUuid: _currentFolderUuid,
          name: name,
          sortOrder: existing.length,
          createdAt: now,
          updatedAt: now,
        ),
      );
    });
  }

  Future<void> _renameFolder(QuestionBankFolder folder) async {
    if (!kDebugMode) return;
    final name = await _nameDialog(
      heading: 'Rename folder',
      initialName: folder.name,
    );
    if (!mounted || name == null) return;

    await _runAction(() async {
      final repository =
          await ref.read(questionBankFolderRepositoryProvider.future);
      await repository.save(
        QuestionBankFolder(
          uuid: folder.uuid,
          parentUuid: folder.parentUuid,
          name: name,
          sortOrder: folder.sortOrder,
          createdAt: folder.createdAt,
          updatedAt: ref.read(clockProvider).now(),
        ),
      );
    });
  }

  Future<bool> _confirmDelete(String name,
      {required String description}) async {
    return await showDialog<bool>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: Text('Delete "$name"?'),
            content: Text(description),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(false),
                child: const Text('Cancel'),
              ),
              FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: Theme.of(context).colorScheme.error,
                ),
                onPressed: () => Navigator.of(dialogContext).pop(true),
                child: const Text('Delete'),
              ),
            ],
          ),
        ) ??
        false;
  }

  Future<void> _deleteFolder(QuestionBankFolder folder) async {
    if (!kDebugMode) return;
    final confirmed = await _confirmDelete(
      folder.name,
      description:
          'This permanently deletes this folder, all its nested folders, and all question sessions stored inside them.',
    );
    if (!mounted || !confirmed) return;

    await _runAction(() async {
      final folderRepository =
          await ref.read(questionBankFolderRepositoryProvider.future);
      final sessionRepository =
          await ref.read(questionBankSessionRepositoryProvider.future);
      final storage = ref.read(questionBankFileStorageProvider);

      final allFolders = await folderRepository.getAll();
      final allSessions = await sessionRepository.getAll();

      final folderIds = <String>{folder.uuid};
      var changed = true;

      while (changed) {
        changed = false;
        for (final candidate in allFolders) {
          if (candidate.parentUuid != null &&
              folderIds.contains(candidate.parentUuid) &&
              folderIds.add(candidate.uuid)) {
            changed = true;
          }
        }
      }

      for (final session in allSessions) {
        if (folderIds.contains(session.folderUuid)) {
          await storage.deleteSessionPackage(session.relativeFilePath);
          await sessionRepository.deleteByUuid(session.uuid);
        }
      }

      for (final uuid in folderIds) {
        await folderRepository.deleteByUuid(uuid);
      }
    });
  }

  Future<void> _renameSession(QuestionBankSession session) async {
    if (!kDebugMode) return;
    final title = await _nameDialog(
      heading: 'Rename session',
      initialName: session.title,
      label: 'Session title',
    );
    if (!mounted || title == null) return;

    await _runAction(() async {
      final repository =
          await ref.read(questionBankSessionRepositoryProvider.future);
      await repository.save(
        QuestionBankSession(
          uuid: session.uuid,
          folderUuid: session.folderUuid,
          title: title,
          originalFileName: session.originalFileName,
          relativeFilePath: session.relativeFilePath,
          fileSizeBytes: session.fileSizeBytes,
          importedAt: session.importedAt,
        ),
      );
    });
  }

  Future<void> _deleteSession(QuestionBankSession session) async {
    if (!kDebugMode) return;
    final confirmed = await _confirmDelete(
      session.title,
      description: 'This permanently deletes the imported question session.',
    );
    if (!mounted || !confirmed) return;

    await _runAction(() async {
      final repository =
          await ref.read(questionBankSessionRepositoryProvider.future);
      final storage = ref.read(questionBankFileStorageProvider);

      await storage.deleteSessionPackage(session.relativeFilePath);
      await repository.deleteByUuid(session.uuid);
    });
  }

  Uint8List _packageFile(String extension, Uint8List bytes) {
    if (bytes.isEmpty) {
      throw const FormatException('The selected file is empty.');
    }

    if (extension == 'zip') {
      try {
        const PrototypeLessonArchiveReader().read(bytes);
      } on FormatException catch (error) {
        if (error.message !=
            'The ZIP must contain lesson.json or one lesson JSON under content/.') {
          rethrow;
        }
        const PrototypeHtmlLessonArchiveReader().read(bytes);
      }
      return bytes;
    }

    final archive = Archive();

    if (extension == 'html' || extension == 'htm') {
      archive.addFile(ArchiveFile('index.html', bytes.length, bytes));
    } else if (extension == 'json') {
      archive.addFile(ArchiveFile('lesson.json', bytes.length, bytes));
    } else {
      throw const FormatException(
        'Choose an HTML, JSON, or ZIP question session.',
      );
    }

    final packaged = Uint8List.fromList(ZipEncoder().encode(archive));

    if (extension == 'html' || extension == 'htm') {
      const PrototypeHtmlLessonArchiveReader().read(packaged);
    } else {
      const PrototypeLessonArchiveReader().read(packaged);
    }

    return packaged;
  }

  Future<void> _importSession() async {
    if (!kDebugMode) return;
    String? storedPath;

    try {
      final selection = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['html', 'htm', 'json', 'zip'],
        allowMultiple: false,
        withData: true,
      );

      if (!mounted || selection == null) return;

      final file = selection.files.single;
      final extension = file.extension?.toLowerCase();

      if (extension != 'html' &&
          extension != 'htm' &&
          extension != 'json' &&
          extension != 'zip') {
        throw const FormatException(
          'Choose an HTML, JSON, or ZIP question session.',
        );
      }

      final sourceBytes = file.bytes;
      if (sourceBytes == null || sourceBytes.isEmpty) {
        throw const FormatException(
          'Unable to read the selected file.',
        );
      }

      final packageBytes = _packageFile(extension!, sourceBytes);
      if (!mounted) return;

      final defaultTitle = file.name.replaceFirst(
        RegExp(r'\.(html|htm|json|zip)$', caseSensitive: false),
        '',
      );

      final title = await _nameDialog(
        heading: 'Import question session',
        initialName: defaultTitle,
        label: 'Session title',
      );

      if (!mounted || title == null) return;

      final sessionRepository =
          await ref.read(questionBankSessionRepositoryProvider.future);
      final existing = await sessionRepository.getAll();
      if (!mounted) return;

      final duplicate = existing.any(
        (session) =>
            session.folderUuid == _currentFolderUuid &&
            session.originalFileName == file.name &&
            session.fileSizeBytes == packageBytes.length,
      );

      if (duplicate) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('This question session is already in this folder.'),
          ),
        );
        return;
      }

      final storage = ref.read(questionBankFileStorageProvider);
      storedPath = await storage.importSessionPackageBytes(packageBytes);

      await sessionRepository.save(
        QuestionBankSession(
          uuid: UuidGenerator().call(),
          folderUuid: _currentFolderUuid!,
          title: title,
          originalFileName: file.name,
          relativeFilePath: storedPath,
          fileSizeBytes: packageBytes.length,
          importedAt: ref.read(clockProvider).now(),
        ),
      );

      storedPath = null;

      if (!mounted) return;
      _refresh();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Question session imported.')),
      );
    } catch (error) {
      if (storedPath != null) {
        try {
          await ref
              .read(questionBankFileStorageProvider)
              .deleteSessionPackage(storedPath);
        } catch (_) {
          // Preserve the original import error.
        }
      }

      if (!mounted) return;

      final message = error is FormatException
          ? error.message
          : 'Unable to import this session. Check that the file is a valid HTML, JSON, or ZIP package.';

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(message)),
      );
    }
  }

  void _openFolder(QuestionBankFolder folder) {
    setState(() {
      _folderPath.add(folder);
      _contents = _loadContents();
    });
  }

  void _navigateToBreadcrumb(int index) {
    setState(() {
      if (index < 0) {
        _folderPath.clear();
      } else {
        _folderPath.removeRange(index + 1, _folderPath.length);
      }
      _contents = _loadContents();
    });
  }

  Widget _buildBreadcrumbs() {
    final theme = Theme.of(context);
    final items = <Widget>[
      TextButton.icon(
        onPressed: _folderPath.isEmpty ? null : () => _navigateToBreadcrumb(-1),
        icon: const Icon(Icons.home_outlined, size: 18),
        label: const Text('Question Bank'),
      ),
    ];

    for (var i = 0; i < _folderPath.length; i++) {
      items.add(const Icon(Icons.chevron_right, size: 18));
      items.add(
        TextButton(
          onPressed: i == _folderPath.length - 1
              ? null
              : () => _navigateToBreadcrumb(i),
          child: Text(
            _folderPath[i].name,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      );
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: items
            .map(
              (item) => DefaultTextStyle(
                style: theme.textTheme.bodyMedium!,
                child: item,
              ),
            )
            .toList(),
      ),
    );
  }

  Widget _buildFolderTile(QuestionBankFolder folder) {
    return ListTile(
      leading: const Icon(Icons.folder_outlined),
      title: Text(folder.name),
      trailing: kDebugMode
          ? PopupMenuButton<String>(
              tooltip: 'Folder options',
              onSelected: (value) {
                if (value == 'rename') _renameFolder(folder);
                if (value == 'delete') _deleteFolder(folder);
              },
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'rename', child: Text('Rename')),
                PopupMenuItem(value: 'delete', child: Text('Delete')),
              ],
            )
          : null,
      onTap: () => _openFolder(folder),
    );
  }

  Widget _buildSessionTile(QuestionBankSession session) {
    return ListTile(
      leading: const Icon(Icons.quiz_outlined),
      title: Text(session.title),
      subtitle: Text(
        '${session.originalFileName} · ${_formatBytes(session.fileSizeBytes)}',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: kDebugMode
          ? PopupMenuButton<String>(
              tooltip: 'Session options',
              onSelected: (value) {
                if (value == 'rename') _renameSession(session);
                if (value == 'delete') _deleteSession(session);
              },
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'rename', child: Text('Rename')),
                PopupMenuItem(value: 'delete', child: Text('Delete')),
              ],
            )
          : null,
      onTap: () => context.push('/question-bank/session/${session.uuid}'),
    );
  }

  String _formatBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) {
      return '${(bytes / 1024).toStringAsFixed(1)} KB';
    }
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Question Bank'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: _busy ? null : _refresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: FutureBuilder<_QuestionBankContents>(
        future: _contents,
        builder: (context, snapshot) {
          if (snapshot.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator());
          }

          if (snapshot.hasError) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.error_outline, size: 40),
                    const SizedBox(height: 12),
                    const Text('Unable to load the Question Bank.'),
                    const SizedBox(height: 12),
                    Text(
                      '${snapshot.error}',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall,
                    ),
                    const SizedBox(height: 12),
                    FilledButton.tonal(
                      onPressed: _refresh,
                      child: const Text('Try again'),
                    ),
                  ],
                ),
              ),
            );
          }

          final contents = snapshot.data!;
          final isRoot = _currentFolderUuid == null;
          final isEmpty = contents.folders.isEmpty && contents.sessions.isEmpty;

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                child: _buildBreadcrumbs(),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    if (kDebugMode)
                      OutlinedButton.icon(
                        onPressed: _busy ? null : _createFolder,
                        icon: const Icon(Icons.create_new_folder_outlined),
                        label: const Text('New folder'),
                      ),
                    if (!isRoot && kDebugMode)
                      FilledButton.icon(
                        onPressed: _busy ? null : _importSession,
                        icon: const Icon(Icons.upload_file),
                        label: const Text('Import session'),
                      ),
                  ],
                ),
              ),
              if (_busy) const LinearProgressIndicator(),
              Expanded(
                child: isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                isRoot
                                    ? Icons.folder_open_outlined
                                    : Icons.quiz_outlined,
                                size: 44,
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                              const SizedBox(height: 12),
                              Text(
                                isRoot
                                    ? 'Your Question Bank is empty'
                                    : 'This folder is empty',
                                style: theme.textTheme.titleMedium,
                              ),
                              const SizedBox(height: 6),
                              Text(
                                isRoot
                                    ? 'Create a folder to start organising your question sessions.'
                                    : 'Create a subfolder or import a question session here.',
                                textAlign: TextAlign.center,
                                style: theme.textTheme.bodyMedium,
                              ),
                            ],
                          ),
                        ),
                      )
                    : ListView(
                        children: [
                          if (contents.folders.isNotEmpty) ...[
                            const Padding(
                              padding: EdgeInsets.fromLTRB(16, 8, 16, 4),
                              child: Text(
                                'FOLDERS',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  letterSpacing: 0.8,
                                ),
                              ),
                            ),
                            ...contents.folders.map(_buildFolderTile),
                          ],
                          if (contents.sessions.isNotEmpty) ...[
                            const Divider(height: 24),
                            const Padding(
                              padding: EdgeInsets.fromLTRB(16, 0, 16, 4),
                              child: Text(
                                'QUESTION SESSIONS',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  letterSpacing: 0.8,
                                ),
                              ),
                            ),
                            ...contents.sessions.map(_buildSessionTile),
                          ],
                        ],
                      ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _QuestionBankContents {
  const _QuestionBankContents({
    required this.folders,
    required this.sessions,
  });

  final List<QuestionBankFolder> folders;
  final List<QuestionBankSession> sessions;
}
