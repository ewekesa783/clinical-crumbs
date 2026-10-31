import 'package:flutter/material.dart';

import '../../../library/data/updates/content_version.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../../core/di/injector.dart';
import '../../../../features/library/data/bootstrap/starter_content_ledger.dart';
import '../../../../features/library/data/bootstrap/starter_library_initializer.dart';
import '../../../../features/library/data/updates/remote_content_update_service.dart';

class ContentUpdatesSettingsSection extends ConsumerStatefulWidget {
  const ContentUpdatesSettingsSection({super.key});

  @override
  ConsumerState<ContentUpdatesSettingsSection> createState() =>
      _ContentUpdatesSettingsSectionState();
}

class _ContentUpdatesSettingsSectionState
    extends ConsumerState<ContentUpdatesSettingsSection> {
  static const _releaseDescriptorUrl =
      'https://pub-f80975d431f14276b16996ee0ed3ff7c.r2.dev/release.json';

  RemoteContentUpdateService? _service;

  bool _busy = false;
  String? _status;
  bool? _updateAvailable;
  ContentVersion? _installedVersion;
  ContentVersion? _remoteVersion;

  @override
  void initState() {
    super.initState();
  }

  Future<RemoteContentUpdateService> _createService(
    SharedPreferences preferences,
  ) async {
    final isar = await ref.read(appDatabaseProvider.future);
    final syncMetadataFactory =
        await ref.read(syncMetadataFactoryProvider.future);
    final clock = ref.read(clockProvider);
    final fileStorage = ref.read(learningResourceFileStorageProvider);

    final initializer = StarterLibraryInitializer(
      isar: isar,
      fileStorage: fileStorage,
      preferences: preferences,
      createSyncMetadata: syncMetadataFactory.call,
      now: clock.now,
    );

    return RemoteContentUpdateService(
      preferences: preferences,
      initializer: initializer,
    );
  }

  Future<RemoteContentUpdateService> _getService(
    SharedPreferences preferences,
  ) async {
    return _service ??= await _createService(preferences);
  }

  Future<void> _checkForUpdate() async {
    setState(() {
      _busy = true;
      _status = 'Checking for published content…';
      _updateAvailable = null;
    });

    try {
      final preferences = await SharedPreferences.getInstance();
      final service = await _getService(preferences);
      final result = await service.checkPublishedRelease(
        releaseUri: Uri.parse(_releaseDescriptorUrl),
      );
      if (!mounted) return;

      setState(() {
        _installedVersion = result.installedContentVersion;
        _remoteVersion = result.remoteContentVersion;
        _updateAvailable = result.updateAvailable;
        _status = result.updateAvailable
            ? 'A content update is available.'
            : 'Your content is up to date.';
      });
    } catch (_) {
      _showStatus(
        'Could not check for updates. Please try again when connected.',
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _downloadUpdate() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Install content update?'),
        content: const Text(
          'The app will download and validate the published content package. '
          'Existing personal data and reading progress should be preserved. '
          'Continue only if you trust this release source.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Download and apply'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() {
      _busy = true;
      _status = 'Downloading and validating content…';
    });

    try {
      final preferences = await SharedPreferences.getInstance();
      final service = await _getService(preferences);
      final applied = await service.downloadPreparedRelease();
      if (!mounted) return;

      setState(() {
        if (applied) {
          _updateAvailable = false;
          _installedVersion =
              StarterContentLedger(preferences).installedContentVersion;
          _status = 'Content update installed successfully.';
        } else {
          _updateAvailable = null;
          _status =
              'The update could not be applied. Please check for updates again.';
        }
      });
    } catch (_) {
      _showStatus(
        'Unable to apply the update. Please check your connection and try again.',
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _showStatus(String message) {
    if (!mounted) return;
    setState(() => _status = message);
  }

  @override
  void dispose() {
    _service?.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final hasVersion = _installedVersion != null || _remoteVersion != null;
    final showDownload = _updateAvailable == true;
    final statusColor = _status == null
        ? null
        : (_status!.toLowerCase().contains('could not') ||
                _status!.toLowerCase().contains('unable') ||
                _status!.toLowerCase().contains('not applied') ||
                _status!.toLowerCase().contains('valid'))
            ? colors.error
            : _updateAvailable == true
                ? colors.primary
                : colors.onSurfaceVariant;

    return Card(
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Icon(
                  Icons.system_update_alt,
                  color: colors.primary,
                  size: 25,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Content updates',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Keep your learning library current.',
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                              color: colors.onSurfaceVariant,
                            ),
                      ),
                    ],
                  ),
                ),
                if (_busy)
                  const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                else if (_updateAvailable == false)
                  Icon(Icons.check_circle_outline,
                      color: colors.primary, size: 22)
                else if (showDownload)
                  Icon(Icons.system_update, color: colors.primary, size: 22),
              ],
            ),
            if (hasVersion) ...[
              const SizedBox(height: 14),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: colors.surfaceContainerHighest.withOpacity(0.45),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: _VersionLabel(
                        label: 'Installed',
                        value: _installedVersion?.toString() ?? '—',
                      ),
                    ),
                    Container(
                      width: 1,
                      height: 28,
                      color: colors.outlineVariant,
                    ),
                    Expanded(
                      child: _VersionLabel(
                        label: 'Published',
                        value: _remoteVersion?.toString() ?? '—',
                      ),
                    ),
                  ],
                ),
              ),
            ],
            if (_status != null) ...[
              const SizedBox(height: 10),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    _busy
                        ? Icons.sync
                        : _updateAvailable == true
                            ? Icons.info_outline
                            : _status!.toLowerCase().contains('successfully') ||
                                    _status!
                                        .toLowerCase()
                                        .contains('up to date')
                                ? Icons.check_circle_outline
                                : Icons.info_outline,
                    size: 18,
                    color: statusColor,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      _status!,
                      style: Theme.of(context)
                          .textTheme
                          .bodySmall
                          ?.copyWith(color: statusColor),
                    ),
                  ),
                ],
              ),
            ],
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: _busy
                    ? null
                    : showDownload
                        ? _downloadUpdate
                        : _checkForUpdate,
                icon: Icon(showDownload ? Icons.download : Icons.refresh),
                label: Text(
                  showDownload
                      ? 'Download and apply update'
                      : 'Check for updates',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _VersionLabel extends StatelessWidget {
  const _VersionLabel({
    required this.label,
    required this.value,
  });

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
                  color: colors.onSurfaceVariant,
                ),
          ),
          const SizedBox(height: 2),
          Text(
            'v$value',
            style: Theme.of(context).textTheme.titleSmall,
          ),
        ],
      ),
    );
  }
}
